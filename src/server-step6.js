import 'dotenv/config';
import { createApp } from './app.js';
import { createRedisSlidingWindowCounter } from './limiters/redisSlidingWindowCounter.js';
import { createRedisClient, waitForRedis } from './redisClient.js';

const PORT = process.env.PORT || 3000;

const STARTUP_WAIT_MS = 2000;

const redis = createRedisClient();

redis.on('connect', () => {
  console.log(`[Server PORT ${PORT}] Connected to Redis server successfully.`);
});

redis.on('error', (err) => {
  console.error(`[Server PORT ${PORT}] Redis connection error:`, err);
});

// Configure Redis Sliding Window Counter (Max 20 requests per 10-second window)
const redisLimiter = createRedisSlidingWindowCounter({
  name: 'limited',
  windowSizeInSeconds: 10,
  maxRequests: 20,
  redisClient: redis
});

const app = createApp(redisLimiter);

// Limits aren't shared between servers until Redis is ready, so give it a moment before accepting traffic
if (!(await waitForRedis(redis, STARTUP_WAIT_MS))) {
  console.warn(`[Server PORT ${PORT}] Redis is not available; using this server's own in-memory limits until it connects.`);
}

const server = app.listen(PORT, () => {
  console.log(`Server (Step 6 - Redis Distributed Rate Limiter) listening on http://localhost:${PORT}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by Redis Distributed Limiter: Max 20 req / 10s window)`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  server.close(() => {
    // quit() rejects if Redis is down; disconnect() also stops the reconnect attempts
    redis.quit().catch(() => redis.disconnect());
  });
});
