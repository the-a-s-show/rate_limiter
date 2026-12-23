import { createApp } from '../src/app.js';
import { createTokenBucketLimiter } from '../src/limiters/tokenBucket.js';
import http from 'http';
import autocannon from 'autocannon';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function testCleanup() {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    // 100 tokens at 1/sec: an empty bucket takes 100s to refill, longer than the 60s cleanup interval
    const limiter = createTokenBucketLimiter({ capacity: 100, refillRate: 1 });
    const send = ip => {
      let allowed = false;
      const res = { setHeader() {}, status() { return this; }, json() {} };
      limiter({ ip }, res, () => { allowed = true; });
      return allowed;
    };

    for (let i = 0; i < 1000; i++) send(`idle-${i}`);
    for (let i = 0; i < 100; i++) send('busy');
    if (limiter.buckets.size !== 1001) throw new Error(`Expected 1001 buckets, got ${limiter.buckets.size}`);

    now += 61 * 1000;
    let allowed = 0;
    while (send('busy')) allowed++;

    if (limiter.buckets.size !== 1) throw new Error(`Expected only the busy bucket to remain, got ${limiter.buckets.size}`);
    if (allowed !== 61) throw new Error(`Expected the busy client to have 61 refilled tokens, got ${allowed}`);
  } finally {
    Date.now = realNow;
  }
}

async function runTests() {
  const limiter = createTokenBucketLimiter({ capacity: 10, refillRate: 1 });
  const app = createApp(limiter);
  const server = http.createServer(app);

  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;

  console.log(`\n==================================================`);
  console.log(`🧪 Testing Step 2: Token Bucket Algorithm on ${baseUrl}`);
  console.log(`==================================================\n`);

  try {
    // ----------------------------------------------------
    // Test 1: Unlimited endpoint should bypass rate limit
    // ----------------------------------------------------
    console.log(`1. Testing GET /unlimited (unprotected endpoint)...`);
    for (let i = 1; i <= 15; i++) {
      const res = await fetch(`${baseUrl}/unlimited`);
      if (res.status !== 200) {
        throw new Error(`Expected 200 for /unlimited request #${i}, got ${res.status}`);
      }
    }
    console.log(`   ✅ 15 requests to /unlimited all returned 200 OK.\n`);

    // ----------------------------------------------------
    // Test 2: Rapid Burst of 10 requests should succeed (200 OK)
    // ----------------------------------------------------
    console.log(`2. Testing rapid burst of 10 requests to GET /limited (Capacity = 10)...`);
    for (let i = 1; i <= 10; i++) {
      const res = await fetch(`${baseUrl}/limited`);
      const remainingHeader = res.headers.get('x-ratelimit-remaining');
      console.log(`   Req #${i}: Status ${res.status} | X-RateLimit-Remaining: ${remainingHeader}`);

      if (res.status !== 200) {
        throw new Error(`Expected request #${i} to succeed with 200, got ${res.status}`);
      }
    }
    console.log(`   ✅ 10 initial burst requests succeeded (200 OK).\n`);

    // ----------------------------------------------------
    // Test 3: 11th Request should be Rate-Limited (429 Too Many Requests)
    // ----------------------------------------------------
    console.log(`3. Testing 11th request (bucket empty)...`);
    const res11 = await fetch(`${baseUrl}/limited`);
    const body11 = await res11.json();
    const retryAfter = res11.headers.get('retry-after');

    console.log(`   Req #11: Status ${res11.status} | Retry-After: ${retryAfter}s | Body:`, body11);

    if (res11.status !== 429) {
      throw new Error(`Expected 11th request to return 429, got ${res11.status}`);
    }
    if (body11.error !== 'Too Many Requests') {
      throw new Error(`Unexpected error message: ${body11.error}`);
    }
    console.log(`   ✅ 11th request correctly rate-limited with 429 Too Many Requests.\n`);

    // ----------------------------------------------------
    // Test 4: Wait 1 second for token refill and retry
    // ----------------------------------------------------
    console.log(`4. Waiting 1.1s for 1 token refill (Refill Rate = 1 token/sec)...`);
    await sleep(1100);

    const resRefilled = await fetch(`${baseUrl}/limited`);
    console.log(`   Req after 1.1s refill: Status ${resRefilled.status} | X-RateLimit-Remaining: ${resRefilled.headers.get('x-ratelimit-remaining')}`);

    if (resRefilled.status !== 200) {
      throw new Error(`Expected request after refill to succeed with 200, got ${resRefilled.status}`);
    }

    const resImmediateAfterRefill = await fetch(`${baseUrl}/limited`);
    console.log(`   Immediate next req: Status ${resImmediateAfterRefill.status}`);
    if (resImmediateAfterRefill.status !== 429) {
      throw new Error(`Expected immediate second request after single refill to fail with 429, got ${resImmediateAfterRefill.status}`);
    }
    console.log(`   ✅ Refill logic verified! 1 token refilled after 1 second.\n`);

    // ----------------------------------------------------
    // Test 5: Autocannon Load Test Verification
    // ----------------------------------------------------
    console.log(`5. Running Autocannon load test (10 concurrent connections for 2 seconds)...`);
    
    // Reset bucket for clean load test
    limiter.buckets.clear();

    const result = await autocannon({
      url: `${baseUrl}/limited`,
      connections: 10,
      duration: 2,
    });

    console.log(`   Autocannon Results:`);
    console.log(`   - Total Requests: ${result.requests.total}`);
    console.log(`   - 2xx Responses (Success): ${result['2xx']}`);
    console.log(`   - 4xx Responses (Rate Limited): ${result['4xx']}`);

    // Bucket holds 10 initially, plus 1 token per second during 2s test => ~12 2xx expected
    if (result['2xx'] < 10 || result['2xx'] > 15) {
      throw new Error(`Expected approx 10-14 2xx requests under load test, got ${result['2xx']}`);
    }
    if (result['4xx'] <= 0) {
      throw new Error(`Expected 4xx rate limited responses under load test, got ${result['4xx']}`);
    }

    console.log(`   ✅ Load test verified! Express server rejected excess traffic with 429s.\n`);

    // ----------------------------------------------------
    // Test 6: Idle buckets are removed, without resetting anyone's limit
    // ----------------------------------------------------
    console.log(`6. Testing cleanup of idle buckets (simulated clock)...`);
    await testCleanup();
    console.log(`   ✅ Refilled buckets removed; a partly refilled bucket kept its count.\n`);

    console.log(`🎉 ALL STEP 2 TOKEN BUCKET TESTS PASSED SUCCESSFULLY! 🎉\n`);
  } catch (err) {
    console.error(`❌ Step 2 Test failed:`, err);
    process.exitCode = 1;
  } finally {
    server.close();
  }
}

runTests();
