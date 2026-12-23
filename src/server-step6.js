import 'dotenv/config';
import { createApp } from './app.js';
import { readPositiveInt } from './config.js';
import { createRedisSlidingWindowCounter } from './limiters/redisSlidingWindowCounter.js';
import { createRedisClient, waitForRedis } from './redisClient.js';

const PORT = process.env.PORT || 3000;
const maxRequests = readPositiveInt('RATE_LIMIT_MAX', 20);
const windowSizeInSeconds = readPositiveInt('RATE_LIMIT_WINDOW_SECONDS', 10);

const onRedisFailure = process.env.REDIS_FAILURE_MODE?.trim() || 'open';

const STARTUP_WAIT_MS = 2000;

const redis = createRedisClient();

redis.on('connect', () => {
  console.log(`[Server PORT ${PORT}] Connected to Redis server successfully.`);
});

redis.on('error', (err) => {
  console.error(`[Server PORT ${PORT}] Redis connection error:`, err);
});

const redisLimiter = createRedisSlidingWindowCounter({
  name: 'limited',
  windowSizeInSeconds,
  maxRequests,
  onRedisFailure,
  redisClient: redis
});

const app = createApp(redisLimiter);

// Shared limits don't apply until Redis is ready, so give it a moment before accepting traffic
if (!(await waitForRedis(redis, STARTUP_WAIT_MS))) {
  const effect = onRedisFailure === 'open' ? '/limited is NOT rate limited' : "using this server's own in-memory limits";
  console.warn(`[Server PORT ${PORT}] Redis is not available; ${effect} until it connects.`);
}

const server = app.listen(PORT, () => {
  console.log(`Server (Step 6 - Redis Distributed Rate Limiter) listening on http://localhost:${PORT}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by Redis Distributed Limiter: Max ${maxRequests} req / ${windowSizeInSeconds}s per client IP)`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  server.close(() => {
    // quit() rejects if Redis is down; disconnect() also stops the reconnect attempts
    redis.quit().catch(() => redis.disconnect());
  });
});
