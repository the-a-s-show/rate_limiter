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
 * If Redis is unavailable, it fails open by default: requests are allowed without limiting, so the API stays up.
 * With onRedisFailure: 'memory' it uses an in-memory limiter with the same settings instead. Each server then
 * counts separately, so N servers can together allow up to N times the limit until Redis returns.
 */

const ERROR_LOG_INTERVAL_MS = 10 * 1000;

// Each client has one counter per window: <KEYS[1]>:<window number>.
// Returns {allowed, remaining, currentCount, previousCount, elapsedMs, windowEndMs}.
const LUA_SLIDING_WINDOW_COUNTER = `
local maxRequests = tonumber(ARGV[1])
local windowSeconds = tonumber(ARGV[2])
local windowMs = windowSeconds * 1000

-- Use Redis's clock, so servers whose clocks disagree still count in the same windows
local time = redis.call('TIME')
local nowMs = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local window = math.floor(nowMs / windowMs)
local elapsedMs = nowMs - window * windowMs
local windowEndMs = (window + 1) * windowMs

local currentKey = KEYS[1] .. ':' .. string.format('%d', window)
local previousKey = KEYS[1] .. ':' .. string.format('%d', window - 1)

local currentCount = tonumber(redis.call('GET', currentKey) or '0')
local previousCount = tonumber(redis.call('GET', previousKey) or '0')
local weightedPrevious = previousCount * (1 - elapsedMs / windowMs)

if currentCount + weightedPrevious >= maxRequests then
    return {0, 0, currentCount, previousCount, elapsedMs, windowEndMs}
end

currentCount = redis.call('INCR', currentKey)
if currentCount == 1 then
    -- The count still matters during the next window
    redis.call('EXPIRE', currentKey, windowSeconds * 2)
end

local remaining = math.max(0, math.floor(maxRequests - currentCount - weightedPrevious))
return {1, remaining, currentCount, previousCount, elapsedMs, windowEndMs}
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
 * @param {'open'|'memory'} [options.onRedisFailure='open'] - Allow every request, or use in-memory limits.
 * @param {number} [options.maxClients=100000] - With 'memory', the most clients to track in memory while Redis is unavailable.
 * @returns {import('express').RequestHandler} Express middleware function
 */
export function createRedisSlidingWindowCounter(options = {}) {
  const { name } = options;
  if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) {
    throw new TypeError('name is required and may only contain letters, digits, "_", "." and "-"');
  }
  const onRedisFailure = options.onRedisFailure ?? 'open';
  if (onRedisFailure !== 'open' && onRedisFailure !== 'memory') {
    throw new TypeError(`onRedisFailure must be "open" or "memory", got ${String(onRedisFailure)}`);
  }
  const windowSizeInSeconds = requirePositiveInteger('windowSizeInSeconds', options.windowSizeInSeconds ?? 60);
  const maxRequests = requirePositiveInteger('maxRequests', options.maxRequests ?? 60);
  const windowSizeMs = windowSizeInSeconds * 1000;

  // Use provided Redis client or initialize default client
  const redis = options.redisClient || createRedisClient();

  // Define atomic custom Lua command on the ioredis instance if not already defined
  if (typeof redis.slidingWindowCounter !== 'function') {
    redis.defineCommand('slidingWindowCounter', {
      numberOfKeys: 1,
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
    const effect = onRedisFailure === 'open' ? 'allowing requests without limiting' : 'using in-memory limits';
    console.error(`Redis Rate Limiter Error (${effect}):`, err);
  }

  const middleware = async (req, res, next) => {
    try {
      const ip = getClientKey(req);

      // The script adds the window number. Redis Cluster places keys by the part in braces, so all of a
      // client's keys land on the same node.
      const keyPrefix = `rl:${name}:${windowSizeInSeconds}s:{${ip}}`;

      // Execute atomic Lua script in Redis
      const [allowed, remaining, currentCount, previousCount, elapsedMs, windowEndMs] =
        await redis.slidingWindowCounter(keyPrefix, maxRequests, windowSizeInSeconds);

      const resetTimestampSec = Math.ceil(windowEndMs / 1000);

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
      return onRedisFailure === 'open' ? next() : fallbackLimiter(req, res, next);
    }
  };

  middleware.redisClient = redis;
  middleware.windowSizeInSeconds = windowSizeInSeconds;
  middleware.maxRequests = maxRequests;

  return middleware;
}
