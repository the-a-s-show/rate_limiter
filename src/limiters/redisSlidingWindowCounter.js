import Redis from 'ioredis';

/**
 * Distributed Sliding Window Counter Rate Limiter Middleware (Redis-backed)
 * 
 * Strategy:
 * Uses a Redis Lua script to execute the hybrid sliding window counter algorithm atomically on Redis.
 * Guarantees zero race conditions across multi-node distributed microservices.
 */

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
    local remaining = 0
    return {0, remaining, tostring(estimatedTotalCount)}
else
    local newCurrentCount = redis.call('INCR', currentKey)
    if newCurrentCount == 1 then
        redis.call('EXPIRE', currentKey, ttl)
    end
    local newEstimatedTotalCount = newCurrentCount + (previousCount * weight)
    local remaining = math.floor(maxRequests - newEstimatedTotalCount)
    if remaining < 0 then remaining = 0 end
    return {1, remaining, tostring(newEstimatedTotalCount)}
end
`;

/**
 * Creates a Redis-backed Sliding Window Counter rate limiter middleware.
 * 
 * @param {Object} [options]
 * @param {number} [options.windowSizeInSeconds=60] - Window duration in seconds.
 * @param {number} [options.maxRequests=60] - Maximum requests allowed per sliding window.
 * @param {Redis} [options.redisClient] - Pre-configured ioredis client.
 * @returns {import('express').RequestHandler} Express middleware function
 */
export function createRedisSlidingWindowCounter(options = {}) {
  const windowSizeInSeconds = options.windowSizeInSeconds ?? 60;
  const maxRequests = options.maxRequests ?? 60;
  const windowSizeMs = windowSizeInSeconds * 1000;

  // Use provided Redis client or initialize default client
  const redis = options.redisClient || new Redis(process.env.REDIS_URL || {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: process.env.REDIS_PORT || 6379,
    password: process.env.REDIS_PASSWORD || undefined
  });

  // Define atomic custom Lua command on the ioredis instance if not already defined
  if (typeof redis.slidingWindowCounter !== 'function') {
    redis.defineCommand('slidingWindowCounter', {
      numberOfKeys: 2,
      lua: LUA_SLIDING_WINDOW_COUNTER
    });
  }

  const middleware = async (req, res, next) => {
    try {
      const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() ||
                 req.socket.remoteAddress ||
                 req.ip ||
                 '127.0.0.1';

      const now = Date.now();
      const currentWindowIndex = Math.floor(now / windowSizeMs);
      const previousWindowIndex = currentWindowIndex - 1;

      const currentKey = `rl:${ip}:${currentWindowIndex}`;
      const previousKey = `rl:${ip}:${previousWindowIndex}`;

      const currentWindowStartTime = currentWindowIndex * windowSizeMs;
      const timeElapsedPercentage = (now - currentWindowStartTime) / windowSizeMs;
      const previousWindowWeight = 1 - timeElapsedPercentage;

      // TTL in seconds for Redis key expiration (keep for 2 windows)
      const keyTtlInSeconds = windowSizeInSeconds * 2;

      // Execute atomic Lua script in Redis
      const [allowed, remaining, estimatedTotalCountStr] = await redis.slidingWindowCounter(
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
        const retryAfterSec = Math.ceil((resetTimestampMs - now) / 1000);
        res.setHeader('Retry-After', Math.max(1, retryAfterSec));

        return res.status(429).json({
          error: 'Too Many Requests'
        });
      }

      return next();
    } catch (err) {
      console.error('Redis Rate Limiter Error:', err);
      // Fail-open strategy or pass error to next handler
      return next();
    }
  };

  middleware.redisClient = redis;
  middleware.windowSizeInSeconds = windowSizeInSeconds;
  middleware.maxRequests = maxRequests;

  return middleware;
}
