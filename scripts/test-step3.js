import { createApp } from '../src/app.js';
import { createFixedWindowLimiter } from '../src/limiters/fixedWindow.js';
import http from 'http';
import autocannon from 'autocannon';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runTests() {
  const windowSizeInSeconds = 2; // 2 seconds window
  const maxRequests = 5;         // 5 requests per window

  const limiter = createFixedWindowLimiter({ windowSizeInSeconds, maxRequests });
  const app = createApp(limiter);
  const server = http.createServer(app);

  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;

  console.log(`\n==================================================`);
  console.log(`🧪 Testing Step 3: Fixed Window Counter Algorithm on ${baseUrl}`);
  console.log(`   Config: Max ${maxRequests} requests per ${windowSizeInSeconds}s window`);
  console.log(`==================================================\n`);

  try {
    // ----------------------------------------------------
    // Scenario A: Burst & Block within same window
    // ----------------------------------------------------
    // Start in a new window if this one is about to end, so the burst can't be split across two
    const msLeftInWindow = windowSizeInSeconds * 1000 - (Date.now() % (windowSizeInSeconds * 1000));
    if (msLeftInWindow < 1000) await sleep(msLeftInWindow + 50);

    console.log(`Scenario A: Bursting ${maxRequests} requests inside current window...`);
    for (let i = 1; i <= maxRequests; i++) {
      const res = await fetch(`${baseUrl}/limited`);
      const remaining = res.headers.get('x-ratelimit-remaining');
      const reset = res.headers.get('x-ratelimit-reset');
      console.log(`   Req #${i}: Status ${res.status} | Remaining: ${remaining} | Reset Unix TS: ${reset}`);

      if (res.status !== 200) {
        throw new Error(`Expected request #${i} to return 200 OK, got ${res.status}`);
      }
    }

    console.log(`   Testing 6th request (exceeding window limit)...`);
    const res6 = await fetch(`${baseUrl}/limited`);
    const retryAfter = res6.headers.get('retry-after');
    const body6 = await res6.json();
    console.log(`   Req #6: Status ${res6.status} | Retry-After: ${retryAfter}s | Body:`, body6);

    if (res6.status !== 429) {
      throw new Error(`Expected 6th request to be blocked with 429, got ${res6.status}`);
    }
    console.log(`   ✅ Scenario A passed: Burst allowed up to limit, 6th request blocked.\n`);

    // ----------------------------------------------------
    // Scenario B: Window Expiration & Reset
    // ----------------------------------------------------
    console.log(`Scenario B: Waiting for window boundary reset...`);
    const now = Date.now();
    const windowMs = windowSizeInSeconds * 1000;
    const currentWindowIdx = Math.floor(now / windowMs);
    const nextWindowStartMs = (currentWindowIdx + 1) * windowMs;
    const timeToWaitMs = (nextWindowStartMs - now) + 150; // wait till new window

    console.log(`   Sleeping ${timeToWaitMs}ms to enter new window...`);
    await sleep(timeToWaitMs);

    const resReset = await fetch(`${baseUrl}/limited`);
    const remainingReset = resReset.headers.get('x-ratelimit-remaining');
    console.log(`   Req in New Window: Status ${resReset.status} | Remaining: ${remainingReset}`);

    if (resReset.status !== 200) {
      throw new Error(`Expected request in new window to return 200 OK, got ${resReset.status}`);
    }
    if (parseInt(remainingReset, 10) !== maxRequests - 1) {
      throw new Error(`Expected remaining to be ${maxRequests - 1}, got ${remainingReset}`);
    }
    console.log(`   ✅ Scenario B passed: Counter reset automatically at window boundary.\n`);

    // ----------------------------------------------------
    // Scenario C: Boundary Burst Flaw Demonstration
    // ----------------------------------------------------
    console.log(`Scenario C: Demonstrating Fixed Window Boundary Spike Flaw...`);
    limiter.windows.clear(); // Ensure clean window state for boundary test

    
    // Wait until 300ms before next window boundary
    let currentNow = Date.now();
    let currentIdx = Math.floor(currentNow / windowMs);
    let windowEndMs = (currentIdx + 1) * windowMs;
    let waitTillNearEnd = windowEndMs - currentNow - 300;
    if (waitTillNearEnd < 0) {
      // If we are already too close, wait for next window end
      await sleep(windowEndMs - currentNow + 50);
      currentNow = Date.now();
      currentIdx = Math.floor(currentNow / windowMs);
      windowEndMs = (currentIdx + 1) * windowMs;
      waitTillNearEnd = windowEndMs - currentNow - 300;
    }

    console.log(`   Waiting ${waitTillNearEnd}ms to position requests near end of Window #${currentIdx}...`);
    await sleep(waitTillNearEnd);

    const startTime = Date.now();
    let successCount = 0;

    // Send 5 requests right before window boundary
    for (let i = 0; i < maxRequests; i++) {
      const res = await fetch(`${baseUrl}/limited`);
      if (res.status === 200) successCount++;
    }

    // Wait 350ms to cross window boundary
    await sleep(350);

    // Send 5 requests right after window boundary
    for (let i = 0; i < maxRequests; i++) {
      const res = await fetch(`${baseUrl}/limited`);
      if (res.status === 200) successCount++;
    }

    const durationMs = Date.now() - startTime;
    console.log(`   Results: ${successCount} total successful requests in ${durationMs}ms frame!`);
    console.log(`   💡 Notice: Rate limit is 5 req per 2s, but 10 requests were permitted across the window boundary in ~${durationMs}ms!`);
    
    if (successCount !== 10) {
      throw new Error(`Expected boundary condition to allow 10 requests, allowed ${successCount}`);
    }
    console.log(`   ✅ Scenario C passed: Boundary spike vulnerability successfully demonstrated.\n`);

    // ----------------------------------------------------
    // Scenario D: Autocannon Load Test
    // ----------------------------------------------------
    console.log(`Scenario D: Running Autocannon load test (10 connections, 2s duration)...`);
    limiter.windows.clear();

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

    console.log(`🎉 ALL STEP 3 FIXED WINDOW TESTS PASSED SUCCESSFULLY! 🎉\n`);
  } catch (err) {
    console.error(`❌ Step 3 Test failed:`, err);
    process.exitCode = 1;
  } finally {
    server.close();
  }
}

runTests();
