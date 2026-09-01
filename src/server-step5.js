import { createApp } from './app.js';
import { createSlidingWindowCounterLimiter } from './limiters/slidingWindowCounter.js';

const PORT = process.env.PORT || 3000;

// Initialize app with Sliding Window Counter Rate Limiter (10 requests per 10-second sliding window)
const slidingWindowCounterLimiter = createSlidingWindowCounterLimiter({ windowSizeInSeconds: 10, maxRequests: 10 });
const app = createApp(slidingWindowCounterLimiter);

app.listen(PORT, () => {
  console.log(`Server (Step 5 - Sliding Window Counter) listening on http://localhost:${PORT}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by Sliding Window Counter: Max 10 req / 10s hybrid weighted window)`);
});
