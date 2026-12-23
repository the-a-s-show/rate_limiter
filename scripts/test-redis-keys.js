// Tests the Redis keys: limiters with different names count separately, and the script works on Redis Cluster.
// Needs the redis-server binary (7.0+). Starts its own throwaway one-node cluster.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Redis from 'ioredis';
import { createRedisSlidingWindowCounter } from '../src/limiters/redisSlidingWindowCounter.js';
import { freePort, startRedis, stop, waitFor } from './redis-test-helpers.js';

async function countAllowed(limiter, requests, ip) {
  let allowed = 0;
  const res = { setHeader() {}, status() { return this; }, json() {} };
  for (let i = 0; i < requests; i++) await limiter({ ip }, res, () => { allowed++; });
  return allowed;
}

const port = await freePort();
const dir = await mkdtemp(join(tmpdir(), 'rate-limiter-test-')); // cluster mode writes a nodes.conf file
let server;
let admin;
let cluster;

try {
  server = await startRedis(port, [
    '--cluster-enabled', 'yes',
    '--cluster-port', String(await freePort()),
    '--cluster-announce-ip', '127.0.0.1', // a lone node doesn't know its own address, and clients need it
    '--dir', dir
  ]);
  admin = new Redis({ host: '127.0.0.1', port });
  await admin.call('CLUSTER', 'ADDSLOTSRANGE', '0', '16383');
  await waitFor('cluster to be ready', async () => (await admin.call('CLUSTER', 'INFO')).includes('cluster_state:ok'));

  cluster = new Redis.Cluster([{ host: '127.0.0.1', port }], {
    clusterRetryStrategy: attempts => (attempts > 10 ? null : 100) // fail rather than reconnect forever
  });
  await cluster.ping();
  const options = { windowSizeInSeconds: 3600, redisClient: cluster };
  const strict = createRedisSlidingWindowCounter({ ...options, name: 'strict', maxRequests: 2 });
  const strictOnAnotherServer = createRedisSlidingWindowCounter({ ...options, name: 'strict', maxRequests: 2 });
  const relaxed = createRedisSlidingWindowCounter({ ...options, name: 'relaxed', maxRequests: 5 });

  for (const ip of ['1.1.1.1', '2001:db8::1']) {
    assert.equal(await countAllowed(relaxed, 10, ip), 5);
    assert.equal(await countAllowed(strict, 10, ip), 2, 'a different name should have its own count');
    assert.equal(await countAllowed(strictOnAnotherServer, 10, ip), 0, 'the same name should share its count');
  }

  // Counts above would look the same from the in-memory fallback, so check they were really stored in Redis
  const keys = (await admin.keys('*')).map(key => key.replace(/\d+$/, '<window>')).sort();
  assert.deepEqual(keys, [
    'rl:relaxed:3600s:{1.1.1.1}:<window>', 'rl:relaxed:3600s:{2001:db8:0:0::/64}:<window>',
    'rl:strict:3600s:{1.1.1.1}:<window>', 'rl:strict:3600s:{2001:db8:0:0::/64}:<window>'
  ]);
  console.log('✅ Redis keys: limiters count separately by name, and work on Redis Cluster');
} finally {
  cluster?.disconnect();
  admin?.disconnect();
  await stop(server);
  await rm(dir, { recursive: true, force: true });
}
