// Tests that the sliding window counters' Retry-After is exact: waiting that long is enough, and a second less is not.
// Uses a simulated clock. Needs the redis-server binary; starts its own throwaway Redis.
import assert from 'node:assert/strict';
import Redis from 'ioredis';
import { createRedisSlidingWindowCounter } from '../src/limiters/redisSlidingWindowCounter.js';
import { createSlidingWindowCounterLimiter } from '../src/limiters/slidingWindowCounter.js';
import { freePort, startRedis, stop } from './redis-test-helpers.js';

const options = { windowSizeInSeconds: 10, maxRequests: 10 };
const realNow = Date.now;

let beforeSend = async () => {};

async function send(limiter, ip) {
  await beforeSend();
  const headers = {};
  let allowed = false;
  const res = { setHeader(name, value) { headers[name] = value; }, status() { return this; }, json() {} };
  await limiter({ ip }, res, () => { allowed = true; });
  return { allowed, retryAfter: headers['Retry-After'] };
}

async function sendUntilBlocked(limiter, ip) {
  let result;
  do { result = await send(limiter, ip); } while (result.allowed);
  return result.retryAfter;
}

async function testLimiter(name, limiter) {
  let now = 1_000_000_000_000; // the start of a window
  Date.now = () => now;
  try {
    // 10 requests, then 2.9s into the next window: room appears at 3s, although the window ends at 10s
    for (let i = 0; i < 10; i++) await send(limiter, 'example');
    // At exactly 10s the full window still counts in full, so 11 is the first whole second that works
    assert.equal((await send(limiter, 'example')).retryAfter, 11);
    now += 12_900;
    assert.equal(await sendUntilBlocked(limiter, 'example'), 1);

    for (let i = 0; i < 300; i++) {
      const ip = `client-${i}`;
      // Random traffic over two windows, then a burst until blocked
      for (let j = 0; j < 12; j++) {
        now += Math.floor(Math.random() * 2000);
        await send(limiter, ip);
      }
      const retryAfter = await sendUntilBlocked(limiter, ip);
      const blockedAt = now;
      const context = `${name}: Retry-After ${retryAfter}s, ${blockedAt % 10_000}ms into the window`;

      if (retryAfter > 1) {
        now = blockedAt + (retryAfter - 1) * 1000;
        assert.equal((await send(limiter, ip)).allowed, false, `${context}: too long`);
      }
      now = blockedAt + retryAfter * 1000;
      assert.equal((await send(limiter, ip)).allowed, true, `${context}: too short`);
    }
  } finally {
    Date.now = realNow;
  }
  console.log(`✅ ${name}: Retry-After is exact`);
}

await testLimiter('in-memory', createSlidingWindowCounterLimiter(options));

const port = await freePort();
const server = await startRedis(port);
const redisClient = new Redis({ host: '127.0.0.1', port });

// The limiter's script reads Redis's own clock, so swap that for the simulated one
const defineCommand = redisClient.defineCommand.bind(redisClient);
redisClient.defineCommand = (name, definition) => {
  const lua = definition.lua.replace("redis.call('TIME')", "redis.call('HMGET', 'simulated-time', 'seconds', 'microseconds')");
  assert.notEqual(lua, definition.lua, 'expected the script to call TIME');
  defineCommand(name, { ...definition, lua });
};
beforeSend = () => {
  const now = Date.now();
  return redisClient.hset('simulated-time', 'seconds', Math.floor(now / 1000), 'microseconds', (now % 1000) * 1000);
};

try {
  await testLimiter('redis', createRedisSlidingWindowCounter({ name: 'test', ...options, redisClient }));
} finally {
  redisClient.disconnect();
  await stop(server);
}
