// Tests client identification and the limiter in the default server (src/server.js).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createTokenBucketLimiter } from '../src/limiters/tokenBucket.js';
import { createFixedWindowLimiter } from '../src/limiters/fixedWindow.js';
import { createSlidingWindowLogLimiter } from '../src/limiters/slidingWindowLog.js';
import { createSlidingWindowCounterLimiter } from '../src/limiters/slidingWindowCounter.js';
import { createRedisSlidingWindowCounter } from '../src/limiters/redisSlidingWindowCounter.js';

const serverPath = fileURLToPath(new URL('../src/server.js', import.meta.url));

function startServer(env) {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: '0', TRUST_PROXY: '', RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW_SECONDS: '3600', ...env }
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  return { child, getOutput: () => output };
}

async function statuses(baseUrl, forwardedFor) {
  const result = [];
  for (const value of forwardedFor) {
    const res = await fetch(`${baseUrl}/limited`, { headers: { 'X-Forwarded-For': value } });
    await res.text();
    result.push(res.status);
  }
  return result;
}

async function withApp(limiter, trustProxy, fn) {
  const server = createApp(limiter, { trustProxy }).listen(0);
  await once(server, 'listening');
  try {
    await fn(`http://localhost:${server.address().port}`);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

// Stand-in for Redis: counts by key, enough to see which client each request is charged to.
function fakeRedis() {
  const counts = new Map();
  return {
    async slidingWindowCounter(key, max, windowSeconds) {
      const count = (counts.get(key) || 0) + 1;
      counts.set(key, count);
      return [count <= max ? 1 : 0, Math.max(0, max - count), count, 0, 0, Date.now() + windowSeconds * 1000];
    }
  };
}

const window = { windowSizeInSeconds: 3600, maxRequests: 2 };
const limiters = {
  tokenBucket: () => createTokenBucketLimiter({ capacity: 2, refillRate: 0.001 }),
  fixedWindow: () => createFixedWindowLimiter(window),
  slidingWindowLog: () => createSlidingWindowLogLimiter(window),
  slidingWindowCounter: () => createSlidingWindowCounterLimiter(window),
  redis: () => createRedisSlidingWindowCounter({ name: 'test', ...window, redisClient: fakeRedis() })
};

for (const [name, create] of Object.entries(limiters)) {
  await withApp(create(), false, async url => {
    assert.deepEqual(await statuses(url, ['1.1.1.1', '2.2.2.2', '3.3.3.3']), [200, 200, 429], `${name}: spoofed header`);
  });
  await withApp(create(), 1, async url => {
    // The trusted proxy appends the real client last; anything before it came from the client.
    assert.deepEqual(await statuses(url, ['8.8.8.1, 1.1.1.1', '8.8.8.2, 1.1.1.1', '8.8.8.3, 1.1.1.1', '2.2.2.2']),
      [200, 200, 429, 200], `${name}: behind one proxy`);
  });
  console.log(`✅ ${name}: ignores spoofed IPs, separates clients behind a trusted proxy`);
}

async function expectError(url, options, status, error) {
  const res = await fetch(url, options);
  assert.equal(res.status, status);
  assert.deepEqual(await res.json(), { error });
}

const logged = [];
const consoleError = console.error;
console.error = (...args) => logged.push(args);
try {
  await withApp((req, res, next) => next(new Error('secret detail')), false, async url => {
    const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    await expectError(`${url}/limited`, post('{bad'), 400, 'Invalid JSON');
    await expectError(`${url}/limited`, post(JSON.stringify('x'.repeat(200 * 1024))), 413, 'Payload Too Large');
    assert.equal(logged.length, 0, 'client mistakes should not be logged');
    await expectError(`${url}/limited`, {}, 500, 'Internal Server Error');
    assert.equal(logged.length, 1, 'server errors should be logged');
  });
} finally {
  console.error = consoleError;
}
console.log('✅ errors: returned as JSON without stack traces');

const { child, getOutput } = startServer({});
try {
  const deadline = Date.now() + 5000;
  let port;
  while (!(port = getOutput().match(/localhost:(\d+)/)?.[1])) {
    assert.ok(Date.now() < deadline && child.exitCode === null, `server did not start: ${getOutput()}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const url = `http://localhost:${port}`;
  assert.deepEqual(await statuses(url, ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4']), [200, 200, 200, 429]);
  assert.equal((await fetch(`${url}/unlimited`)).status, 200);
  console.log('✅ server.js: /limited is limited, /unlimited is not');
} finally {
  child.kill();
}

const invalid = [
  { RATE_LIMIT_MAX: 'abc' }, { RATE_LIMIT_MAX: '0' }, { RATE_LIMIT_WINDOW_SECONDS: '-5' },
  { TRUST_PROXY: 'true' }, { TRUST_PROXY: 'not-an-ip' }
];
await Promise.all(invalid.map(async env => {
  const { child } = startServer(env);
  const timer = setTimeout(() => child.kill(), 5000);
  const [code] = await once(child, 'exit');
  clearTimeout(timer);
  assert.equal(code, 1, `expected startup to fail for ${JSON.stringify(env)}`);
}));
console.log('✅ server.js: refuses to start with invalid settings');
