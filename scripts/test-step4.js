import { createApp } from '../src/app.js';
import { createSlidingWindowLogLimiter } from '../src/limiters/slidingWindowLog.js';
import http from 'http';
import autocannon from 'autocannon';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runTests() {
  const windowSizeInSeconds = 2; // 2s sliding window
  const maxRequests = 5;         // 5 requests allowed

  const limiter = createSlidingWindowLogLimiter({ windowSizeInSeconds, maxRequests });
  const app = createApp(limiter);
  const server = http.createServer(app);

  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;

  console.log(`\n==================================================`);
  console.log(`🧪 Testing Step 4: Sliding Window Log Algorithm on ${baseUrl}`);
  console.log(`   Config: Max ${maxRequests} requests per ${windowSizeInSeconds}s sliding window`);
  console.log(`==================================================\n`);

  try {
    // ----------------------------------------------------
    // Scenario A: Burst Limit Verification
    // ----------------------------------------------------
    console.log(`Scenario A: Sending burst of ${maxRequests} requests...`);
    for (let i = 1; i <= maxRequests; i++) {
      const res = await fetch(`${baseUrl}/limited`);
      const remaining = res.headers.get('x-ratelimit-remaining');
      console.log(`   Req #${i}: Status ${res.status} | Remaining: ${remaining}`);

      if (res.status !== 200) {
        throw new Error(`Expected request #${i} to return 200 OK, got ${res.status}`);
      }
    }

    console.log(`   Testing ${maxRequests + 1}th request (exceeding sliding window)...`);
    const resBlocked = await fetch(`${baseUrl}/limited`);
    const retryAfter = resBlocked.headers.get('retry-after');
    const bodyBlocked = await resBlocked.json();
    console.log(`   Req #${maxRequests + 1}: Status ${resBlocked.status} | Retry-After: ${retryAfter}s | Body:`, bodyBlocked);

    if (resBlocked.status !== 429) {
      throw new Error(`Expected 6th request to be blocked with 429, got ${resBlocked.status}`);
    }
    console.log(`   ✅ Scenario A passed: Initial burst allowed, excess request blocked.\n`);

    // ----------------------------------------------------
    // Scenario B: Boundary Spike Resistance
    // ----------------------------------------------------
    console.log(`Scenario B: Testing Sliding Window Boundary Spike Resistance...`);
    limiter.logs.clear(); // Reset store for clear scenario boundary

    const t0 = Date.now();
    console.log(`   1. Sending 5 requests at t = 0ms...`);
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(`${baseUrl}/limited`);
      if (res.status !== 200) throw new Error(`Expected 200 for initial request #${i}`);
    }

    console.log(`   2. Sleeping 1000ms (halfway through the 2s rolling window)...`);
    await sleep(1000);

    console.log(`   3. Attempting another request at t = ~1000ms...`);
    const resMidway = await fetch(`${baseUrl}/limited`);
    console.log(`   Req at t = 1000ms: Status ${resMidway.status} | Retry-After: ${resMidway.headers.get('retry-after')}s`);

    if (resMidway.status !== 429) {
      throw new Error(`Fixed window flaw! Sliding window should have blocked this request with 429, but got ${resMidway.status}`);
    }
    console.log(`   ✅ Scenario B passed: Sliding Window Log successfully eliminated boundary burst spikes!\n`);

    // ----------------------------------------------------
    // Scenario C: Sliding Recovery (Oldest request sliding out)
    // ----------------------------------------------------
    console.log(`Scenario C: Testing Sliding Recovery as oldest requests slide out...`);
    
    // We sent requests at t0. We need to wait until t0 + 2050ms for the t0 timestamps to expire.
    const elapsed = Date.now() - t0;
    const waitMs = Math.max(0, 2050 - elapsed);
    console.log(`   Sleeping ${waitMs}ms to let oldest requests slide past the 2s window boundary...`);
    await sleep(waitMs);

    const resRecovered1 = await fetch(`${baseUrl}/limited`);
    console.log(`   Req 1 after sliding window recovery: Status ${resRecovered1.status} | Remaining: ${resRecovered1.headers.get('x-ratelimit-remaining')}`);

    if (resRecovered1.status !== 200) {
      throw new Error(`Expected request after sliding recovery to return 200 OK, got ${resRecovered1.status}`);
    }

    console.log(`   ✅ Scenario C passed: Capacity recovered smoothly as old timestamps expired.\n`);

    // ----------------------------------------------------
    // Scenario D: Autocannon Load Test
    // ----------------------------------------------------
    console.log(`Scenario D: Running Autocannon load test (10 connections, 2s duration)...`);
    limiter.logs.clear();

    const result = await autocannon({
      url: `${baseUrl}/limited`,
      connections: 10,
      duration: 2,
    });

    console.log(`   Autocannon Results:`);
    console.log(`   - Total Requests: ${result.requests.total}`);
    console.log(`   - 2xx Responses: ${result['2xx']}`);
    console.log(`   - 4xx Responses: ${result['4xx']}`);

    if (result['4xx'] <= 0) {
      throw new Error(`Expected 4xx rate limited responses under load test, got ${result['4xx']}`);
    }
    console.log(`   ✅ Load test verified! Excess traffic returned 429s.\n`);

    console.log(`🎉 ALL STEP 4 SLIDING WINDOW LOG TESTS PASSED SUCCESSFULLY! 🎉\n`);
  } catch (err) {
    console.error(`❌ Step 4 Test failed:`, err);
    process.exitCode = 1;
  } finally {
    server.close();
  }
}

runTests();
