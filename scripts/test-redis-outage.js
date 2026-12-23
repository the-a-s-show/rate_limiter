// Tests that server-step6.js keeps answering quickly while Redis is down or frozen, and limits again afterwards.
// Needs the redis-server binary. Starts its own throwaway Redis; never touches the one in .env.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const serverPath = fileURLToPath(new URL('../src/server-step6.js', import.meta.url));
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
  return { status: res.status, counted: res.headers.has('x-ratelimit-limit'), ms: performance.now() - start };
}

async function expectUncounted(label, maxMs) {
  const results = await Promise.all(Array.from({ length: 30 }, request));
  const slowest = Math.max(...results.map(r => r.ms));
  assert.ok(results.every(r => r.status === 200 && !r.counted), `${label}: requests should be allowed without limiting`);
  assert.ok(slowest < maxMs, `${label}: slowest request took ${slowest.toFixed(0)}ms`);
  console.log(`✅ ${label}: 30 requests allowed, slowest ${slowest.toFixed(0)}ms`);
}

async function expectLimiting(label) {
  await waitFor('limiter to reconnect', async () => (await request()).counted, 15000);
  const results = await Promise.all(Array.from({ length: 60 }, request));
  assert.ok(results.some(r => r.status === 429), `${label}: expected some 429s`);
  console.log(`✅ ${label}: rate limiting is active`);
}

try {
  // Start the app while Redis is down
  app = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(port), REDIS_URL: '', REDIS_HOST: '127.0.0.1', REDIS_PORT: String(redisPort), REDIS_PASSWORD: '', TRUST_PROXY: '' }
  });
  app.stdout.on('data', chunk => { output += chunk; });
  app.stderr.on('data', chunk => { output += chunk; });
  await waitFor('app server', () => output.includes('listening on'));
  await expectUncounted('Redis down at startup', 400);

  await startRedis();
  await expectLimiting('Redis comes up');

  redis.kill('SIGSTOP');
  await expectUncounted('Redis frozen', 1500);
  redis.kill('SIGCONT');
  await expectLimiting('Redis unfreezes');

  await stop(redis, 'SIGKILL');
  await waitFor('app to notice the crash', async () => !(await request()).counted);
  await expectUncounted('Redis crashes', 400);

  const exited = once(app, 'exit');
  app.kill('SIGTERM');
  const [code] = await Promise.race([exited, sleep(8000).then(() => ['timeout'])]);
  assert.equal(code, 0, `expected a clean shutdown while Redis is down, got ${code}\n${output}`);
  console.log('✅ Shuts down cleanly while Redis is down');
} finally {
  await stop(app, 'SIGKILL');
  await stop(redis, 'SIGKILL');
}
