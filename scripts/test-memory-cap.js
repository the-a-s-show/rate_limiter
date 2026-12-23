// Tests that in-memory limiters track a bounded number of clients, and that a flood of new clients
// doesn't reset the limit of one that keeps sending requests.
import assert from 'node:assert/strict';
import { createFixedWindowLimiter } from '../src/limiters/fixedWindow.js';
import { createSlidingWindowCounterLimiter } from '../src/limiters/slidingWindowCounter.js';
import { createSlidingWindowLogLimiter } from '../src/limiters/slidingWindowLog.js';
import { createTokenBucketLimiter } from '../src/limiters/tokenBucket.js';

const maxClients = 100;
const window = { windowSizeInSeconds: 3600, maxRequests: 2, maxClients };
const limiters = {
  tokenBucket: [createTokenBucketLimiter({ capacity: 2, refillRate: 0.0001, maxClients }), 'buckets'],
  fixedWindow: [createFixedWindowLimiter(window), 'windows'],
  slidingWindowLog: [createSlidingWindowLogLimiter(window), 'logs'],
  slidingWindowCounter: [createSlidingWindowCounterLimiter(window), 'counts']
};

function isAllowed(limiter, ip) {
  let allowed = false;
  const res = { setHeader() {}, status() { return this; }, json() {} };
  limiter({ ip }, res, () => { allowed = true; });
  return allowed;
}

// A fixed clock, so no window can end during the test
const realNow = Date.now;
const now = realNow();
Date.now = () => now;
try {
  for (const [name, [limiter, storeName]] of Object.entries(limiters)) {
    const store = limiter[storeName];
    assert.deepEqual([1, 2, 3].map(() => isAllowed(limiter, 'busy')), [true, true, false], name);
    isAllowed(limiter, 'quiet');

    for (let i = 0; i < 10_000; i++) {
      assert.ok(isAllowed(limiter, `flood-${i}`), `${name}: new clients should still be served`);
      assert.ok(store.size <= maxClients, `${name}: tracking ${store.size} clients`);
      if (i % 50 === 0) assert.equal(isAllowed(limiter, 'busy'), false, `${name}: the flood reset a busy client's limit`);
    }
    assert.ok(store.has('busy') && !store.has('quiet'), `${name}: should forget the least recently seen clients`);
    console.log(`✅ ${name}: tracks at most ${maxClients} clients, busy client stays limited`);
  }
} finally {
  Date.now = realNow;
}
