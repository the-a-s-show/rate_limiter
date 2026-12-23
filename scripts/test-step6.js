// Needs the redis-server binary. Starts its own throwaway Redis; never touches the one in .env.
import Redis from 'ioredis';
import autocannon from 'autocannon';
import { freePort, sleep, startRedis, startStep6Server, stop } from './redis-test-helpers.js';

const WINDOW_MS = 10 * 1000; // set by startStep6Server

// Counts carry over by a changing weight between windows, so keep each scenario inside a single window
async function waitForRoomInWindow(neededMs) {
  const remaining = WINDOW_MS - (Date.now() % WINDOW_MS);
  if (remaining < neededMs) await sleep(remaining + 50);
}

async function runDistributedTest() {
  console.log(`\n==================================================`);
  console.log(`🧪 Testing Step 6: Distributed Rate Limiting via Redis`);
  console.log(`==================================================\n`);

  let redisServer;
  let redis;
  let server1;
  let server2;
  let customServer;

  try {
    const redisPort = await freePort();
    const PORT1 = await freePort();
    const PORT2 = await freePort();
    const url1 = `http://localhost:${PORT1}`;
    const url2 = `http://localhost:${PORT2}`;

    console.log(`1. Starting a throwaway Redis on Port ${redisPort}, Server 1 on Port ${PORT1} and Server 2 on Port ${PORT2}...`);
    redisServer = await startRedis(redisPort);
    redis = new Redis({ host: '127.0.0.1', port: redisPort });
    server1 = await startStep6Server(PORT1, redisPort);
    server2 = await startStep6Server(PORT2, redisPort);
    console.log(`   ✅ Both servers are online.\n`);

    // ----------------------------------------------------
    // Scenario A: Shared Limit Verification (20 total across both servers)
    // ----------------------------------------------------
    console.log(`2. Sending 20 requests alternating between Server 1 (${PORT1}) and Server 2 (${PORT2})...`);
    const totalMaxRequests = 20;
    await waitForRoomInWindow(3000);

    for (let i = 1; i <= totalMaxRequests; i++) {
      const targetUrl = (i % 2 === 1) ? `${url1}/limited` : `${url2}/limited`;
      const serverLabel = (i % 2 === 1) ? `Server 1 (${PORT1})` : `Server 2 (${PORT2})`;

      const res = await fetch(targetUrl);
      const remaining = res.headers.get('x-ratelimit-remaining');
      console.log(`   Req #${i} -> ${serverLabel}: Status ${res.status} | Remaining: ${remaining}`);

      if (res.status !== 200) {
        throw new Error(`Expected request #${i} on ${serverLabel} to return 200 OK, got ${res.status}`);
      }
    }
    console.log(`   ✅ 20 requests distributed across BOTH servers succeeded (200 OK).\n`);

    // ----------------------------------------------------
    // Scenario B: 21st Request Rejection on Server 1 & Server 2
    // ----------------------------------------------------
    console.log(`3. Testing 21st request on Server 1 (${PORT1})...`);
    const res21_S1 = await fetch(`${url1}/limited`);
    console.log(`   Req #21 -> Server 1 (${PORT1}): Status ${res21_S1.status} | Body:`, await res21_S1.json());

    if (res21_S1.status !== 429) {
      throw new Error(`Expected 21st request on Server 1 to be blocked with 429, got ${res21_S1.status}`);
    }

    console.log(`4. Testing 22nd request on Server 2 (${PORT2})...`);
    const res22_S2 = await fetch(`${url2}/limited`);
    console.log(`   Req #22 -> Server 2 (${PORT2}): Status ${res22_S2.status} | Body:`, await res22_S2.json());

    if (res22_S2.status !== 429) {
      throw new Error(`Expected 22nd request on Server 2 to be blocked with 429, got ${res22_S2.status}`);
    }

    console.log(`   ✅ Shared state verified! Server 2 rejected excess traffic based on count recorded by Server 1!\n`);

    // ----------------------------------------------------
    // Scenario C: Concurrent Autocannon Load Test across cluster
    // ----------------------------------------------------
    console.log(`5. Running Autocannon load test distributed against Server 1 and Server 2...`);

    // Start the 2s load test from zero
    await waitForRoomInWindow(4000);
    await redis.flushall();

    const result1 = autocannon({ url: `${url1}/limited`, connections: 5, duration: 2 });
    const result2 = autocannon({ url: `${url2}/limited`, connections: 5, duration: 2 });

    const [res1, res2] = await Promise.all([result1, result2]);
    const total2xx = res1['2xx'] + res2['2xx'];
    const total4xx = res1['4xx'] + res2['4xx'];

    console.log(`   Distributed Autocannon Load Test Results:`);
    console.log(`   - Server 1 (${PORT1}): 2xx=${res1['2xx']}, 4xx=${res1['4xx']}`);
    console.log(`   - Server 2 (${PORT2}): 2xx=${res2['2xx']}, 4xx=${res2['4xx']}`);
    console.log(`   - Cluster Combined 2xx: ${total2xx}`);
    console.log(`   - Cluster Combined 4xx (Blocked): ${total4xx}`);

    if (total2xx !== totalMaxRequests) {
      throw new Error(`Expected exactly ${totalMaxRequests} requests allowed across both servers, got ${total2xx}`);
    }
    if (total4xx <= 0) {
      throw new Error(`Expected cluster 4xx rate limit enforcement under load test.`);
    }

    console.log(`   ✅ Distributed cluster load test passed successfully!\n`);

    // ----------------------------------------------------
    // Scenario D: Limit set through the environment
    // ----------------------------------------------------
    console.log(`6. Testing RATE_LIMIT_MAX and RATE_LIMIT_WINDOW_SECONDS...`);
    const customPort = await freePort();
    customServer = await startStep6Server(customPort, redisPort, { RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW_SECONDS: '3600' });
    const customStatuses = [];
    for (let i = 0; i < 4; i++) customStatuses.push((await fetch(`http://localhost:${customPort}/limited`)).status);
    if (customStatuses.join() !== '200,200,200,429') {
      throw new Error(`Expected 3 requests allowed with RATE_LIMIT_MAX=3, got ${customStatuses}`);
    }
    if ((await redis.keys('rl:limited:3600s:*')).length !== 1) {
      throw new Error(`Expected the count to be stored in Redis with a 3600s window`);
    }

    for (const name of ['RATE_LIMIT_MAX', 'RATE_LIMIT_WINDOW_SECONDS']) {
      const error = await startStep6Server(await freePort(), redisPort, { [name]: 'abc' }).then(stop, err => err);
      if (!error?.message.includes(`${name} must be a positive whole number`)) {
        throw new Error(`Expected the server to refuse to start with ${name}=abc, got: ${error?.message}`);
      }
    }
    console.log(`   ✅ Custom limit applied, invalid values rejected at startup.\n`);

    console.log(`🎉 ALL STEP 6 REDIS DISTRIBUTED RATE LIMITER TESTS PASSED SUCCESSFULLY! 🎉\n`);
  } catch (err) {
    console.error(`❌ Step 6 Test failed:`, err);
    process.exitCode = 1;
  } finally {
    redis?.disconnect();
    await Promise.all([stop(server1), stop(server2), stop(customServer)]);
    await stop(redisServer);
  }
}

runDistributedTest();
