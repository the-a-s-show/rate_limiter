import { getClientKey } from '../clientKey.js';
import { createRedisClient } from '../redisClient.js';
import { requirePositiveInteger } from './options.js';
import { createSlidingWindowCounterLimiter, getRetryAfterSeconds } from './slidingWindowCounter.js';

/**
 * Distributed Sliding Window Counter Rate Limiter Middleware (Redis-backed)
 * 
 * Strategy:
 * Uses a Redis Lua script to execute the hybrid sliding window counter algorithm atomically on Redis.
 * Guarantees zero race conditions across multi-node distributed microservices.
 *
 * If Redis is unavailable, falls back to an in-memory limiter with the same settings. Each server then
 * counts separately, so N servers can together allow up to N times the limit until Redis returns.
 */

const ERROR_LOG_INTERVAL_MS = 10 * 1000;

const LUA_SLIDING_WINDOW_COUNTER = `
local currentKey = KEYS[1]
local previousKey = KEYS[2]

local maxRequests = tonumber(ARGV[1])
local weight = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])

local currentCount = tonumber(redis.call('GET', currentKey) or '0')
local previousCount = tonumber(redis.call('GET', previousKey) or '0')

local estimatedTotalCount = currentCount + (previousCount * weight)

if estimatedTotalCount >= maxRequests then
    return {0, 0, currentCount, previousCount}
else
    local newCurrentCount = redis.call('INCR', currentKey)
    if newCurrentCount == 1 then
        redis.call('EXPIRE', currentKey, ttl)
    end
    local newEstimatedTotalCount = newCurrentCount + (previousCount * weight)
    local remaining = math.floor(maxRequests - newEstimatedTotalCount)
    if remaining < 0 then remaining = 0 end
    return {1, remaining, newCurrentCount, previousCount}
end
`;

/**
 * Creates a Redis-backed Sliding Window Counter rate limiter middleware.
 * 
 * @param {Object} options
 * @param {string} options.name - Identifies this limiter in Redis. Limiters with the same name share counts, so
 *   use the same name on every server and a different one for each separate limit.
 * @param {number} [options.windowSizeInSeconds=60] - Window duration in seconds.
 * @param {number} [options.maxRequests=60] - Maximum requests allowed per sliding window.
 * @param {import('ioredis').Redis} [options.redisClient] - ioredis client. Use createRedisClient(): ioredis's
 *   default options make requests hang while Redis is down.
 * @param {number} [options.maxClients=100000] - Most clients to track in memory while Redis is unavailable.
 * @returns {import('express').RequestHandler} Express middleware function
 */
export function createRedisSlidingWindowCounter(options = {}) {
  const { name } = options;
  if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) {
    throw new TypeError('name is required and may only contain letters, digits, "_", "." and "-"');
  }
  const windowSizeInSeconds = requirePositiveInteger('windowSizeInSeconds', options.windowSizeInSeconds ?? 60);
  const maxRequests = requirePositiveInteger('maxRequests', options.maxRequests ?? 60);
  const windowSizeMs = windowSizeInSeconds * 1000;

  // Use provided Redis client or initialize default client
  const redis = options.redisClient || createRedisClient();

  // Define atomic custom Lua command on the ioredis instance if not already defined
  if (typeof redis.slidingWindowCounter !== 'function') {
    redis.defineCommand('slidingWindowCounter', {
      numberOfKeys: 2,
      lua: LUA_SLIDING_WINDOW_COUNTER
    });
  }

  const fallbackLimiter = createSlidingWindowCounterLimiter({
    windowSizeInSeconds,
    maxRequests,
    maxClients: options.maxClients
  });

  // During an outage every request fails, so only log occasionally
  let lastErrorLog = -Infinity;
  function logError(err) {
    const now = Date.now();
    if (now - lastErrorLog < ERROR_LOG_INTERVAL_MS) return;
    lastErrorLog = now;
    console.error('Redis Rate Limiter Error (using in-memory limits):', err);
  }

  const middleware = async (req, res, next) => {
    try {
      const ip = getClientKey(req);

      const now = Date.now();
      const currentWindowIndex = Math.floor(now / windowSizeMs);
      const previousWindowIndex = currentWindowIndex - 1;

      // Redis Cluster places keys by the part in braces, so both of a client's keys land on the same node
      const keyPrefix = `rl:${name}:{${ip}}`;
      const currentKey = `${keyPrefix}:${currentWindowIndex}`;
      const previousKey = `${keyPrefix}:${previousWindowIndex}`;

      const currentWindowStartTime = currentWindowIndex * windowSizeMs;
      const elapsedMs = now - currentWindowStartTime;
      const timeElapsedPercentage = elapsedMs / windowSizeMs;
      const previousWindowWeight = 1 - timeElapsedPercentage;

      // TTL in seconds for Redis key expiration (keep for 2 windows)
      const keyTtlInSeconds = windowSizeInSeconds * 2;

      // Execute atomic Lua script in Redis
      const [allowed, remaining, currentCount, previousCount] = await redis.slidingWindowCounter(
        currentKey,
        previousKey,
        maxRequests,
        previousWindowWeight.toString(),
        keyTtlInSeconds
      );

      const resetTimestampMs = (currentWindowIndex + 1) * windowSizeMs;
      const resetTimestampSec = Math.ceil(resetTimestampMs / 1000);

      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', remaining);
      res.setHeader('X-RateLimit-Reset', resetTimestampSec);

      if (allowed === 0) {
        res.setHeader('Retry-After', getRetryAfterSeconds({ currentCount, previousCount, maxRequests, windowSizeMs, elapsedMs }));

        return res.status(429).json({
          error: 'Too Many Requests'
        });
      }

      return next();
    } catch (err) {
      logError(err);
      return fallbackLimiter(req, res, next);
    }
  };

  middleware.redisClient = redis;
  middleware.windowSizeInSeconds = windowSizeInSeconds;
  middleware.maxRequests = maxRequests;

  return middleware;
}
