/**
 * Sliding Window Counter Rate Limiter Middleware (In-Memory)
 * 
 * Strategy:
 * Hybrid approach combining Fixed Window speed with Sliding Window smoothness.
 * Uses only two integer counters per IP (current window count and previous window count)
 * and computes a weighted average count:
 * 
 * estimatedTotalCount = currentWindowCount + previousWindowCount * (1 - timeElapsedPercentage)
 */

/**
 * Creates a Sliding Window Counter rate limiter middleware.
 * 
 * @param {Object} [options]
 * @param {number} [options.windowSizeInSeconds=60] - Window duration in seconds.
 * @param {number} [options.maxRequests=60] - Maximum allowed requests in the sliding window.
 * @returns {import('express').RequestHandler} Express middleware function
 */
export function createSlidingWindowCounterLimiter(options = {}) {
  const windowSizeInSeconds = options.windowSizeInSeconds ?? 60;
  const maxRequests = options.maxRequests ?? 60;
  const windowSizeMs = windowSizeInSeconds * 1000;

  // Map of `${clientIp}:${windowIndex}` -> integer count
  const counts = new Map();

  // Periodic passive cleanup to prevent memory leaks from expired windows
  let lastCleanup = Date.now();
  const CLEANUP_INTERVAL_MS = 60 * 1000; // 1 minute

  function cleanupOldWindows(currentWindowIndex) {
    const now = Date.now();
    if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
    lastCleanup = now;

    // Delete keys older than previous window (windowIndex < currentWindowIndex - 1)
    for (const key of counts.keys()) {
      const parts = key.split(':');
      const windowIdx = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(windowIdx) && windowIdx < currentWindowIndex - 1) {
        counts.delete(key);
      }
    }
  }

  const middleware = (req, res, next) => {
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() ||
               req.socket.remoteAddress ||
               req.ip ||
               '127.0.0.1';

    const now = Date.now();
    const currentWindowIndex = Math.floor(now / windowSizeMs);
    const previousWindowIndex = currentWindowIndex - 1;

    cleanupOldWindows(currentWindowIndex);

    const currentKey = `${ip}:${currentWindowIndex}`;
    const previousKey = `${ip}:${previousWindowIndex}`;

    const currentWindowCount = counts.get(currentKey) || 0;
    const previousWindowCount = counts.get(previousKey) || 0;

    const currentWindowStartTime = currentWindowIndex * windowSizeMs;
    const timeElapsedInCurrentWindow = now - currentWindowStartTime;
    const timeElapsedPercentage = timeElapsedInCurrentWindow / windowSizeMs;

    const previousWindowWeight = 1 - timeElapsedPercentage;
    const estimatedTotalCount = currentWindowCount + (previousWindowCount * previousWindowWeight);

    const resetTimestampMs = (currentWindowIndex + 1) * windowSizeMs;
    const resetTimestampSec = Math.ceil(resetTimestampMs / 1000);

    if (estimatedTotalCount >= maxRequests) {
      const retryAfterSec = Math.ceil((resetTimestampMs - now) / 1000);

      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', 0);
      res.setHeader('X-RateLimit-Reset', resetTimestampSec);
      res.setHeader('Retry-After', Math.max(1, retryAfterSec));

      return res.status(429).json({
        error: 'Too Many Requests'
      });
    }

    // Admit request and increment current window count
    const newCurrentCount = currentWindowCount + 1;
    counts.set(currentKey, newCurrentCount);

    const newEstimatedCount = newCurrentCount + (previousWindowCount * previousWindowWeight);
    const remainingRequests = Math.max(0, Math.floor(maxRequests - newEstimatedCount));

    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', remainingRequests);
    res.setHeader('X-RateLimit-Reset', resetTimestampSec);

    return next();
  };

  // Expose internal store for inspection/testing
  middleware.counts = counts;
  middleware.windowSizeInSeconds = windowSizeInSeconds;
  middleware.maxRequests = maxRequests;

  return middleware;
}

// Default instance (60 requests / 60 seconds)
export const slidingWindowCounterMiddleware = createSlidingWindowCounterLimiter({ windowSizeInSeconds: 60, maxRequests: 60 });
