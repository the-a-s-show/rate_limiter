/**
 * Token Bucket Rate Limiter Middleware (In-Memory)
 * 
 * Strategy:
 * Uses dynamic (lazy) timestamp calculations to compute token refills on demand,
 * eliminating the need for background timers (setInterval) and avoiding memory overhead.
 */

/**
 * Creates a Token Bucket rate limiter middleware.
 * 
 * @param {Object} [options]
 * @param {number} [options.capacity=10] - Maximum tokens the bucket can hold.
 * @param {number} [options.refillRate=1] - Tokens added per second.
 * @returns {import('express').RequestHandler} Express middleware function
 */
export function createTokenBucketLimiter(options = {}) {
  const capacity = options.capacity ?? 10;
  const refillRate = options.refillRate ?? 1;

  // Map of client IP -> { tokens: number, lastRefill: number }
  const buckets = new Map();

  const middleware = (req, res, next) => {
    // Extract client IP address
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() ||
               req.socket.remoteAddress ||
               req.ip ||
               '127.0.0.1';

    const now = Date.now();

    let bucket = buckets.get(ip);
    if (!bucket) {
      bucket = {
        tokens: capacity,
        lastRefill: now
      };
      buckets.set(ip, bucket);
    } else {
      // Calculate tokens to add based on elapsed time since last request
      const elapsedSeconds = (now - bucket.lastRefill) / 1000;
      const tokensToAdd = elapsedSeconds * refillRate;
      
      bucket.tokens = Math.min(capacity, bucket.tokens + tokensToAdd);
      bucket.lastRefill = now;
    }

    // Check if at least 1 token is available
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      
      res.setHeader('X-RateLimit-Limit', capacity);
      res.setHeader('X-RateLimit-Remaining', Math.floor(bucket.tokens));
      return next();
    }

    // Bucket is empty (< 1 token available)
    const timeToNextToken = (1 - bucket.tokens) / refillRate;
    const retryAfter = Math.ceil(timeToNextToken);

    res.setHeader('X-RateLimit-Limit', capacity);
    res.setHeader('X-RateLimit-Remaining', 0);
    res.setHeader('Retry-After', retryAfter);

    return res.status(429).json({
      error: 'Too Many Requests'
    });
  };

  // Expose bucket map for testing or inspection
  middleware.buckets = buckets;
  return middleware;
}

// Default instance (Capacity: 10, Refill Rate: 1 token/sec)
export const tokenBucketMiddleware = createTokenBucketLimiter({ capacity: 10, refillRate: 1 });
