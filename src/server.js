import 'dotenv/config';
import { createApp } from './app.js';
import { readPositiveInt } from './config.js';
import { createSlidingWindowCounterLimiter } from './limiters/slidingWindowCounter.js';

const PORT = process.env.PORT || 3000;
const maxRequests = readPositiveInt('RATE_LIMIT_MAX', 60);
const windowSizeInSeconds = readPositiveInt('RATE_LIMIT_WINDOW_SECONDS', 60);

// In-memory limiter: each process keeps its own counts. See server-step6.js for shared limits via Redis.
const app = createApp(createSlidingWindowCounterLimiter({ windowSizeInSeconds, maxRequests }));

const server = app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${server.address().port}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by Sliding Window Counter: Max ${maxRequests} req / ${windowSizeInSeconds}s per client IP)`);
});
