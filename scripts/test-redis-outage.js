// Tests REDIS_FAILURE_MODE=memory: server-step6.js answers quickly and still limits (in memory) while Redis is down or frozen,
// and goes back to counting in Redis afterwards.
// Needs the redis-server binary. Starts its own throwaway Redis; never touches the one in .env.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import Redis from 'ioredis';
import { freePort, sleep, startRedis, startStep6Server, stop, waitFor } from './redis-test-helpers.js';

const LIMIT = 20; // set by startStep6Server

const redisPort = await freePort();
const port = await freePort();
let redis;
let app;

async function request() {
  const start = performance.now();
  const res = await fetch(`http://localhost:${port}/limited`, { signal: AbortSignal.timeout(5000) });
  await res.text();
  return { status: res.status, limit: res.headers.get('x-ratelimit-limit'), ms: performance.now() - start };
}

// minAllowed is only known for the first burst; later ones may follow earlier requests in the same window.
async function expectFallback(label, maxMs, minAllowed = 0) {
  const results = await Promise.all(Array.from({ length: 60 }, request));
  const slowest = Math.max(...results.map(r => r.ms));
  const allowed = results.filter(r => r.status === 200).length;
  assert.ok(results.every(r => r.limit === String(LIMIT)), `${label}: every response should have rate limit headers`);
  assert.ok(results.every(r => r.status === 200 || r.status === 429), `${label}: unexpected status`);
  // One extra can be admitted if the burst crosses into a new window
  assert.ok(allowed >= minAllowed && allowed <= LIMIT + 1, `${label}: ${allowed} of 60 requests allowed`);
  assert.ok(slowest < maxMs, `${label}: slowest request took ${slowest.toFixed(0)}ms`);
  console.log(`✅ ${label}: in-memory limit applied (${allowed} of 60 allowed), slowest ${slowest.toFixed(0)}ms`);
}

async function expectRedisCounting(label) {
  const client = new Redis({ host: '127.0.0.1', port: redisPort });
  try {
    await sleep(200); // let commands sent during a freeze finish, so they aren't mistaken for new ones
    await client.flushall();
    await waitFor('requests to be counted in Redis', async () => {
      await request();
      return (await client.dbsize()) > 0;
    }, 15000);
  } finally {
    client.disconnect();
  }
  console.log(`✅ ${label}: counting in Redis again`);
}

try {
  // Start the app while Redis is down
  app = await startStep6Server(port, redisPort, { REDIS_FAILURE_MODE: 'memory' });
  await expectFallback('Redis down at startup', 400, LIMIT);

  redis = await startRedis(redisPort);
  await expectRedisCounting('Redis comes up');

  redis.kill('SIGSTOP');
  await expectFallback('Redis frozen', 1500);
  redis.kill('SIGCONT');
  await expectRedisCounting('Redis unfreezes');

  await stop(redis, 'SIGKILL');
  await expectFallback('Redis crashes', 400);

  const exited = once(app, 'exit');
  app.kill('SIGTERM');
  const [code] = await Promise.race([exited, sleep(8000).then(() => ['timeout'])]);
  assert.equal(code, 0, `expected a clean shutdown while Redis is down, got ${code}`);
  console.log('✅ Shuts down cleanly while Redis is down');
} finally {
  await stop(app, 'SIGKILL');
  await stop(redis, 'SIGKILL');
}
