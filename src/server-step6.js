import 'dotenv/config';
import Redis from 'ioredis';
import { createApp } from './app.js';
import { createRedisSlidingWindowCounter } from './limiters/redisSlidingWindowCounter.js';

const PORT = process.env.PORT || 3000;

// Initialize ioredis client
let redis;
if (process.env.REDIS_URL) {
  redis = new Redis(process.env.REDIS_URL);
} else {
  redis = new Redis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined
  });
}

redis.on('connect', () => {
  console.log(`[Server PORT ${PORT}] Connected to Redis server successfully.`);
});

redis.on('error', (err) => {
  console.error(`[Server PORT ${PORT}] Redis connection error:`, err);
});

// Configure Redis Sliding Window Counter (Max 20 requests per 10-second window)
const redisLimiter = createRedisSlidingWindowCounter({
  windowSizeInSeconds: 10,
  maxRequests: 20,
  redisClient: redis
});

const app = createApp(redisLimiter);

const server = app.listen(PORT, () => {
  console.log(`Server (Step 6 - Redis Distributed Rate Limiter) listening on http://localhost:${PORT}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by Redis Distributed Limiter: Max 20 req / 10s window)`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  server.close(() => {
    redis.quit();
  });
});
