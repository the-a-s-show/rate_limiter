import Redis from 'ioredis';

// Longest a request may wait for a Redis reply before the limiter gives up on it.
const COMMAND_TIMEOUT_MS = 500;

/**
 * Creates an ioredis client that fails fast, so a Redis outage can't stall HTTP requests.
 * (By default ioredis queues commands while disconnected, for over a minute.)
 * It keeps reconnecting in the background, at most about 5 seconds apart.
 *
 * Connects to REDIS_URL, or else REDIS_HOST / REDIS_PORT / REDIS_PASSWORD.
 *
 * @returns {Redis}
 */
export function createRedisClient() {
  const options = {
    enableOfflineQueue: false, // reject at once while disconnected
    maxRetriesPerRequest: 0, // reject in-flight commands when the connection drops
    commandTimeout: COMMAND_TIMEOUT_MS // Redis is connected but not answering
  };

  if (process.env.REDIS_URL) return new Redis(process.env.REDIS_URL, options);

  return new Redis({
    ...options,
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined
  });
}

/** Resolves to true once the client is ready, or false if that takes longer than timeoutMs. */
export function waitForRedis(redis, timeoutMs) {
  if (redis.status === 'ready') return Promise.resolve(true);
  return new Promise(resolve => {
    const finish = ready => {
      clearTimeout(timer);
      redis.off('ready', onReady);
      resolve(ready);
    };
    const onReady = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    redis.on('ready', onReady);
  });
}
