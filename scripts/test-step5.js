import { createApp } from '../src/app.js';
import { createSlidingWindowCounterLimiter } from '../src/limiters/slidingWindowCounter.js';
import http from 'http';
import autocannon from 'autocannon';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runTests() {
  const windowSizeInSeconds = 10; // 10s window
  const maxRequests = 10;         // 10 requests max limit

  const limiter = createSlidingWindowCounterLimiter({ windowSizeInSeconds, maxRequests });
  const app = createApp(limiter);
  const server = http.createServer(app);

  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;

  console.log(`\n==================================================`);
  console.log(`🧪 Testing Step 5: Sliding Window Counter (Hybrid Algorithm) on ${baseUrl}`);
  console.log(`   Config: Max ${maxRequests} requests per ${windowSizeInSeconds}s window`);
  console.log(`==================================================\n`);

  try {
    // ----------------------------------------------------
    // Scenario A: Weighted Calculation Verification
    // ----------------------------------------------------
    console.log(`Scenario A: Testing Weighted Average calculation between windows...`);

    // 1. Wait for start of a clean window
    const windowMs = windowSizeInSeconds * 1000;
    let now = Date.now();
    let currentWindowIdx = Math.floor(now / windowMs);
    let nextWindowStartMs = (currentWindowIdx + 1) * windowMs;
    let waitToStartWindow = (nextWindowStartMs - now) + 50;

    console.log(`   1. Waiting ${waitToStartWindow}ms for fresh window boundary...`);
    await sleep(waitToStartWindow);

    now = Date.now();
    currentWindowIdx = Math.floor(now / windowMs);
    console.log(`   2. Maxing out Window #${currentWindowIdx} with 10 requests...`);
    for (let i = 1; i <= maxRequests; i++) {
      const res = await fetch(`${baseUrl}/limited`);
      if (res.status !== 200) throw new Error(`Expected 200 for setup request #${i}`);
    }

    // 2. Wait until we are ~29% (2900ms) into the NEXT window so weighted previous count is ~7.1
    nextWindowStartMs = (currentWindowIdx + 1) * windowMs;
    const targetTimeInNextWindow = nextWindowStartMs + 2900; // 2900ms = 29% of 10s window
    const waitTo29Percent = targetTimeInNextWindow - Date.now();

    console.log(`   3. Sleeping ${waitTo29Percent}ms to enter next window at ~29% time elapsed...`);
    await sleep(waitTo29Percent);

    const actualTimeIntoWindow = Date.now() - nextWindowStartMs;
    const actualPercentage = actualTimeIntoWindow / windowMs;
    console.log(`   Entered next window: ~${(actualPercentage * 100).toFixed(1)}% time elapsed.`);
    console.log(`   Weighted previous window count: 10 * (1 - ${(actualPercentage).toFixed(2)}) = ${(10 * (1 - actualPercentage)).toFixed(2)}`);

    // At ~30% time elapsed into new window:
    // previousWindowWeight = ~0.70 => 10 * 0.70 = 7.0
    // Request #1: estimated = 0 + 7 = 7 < 10 (Admitted -> 200 OK)
    // Request #2: estimated = 1 + 7 = 8 < 10 (Admitted -> 200 OK)
    // Request #3: estimated = 2 + 7 = 9 < 10 (Admitted -> 200 OK)
    // Request #4: estimated = 3 + 7 = 10 >= 10 (Blocked -> 429 Too Many Requests)
    
    let acceptedInCurrentWindow = 0;
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(`${baseUrl}/limited`);
      console.log(`   Req #${i} in new window: Status ${res.status} | Remaining: ${res.headers.get('x-ratelimit-remaining')}`);
      if (res.status === 200) {
        acceptedInCurrentWindow++;
      } else if (res.status === 429) {
        break;
      }
    }

    console.log(`   Accepted requests in current window before 429: ${acceptedInCurrentWindow}`);
    if (acceptedInCurrentWindow !== 3) {
      throw new Error(`Expected exactly 3 requests admitted at 30% window progression, got ${acceptedInCurrentWindow}`);
    }

    console.log(`   ✅ Scenario A passed: Weighted calculation correctly restricted burst based on previous window activity!\n`);

    // ----------------------------------------------------
    // Scenario B: Autocannon Load Test
    // ----------------------------------------------------
    console.log(`Scenario B: Running Autocannon load test (10 connections, 2s duration)...`);
    limiter.counts.clear();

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

    console.log(`🎉 ALL STEP 5 SLIDING WINDOW COUNTER TESTS PASSED SUCCESSFULLY! 🎉\n`);
  } catch (err) {
    console.error(`❌ Step 5 Test failed:`, err);
    process.exitCode = 1;
  } finally {
    server.close();
  }
}

runTests();
