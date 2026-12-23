// Demo: two servers count the same user at the same moment, first without the Lua script, then with it.
// Run with: npm run demo:race
// Needs the redis-server binary. Starts its own throwaway Redis.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import Redis from 'ioredis';
import { createApp } from '../src/app.js';
import { createRedisSlidingWindowCounter } from '../src/limiters/redisSlidingWindowCounter.js';
import { freePort, sleep, startRedis, stop } from './redis-test-helpers.js';

const LIMIT = 20;
const WINDOW_SECONDS = 10;
const REQUESTS = 100;

// The same algorithm as separate commands. Another server can read the count between our GET and our INCR.
function createUnsafeLimiter(redis) {
  return async (req, res, next) => {
    const now = Date.now() / 1000 / WINDOW_SECONDS;
    const window = Math.floor(now);
    const current = Number(await redis.get(`unsafe:${window}`));
    const previous = Number(await redis.get(`unsafe:${window - 1}`));
    if (current + previous * (1 - (now - window)) >= LIMIT) return res.status(429).json({ error: 'Too Many Requests' });
    await redis.incr(`unsafe:${window}`);
    next();
  };
}

async function runServer(mode, redisPort) {
  const redis = new Redis({ host: '127.0.0.1', port: Number(redisPort) });
  await once(redis, 'ready');
  const limiter = mode === 'unsafe'
    ? createUnsafeLimiter(redis)
    : createRedisSlidingWindowCounter({ name: 'demo', maxRequests: LIMIT, windowSizeInSeconds: WINDOW_SECONDS, redisClient: redis });
  const server = createApp(limiter).listen(0, () => process.send(server.address().port));
}

async function runDemo() {
  const redisPort = await freePort();
  const redis = await startRedis(redisPort);
  const servers = [];
  try {
    console.log(`\nLimit: ${LIMIT} requests per ${WINDOW_SECONDS}s. Sending ${REQUESTS} at once from one user, split across 2 servers.\n`);
    for (const [mode, title] of [['unsafe', 'WITHOUT Lua (GET, then INCR)'], ['lua', 'WITH the atomic Lua script']]) {
      const pair = [0, 1].map(() => fork(fileURLToPath(import.meta.url), [mode, String(redisPort)]));
      servers.push(...pair);
      const ports = (await Promise.all(pair.map(child => once(child, 'message')))).map(([port]) => port);

      // Don't let the burst cross into a new window
      const left = WINDOW_SECONDS * 1000 - (Date.now() % (WINDOW_SECONDS * 1000));
      if (left < 2000) await sleep(left + 50);

      const allowed = [0, 0];
      await Promise.all(Array.from({ length: REQUESTS }, async (_, i) => {
        const res = await fetch(`http://localhost:${ports[i % 2]}/limited`);
        await res.text();
        if (res.status === 200) allowed[i % 2]++;
      }));
      const total = allowed[0] + allowed[1];
      console.log(title);
      console.log(`  Server A allowed: ${allowed[0]}`);
      console.log(`  Server B allowed: ${allowed[1]}`);
      console.log(`  Total allowed:    ${total} of ${LIMIT}  ${total === LIMIT ? '✅ correct' : `❌ ${total - LIMIT} too many`}\n`);
    }
  } finally {
    await Promise.all(servers.map(server => stop(server)));
    await stop(redis);
  }
}

const [mode, redisPort] = process.argv.slice(2);
if (mode) await runServer(mode, redisPort);
else await runDemo();
