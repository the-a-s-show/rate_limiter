import { getClientKey } from '../clientKey.js';
import { ClientMap } from './clientMap.js';
import { requirePositiveInteger } from './options.js';

/**
 * Sliding Window Log Rate Limiter Middleware (In-Memory)
 * 
 * Strategy:
 * Stores individual request timestamps per client IP.
 * On every incoming request, prunes timestamps older than (now - windowSize).
 * Guarantees exact rate enforcement over any continuous time frame (no boundary spikes).
 */

/**
 * Creates a Sliding Window Log rate limiter middleware.
 * 
 * @param {Object} [options]
 * @param {number} [options.windowSizeInSeconds=60] - Duration of sliding window in seconds.
 * @param {number} [options.maxRequests=60] - Maximum requests allowed in the sliding window.
 * @param {number} [options.maxClients=100000] - Most clients to track at once; beyond that, the least recently seen are forgotten.
 * @returns {import('express').RequestHandler} Express middleware function
 */
export function createSlidingWindowLogLimiter(options = {}) {
  const windowSizeInSeconds = requirePositiveInteger('windowSizeInSeconds', options.windowSizeInSeconds ?? 60);
  const maxRequests = requirePositiveInteger('maxRequests', options.maxRequests ?? 60);
  const windowSizeMs = windowSizeInSeconds * 1000;

  // Map of client IP -> Array of timestamps (number[])
  const logs = new ClientMap(options.maxClients);

  // Passive cleanup routine for idle IPs
  let lastCleanup = Date.now();
  const CLEANUP_INTERVAL_MS = 60 * 1000; // 1 minute

  function cleanupIdleIPs(now) {
    if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
    lastCleanup = now;

    const cutoff = now - windowSizeMs;
    for (const [ip, timestamps] of logs.entries()) {
      // Timestamps are in order, so if the last one has expired they all have
      if (timestamps[timestamps.length - 1] <= cutoff) logs.delete(ip);
    }
  }

  const middleware = (req, res, next) => {
    const ip = getClientKey(req);

    const now = Date.now();
    const windowStart = now - windowSizeMs;

    cleanupIdleIPs(now);

    // Retrieve existing logs and prune expired entries
    const existingLog = logs.get(ip) || [];
    const validLog = existingLog.filter(ts => ts > windowStart);

    if (validLog.length >= maxRequests) {
      // Limit exceeded
      logs.set(ip, validLog); // update pruned list
      const oldestTs = validLog[0];
      const resetTsMs = oldestTs + windowSizeMs;
      const resetTsSec = Math.ceil(resetTsMs / 1000);
      const retryAfterSec = Math.ceil((resetTsMs - now) / 1000);

      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', 0);
      res.setHeader('X-RateLimit-Reset', resetTsSec);
      res.setHeader('Retry-After', Math.max(1, retryAfterSec));

      return res.status(429).json({
        error: 'Too Many Requests'
      });
    }

    // Request allowed: append current timestamp
    validLog.push(now);
    logs.set(ip, validLog);

    const oldestTs = validLog[0];
    const resetTsSec = Math.ceil((oldestTs + windowSizeMs) / 1000);

    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', maxRequests - validLog.length);
    res.setHeader('X-RateLimit-Reset', resetTsSec);

    return next();
  };

  // Expose store and options for inspection/testing
  middleware.logs = logs;
  middleware.windowSizeInSeconds = windowSizeInSeconds;
  middleware.maxRequests = maxRequests;

  return middleware;
}

// Default instance (60 requests / 60 seconds)
export const slidingWindowLogMiddleware = createSlidingWindowLogLimiter({ windowSizeInSeconds: 60, maxRequests: 60 });
