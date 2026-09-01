import { createApp } from './app.js';
import { createSlidingWindowLogLimiter } from './limiters/slidingWindowLog.js';

const PORT = process.env.PORT || 3000;

// Initialize app with Sliding Window Log Rate Limiter (10 requests per 10-second sliding window)
const slidingWindowLogLimiter = createSlidingWindowLogLimiter({ windowSizeInSeconds: 10, maxRequests: 10 });
const app = createApp(slidingWindowLogLimiter);

app.listen(PORT, () => {
  console.log(`Server (Step 4 - Sliding Window Log) listening on http://localhost:${PORT}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by Sliding Window Log: Max 10 req / 10s continuous sliding window)`);
});
