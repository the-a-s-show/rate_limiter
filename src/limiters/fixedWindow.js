import { getClientKey } from '../clientKey.js';
import { requirePositiveInteger } from './options.js';

/**
 * Fixed Window Counter Rate Limiter Middleware (In-Memory)
 * 
 * Strategy:
 * Floors the current Unix timestamp to define static window boundaries.
 * Counts requests per client IP per window. Resets count when a new window begins.
 */

/**
 * Creates a Fixed Window rate limiter middleware.
 * 
 * @param {Object} [options]
 * @param {number} [options.windowSizeInSeconds=60] - Duration of each window in seconds.
 * @param {number} [options.maxRequests=60] - Maximum requests allowed per window.
 * @returns {import('express').RequestHandler} Express middleware function
 */
export function createFixedWindowLimiter(options = {}) {
  const windowSizeInSeconds = requirePositiveInteger('windowSizeInSeconds', options.windowSizeInSeconds ?? 60);
  const maxRequests = requirePositiveInteger('maxRequests', options.maxRequests ?? 60);
  const windowSizeMs = windowSizeInSeconds * 1000;

  // Map of `${clientIp}:${windowIndex}` -> count
  const windows = new Map();

  // Periodic passive cleanup to prevent memory leaks from old windows
  let lastCleanup = Date.now();
  const CLEANUP_INTERVAL_MS = 60 * 1000; // 1 minute

  function cleanupOldWindows(currentWindowIndex) {
    const now = Date.now();
    if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
    
    lastCleanup = now;
    for (const key of windows.keys()) {
      const parts = key.split(':');
      const windowIdx = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(windowIdx) && windowIdx < currentWindowIndex) {
        windows.delete(key);
      }
    }
  }

  const middleware = (req, res, next) => {
    const ip = getClientKey(req);

    const now = Date.now();
    const currentWindowIndex = Math.floor(now / windowSizeMs);
    const windowKey = `${ip}:${currentWindowIndex}`;

    // Trigger memory cleanup if interval elapsed
    cleanupOldWindows(currentWindowIndex);

    // Get current window count or initialize
    const currentCount = (windows.get(windowKey) || 0) + 1;
    windows.set(windowKey, currentCount);

    const resetTimestampMs = (currentWindowIndex + 1) * windowSizeMs;
    const resetTimestampSec = Math.ceil(resetTimestampMs / 1000);
    const remainingRequests = Math.max(0, maxRequests - currentCount);

    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', remainingRequests);
    res.setHeader('X-RateLimit-Reset', resetTimestampSec);

    if (currentCount > maxRequests) {
      const retryAfterSec = Math.ceil((resetTimestampMs - now) / 1000);
      res.setHeader('Retry-After', Math.max(1, retryAfterSec));

      return res.status(429).json({
        error: 'Too Many Requests'
      });
    }

    return next();
  };

  // Expose store and config for testing/inspection
  middleware.windows = windows;
  middleware.windowSizeInSeconds = windowSizeInSeconds;
  middleware.maxRequests = maxRequests;

  return middleware;
}

// Default instance (60 requests per 60 seconds)
export const fixedWindowMiddleware = createFixedWindowLimiter({ windowSizeInSeconds: 60, maxRequests: 60 });
