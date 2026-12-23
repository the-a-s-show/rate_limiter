// Tests that every limiter rejects invalid options when it is created.
import assert from 'node:assert/strict';
import { createFixedWindowLimiter } from '../src/limiters/fixedWindow.js';
import { createRedisSlidingWindowCounter } from '../src/limiters/redisSlidingWindowCounter.js';
import { createSlidingWindowCounterLimiter } from '../src/limiters/slidingWindowCounter.js';
import { createSlidingWindowLogLimiter } from '../src/limiters/slidingWindowLog.js';
import { createTokenBucketLimiter } from '../src/limiters/tokenBucket.js';

const redisClient = { slidingWindowCounter() {} }; // never called
const createRedis = options => createRedisSlidingWindowCounter({ name: 'test', redisClient, ...options });

const notPositive = [NaN, 0, -1, Infinity, '10', true];
const notPositiveInteger = [...notPositive, 1.5];

function expectRejected(label, create, option, values) {
  for (const value of values) {
    assert.throws(() => create({ [option]: value }), { name: 'TypeError', message: new RegExp(`^${option} `) },
      `${label} should reject ${option}: ${String(value)}`);
  }
}

const windowLimiters = {
  fixedWindow: createFixedWindowLimiter,
  slidingWindowLog: createSlidingWindowLogLimiter,
  slidingWindowCounter: createSlidingWindowCounterLimiter,
  redis: createRedis
};
for (const [label, create] of Object.entries(windowLimiters)) {
  create({});
  create({ maxRequests: 1, windowSizeInSeconds: 1 });
  expectRejected(label, create, 'maxRequests', notPositiveInteger);
  expectRejected(label, create, 'windowSizeInSeconds', notPositiveInteger);
  expectRejected(label, create, 'maxClients', notPositiveInteger);
}

createTokenBucketLimiter();
createTokenBucketLimiter({ capacity: 1, refillRate: 0.5 });
expectRejected('tokenBucket', createTokenBucketLimiter, 'capacity', notPositiveInteger);
expectRejected('tokenBucket', createTokenBucketLimiter, 'maxClients', notPositiveInteger);
expectRejected('tokenBucket', createTokenBucketLimiter, 'refillRate', notPositive);

expectRejected('redis', createRedis, 'name', [undefined, '', 'a:b', '{a}', 5]);
expectRejected('redis', createRedis, 'onRedisFailure', ['closed', '', true]);

console.log('✅ All limiters reject invalid options');
