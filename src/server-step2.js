import { createApp } from './app.js';
import { tokenBucketMiddleware } from './limiters/tokenBucket.js';

const PORT = process.env.PORT || 3000;

// Initialize app with Token Bucket Rate Limiter
const app = createApp(tokenBucketMiddleware);

app.listen(PORT, () => {
  console.log(`Server (Step 2 - Token Bucket) listening on http://localhost:${PORT}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by Token Bucket: Max 10 tokens, refill 1 token/sec)`);
});
