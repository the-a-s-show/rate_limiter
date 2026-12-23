// Tests that the Redis limiter uses Redis's clock, not each server's.
// Needs the redis-server binary. Starts its own throwaway Redis.
import assert from 'node:assert/strict';
import Redis from 'ioredis';
import { createRedisSlidingWindowCounter } from '../src/limiters/redisSlidingWindowCounter.js';
import { freePort, startRedis, stop } from './redis-test-helpers.js';

const realNow = Date.now;
const HOUR_MS = 3600 * 1000;

async function send(limiter, ip, clockOffsetMs = 0) {
  const headers = {};
  let allowed = false;
  const res = { setHeader(name, value) { headers[name] = value; }, status() { return this; }, json() {} };
  Date.now = () => realNow() + clockOffsetMs;
  try {
    await limiter({ ip }, res, () => { allowed = true; });
  } finally {
    Date.now = realNow;
  }
  return { allowed, reset: headers['X-RateLimit-Reset'] };
}

const port = await freePort();
const server = await startRedis(port);
const redisClient = new Redis({ host: '127.0.0.1', port });
try {
  const limiter = createRedisSlidingWindowCounter({ name: 'test', windowSizeInSeconds: 3600, maxRequests: 3, redisClient });

  // Servers whose clocks are hours apart
  const results = [];
  for (const offset of [0, 5 * HOUR_MS, -5 * HOUR_MS, 9 * HOUR_MS]) results.push(await send(limiter, '1.1.1.1', offset));
  assert.deepEqual(results.map(r => r.allowed), [true, true, true, false], 'servers should share one count');
  for (const { reset } of results) {
    const secondsLeft = reset - realNow() / 1000;
    assert.ok(secondsLeft > -5 && secondsLeft <= 3600, `reset should follow Redis's clock, got ${secondsLeft}s from now`);
  }
  console.log('✅ Servers with different clocks share one limit');

  const [key] = await redisClient.keys('*');
  const ttl = await redisClient.pttl(key);
  assert.ok(ttl > HOUR_MS - 5000 && ttl <= 2 * HOUR_MS, `key should expire at the end of the next window, got ${ttl}ms`);

  // Moving the saved window forward is the same as Redis's clock stepping back into the previous one
  await redisClient.hincrby(key, 'window', 1);
  assert.equal((await send(limiter, '1.1.1.1')).allowed, false, 'a small step back should not reset the limit');
  console.log('✅ A small step back in Redis\'s clock does not reset limits');
} finally {
  redisClient.disconnect();
  await stop(server);
}
