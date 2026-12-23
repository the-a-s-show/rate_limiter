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

// Each client has one hash: the window it last sent an allowed request in, and the counts for that window and
// the one before. Returns {allowed, remaining, currentCount, previousCount, elapsedMs, windowEndMs}.
const LUA_SLIDING_WINDOW_COUNTER = `
local key = KEYS[1]
local maxRequests = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])

-- Use Redis's clock, so servers whose clocks disagree still count in the same windows
local time = redis.call('TIME')
local nowMs = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local window = math.floor(nowMs / windowMs)
local elapsedMs = nowMs - window * windowMs

local saved = redis.call('HMGET', key, 'window', 'current', 'previous')
local savedWindow = tonumber(saved[1])

-- Redis's clock can step back slightly, for example after a failover. Stay in the later window if so.
if savedWindow == window + 1 then
    window = savedWindow
    elapsedMs = 0
end

local currentCount = 0
local previousCount = 0
if savedWindow == window then
    currentCount = tonumber(saved[2])
    previousCount = tonumber(saved[3])
elseif savedWindow == window - 1 then
    previousCount = tonumber(saved[2])
end

local windowEndMs = (window + 1) * windowMs
local weightedPrevious = previousCount * (1 - elapsedMs / windowMs)

if currentCount + weightedPrevious >= maxRequests then
    return {0, 0, currentCount, previousCount, elapsedMs, windowEndMs}
end

currentCount = currentCount + 1
redis.call('HSET', key, 'window', window, 'current', currentCount, 'previous', previousCount)
-- These counts matter until the end of the next window
redis.call('PEXPIRE', key, 2 * windowMs - elapsedMs)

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
    console.error('Redis Rate Limiter Error (using in-memory limits):', err);
  }

  const middleware = async (req, res, next) => {
    try {
      const ip = getClientKey(req);

      // The window size is part of the key because counts from different window sizes can't be combined
      const key = `rl:${name}:${windowSizeInSeconds}s:${ip}`;

      // Execute atomic Lua script in Redis
      const [allowed, remaining, currentCount, previousCount, elapsedMs, windowEndMs] =
        await redis.slidingWindowCounter(key, maxRequests, windowSizeMs);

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
      return fallbackLimiter(req, res, next);
    }
  };

  middleware.redisClient = redis;
  middleware.windowSizeInSeconds = windowSizeInSeconds;
  middleware.maxRequests = maxRequests;

  return middleware;
}
