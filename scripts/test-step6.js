import { spawn } from 'child_process';
import Redis from 'ioredis';
import http from 'http';
import autocannon from 'autocannon';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForServer(url, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/unlimited`);
      if (res.status === 200) return true;
    } catch (e) {
      // Server not ready yet
    }
    await sleep(100);
  }
  throw new Error(`Server at ${url} did not start within ${timeoutMs}ms`);
}

async function runDistributedTest() {
  const PORT1 = 3001;
  const PORT2 = 3002;
  const url1 = `http://localhost:${PORT1}`;
  const url2 = `http://localhost:${PORT2}`;

  console.log(`\n==================================================`);
  console.log(`🧪 Testing Step 6: Distributed Rate Limiting via Redis`);
  console.log(`==================================================\n`);

  // Connect ioredis client to clean keys before testing
  let redis;
  if (process.env.REDIS_URL) {
    redis = new Redis(process.env.REDIS_URL);
  } else {
    redis = new Redis({
      host: process.env.REDIS_HOST || '127.0.0.1',
      port: parseInt(process.env.REDIS_PORT || '6379', 10),
      password: process.env.REDIS_PASSWORD || undefined
    });
  }

  // Clear previous test rate limit keys in Redis
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) {
    await redis.del(...keys);
  }

  console.log(`1. Spawning Server 1 on Port ${PORT1} and Server 2 on Port ${PORT2}...`);

  // Spawn Server 1 child process
  const child1 = spawn('node', ['src/server-step6.js'], {
    env: { ...process.env, PORT: PORT1.toString() },
    stdio: 'pipe'
  });

  // Spawn Server 2 child process
  const child2 = spawn('node', ['src/server-step6.js'], {
    env: { ...process.env, PORT: PORT2.toString() },
    stdio: 'pipe'
  });

  try {
    await waitForServer(url1);
    await waitForServer(url2);

    console.log(`   ✅ Both Server 1 (Port ${PORT1}) and Server 2 (Port ${PORT2}) are online.\n`);

    // ----------------------------------------------------
    // Scenario A: Shared Limit Verification (20 total across both servers)
    // ----------------------------------------------------
    console.log(`2. Sending 20 requests alternating between Server 1 (3001) and Server 2 (3002)...`);
    const totalMaxRequests = 20;

    for (let i = 1; i <= totalMaxRequests; i++) {
      const targetUrl = (i % 2 === 1) ? `${url1}/limited` : `${url2}/limited`;
      const serverLabel = (i % 2 === 1) ? `Server 1 (3001)` : `Server 2 (3002)`;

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
    console.log(`3. Testing 21st request on Server 1 (3001)...`);
    const res21_S1 = await fetch(`${url1}/limited`);
    console.log(`   Req #21 -> Server 1 (3001): Status ${res21_S1.status} | Body:`, await res21_S1.json());

    if (res21_S1.status !== 429) {
      throw new Error(`Expected 21st request on Server 1 to be blocked with 429, got ${res21_S1.status}`);
    }

    console.log(`4. Testing 22nd request on Server 2 (3002)...`);
    const res22_S2 = await fetch(`${url2}/limited`);
    console.log(`   Req #22 -> Server 2 (3002): Status ${res22_S2.status} | Body:`, await res22_S2.json());

    if (res22_S2.status !== 429) {
      throw new Error(`Expected 22nd request on Server 2 to be blocked with 429, got ${res22_S2.status}`);
    }

    console.log(`   ✅ Shared state verified! Server 2 rejected excess traffic based on count recorded by Server 1!\n`);

    // ----------------------------------------------------
    // Scenario C: Concurrent Autocannon Load Test across cluster
    // ----------------------------------------------------
    console.log(`5. Running Autocannon load test distributed against Server 1 and Server 2...`);

    // Flush Redis keys for clean load test
    const testKeys = await redis.keys('rl:*');
    if (testKeys.length > 0) await redis.del(...testKeys);

    const result1 = autocannon({ url: `${url1}/limited`, connections: 5, duration: 2 });
    const result2 = autocannon({ url: `${url2}/limited`, connections: 5, duration: 2 });

    const [res1, res2] = await Promise.all([result1, result2]);
    const total2xx = res1['2xx'] + res2['2xx'];
    const total4xx = res1['4xx'] + res2['4xx'];

    console.log(`   Distributed Autocannon Load Test Results:`);
    console.log(`   - Server 1 (3001): 2xx=${res1['2xx']}, 4xx=${res1['4xx']}`);
    console.log(`   - Server 2 (3002): 2xx=${res2['2xx']}, 4xx=${res2['4xx']}`);
    console.log(`   - Cluster Combined 2xx: ${total2xx}`);
    console.log(`   - Cluster Combined 4xx (Blocked): ${total4xx}`);

    if (total4xx <= 0) {
      throw new Error(`Expected cluster 4xx rate limit enforcement under load test.`);
    }

    console.log(`   ✅ Distributed cluster load test passed successfully!\n`);
    console.log(`🎉 ALL STEP 6 REDIS DISTRIBUTED RATE LIMITER TESTS PASSED SUCCESSFULLY! 🎉\n`);
  } catch (err) {
    console.error(`❌ Step 6 Test failed:`, err);
    process.exitCode = 1;
  } finally {
    // Kill child server processes
    child1.kill();
    child2.kill();
    await redis.quit();
  }
}

runDistributedTest();
