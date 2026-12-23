// Tests that server-step6.js answers quickly and still limits (in memory) while Redis is down or frozen,
// and goes back to counting in Redis afterwards.
// Needs the redis-server binary. Starts its own throwaway Redis; never touches the one in .env.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import Redis from 'ioredis';

const serverPath = fileURLToPath(new URL('../src/server-step6.js', import.meta.url));
const LIMIT = 20; // set in server-step6.js
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

async function waitFor(description, check, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `timed out waiting for: ${description}`);
    await sleep(50);
  }
}

const redisPort = await freePort();
const port = await freePort();
let redis;
let app;
let output = '';

async function startRedis() {
  redis = spawn('redis-server', ['--port', String(redisPort), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no']);
  let log = '';
  redis.stdout.on('data', chunk => { log += chunk; });
  await once(redis, 'spawn');
  await waitFor('redis-server', () => log.includes('Ready to accept connections'));
}

async function stop(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill(signal);
  await exited;
}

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
  app = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(port), REDIS_URL: '', REDIS_HOST: '127.0.0.1', REDIS_PORT: String(redisPort), REDIS_PASSWORD: '', TRUST_PROXY: '' }
  });
  app.stdout.on('data', chunk => { output += chunk; });
  app.stderr.on('data', chunk => { output += chunk; });
  await waitFor('app server', () => output.includes('listening on'));
  await expectFallback('Redis down at startup', 400, LIMIT);

  await startRedis();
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
  assert.equal(code, 0, `expected a clean shutdown while Redis is down, got ${code}\n${output}`);
  console.log('✅ Shuts down cleanly while Redis is down');
} finally {
  await stop(app, 'SIGKILL');
  await stop(redis, 'SIGKILL');
}
