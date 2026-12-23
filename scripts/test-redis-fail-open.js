// Tests failing open (the default): when Redis crashes while two servers are under load, every request still
// gets a quick answer, and the shared limit applies again once Redis is back.
// Needs the redis-server binary. Starts its own throwaway Redis; never touches the one in .env.
import assert from 'node:assert/strict';
import autocannon from 'autocannon';
import Redis from 'ioredis';
import { freePort, sleep, startRedis, startStep6Server, stop, waitFor } from './redis-test-helpers.js';

const LIMIT = 20; // set by startStep6Server
const WINDOW_MS = 10 * 1000;

const redisPort = await freePort();
const ports = [await freePort(), await freePort()];
const urls = ports.map(port => `http://localhost:${port}/limited`);
let redis;
let servers = [];
let admin;

async function load(seconds) {
  const results = await Promise.all(urls.map(url => autocannon({ url, connections: 5, duration: seconds })));
  const sum = field => results.reduce((total, result) => total + result[field], 0);
  return {
    allowed: sum('2xx'), blocked: sum('4xx'), serverErrors: sum('5xx'), failed: sum('errors') + sum('timeouts'),
    slowestMs: Math.max(...results.map(result => result.latency.max))
  };
}

// Load the servers from zero, inside a single window
async function expectSharedLimit(label) {
  const remaining = WINDOW_MS - (Date.now() % WINDOW_MS);
  await sleep(remaining < 4000 ? remaining + 50 : 0);
  await admin.flushall();
  const result = await load(2);
  assert.equal(result.allowed, LIMIT, `${label}: expected exactly ${LIMIT} requests allowed across both servers`);
  assert.ok(result.blocked > 0, `${label}: expected some 429s`);
  console.log(`✅ ${label}: ${result.allowed} allowed and ${result.blocked} blocked across two servers`);
}

try {
  redis = await startRedis(redisPort);
  admin = new Redis({ host: '127.0.0.1', port: redisPort });
  admin.on('error', () => {}); // expected while Redis is down
  servers = await Promise.all(ports.map(port => startStep6Server(port, redisPort)));
  await expectSharedLimit('Redis up');

  const underLoad = load(3);
  await sleep(1000);
  await stop(redis, 'SIGKILL');
  const outage = await underLoad;
  assert.equal(outage.serverErrors + outage.failed, 0, 'no request should fail when Redis crashes');
  assert.ok(outage.allowed > 1000, `requests should be allowed during the outage, got ${outage.allowed}`);
  assert.ok(outage.slowestMs < 1000, `slowest request took ${outage.slowestMs}ms`);
  console.log(`✅ Redis crashes under load: ${outage.allowed} allowed, 0 failed, slowest ${outage.slowestMs}ms`);

  // Responses only have rate limit headers when Redis answered
  redis = await startRedis(redisPort);
  for (const url of urls) {
    await waitFor('server to reconnect', async () => {
      const res = await fetch(url);
      await res.text();
      return res.headers.has('x-ratelimit-limit');
    }, 15000);
  }
  await expectSharedLimit('Redis back');
} finally {
  admin?.disconnect();
  await Promise.all(servers.map(server => stop(server)));
  await stop(redis, 'SIGKILL');
}
