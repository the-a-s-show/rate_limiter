import { createApp } from './app.js';
import { createFixedWindowLimiter } from './limiters/fixedWindow.js';

const PORT = process.env.PORT || 3000;

// Initialize app with Fixed Window Rate Limiter (10 requests per 10-second window)
const fixedWindowLimiter = createFixedWindowLimiter({ windowSizeInSeconds: 10, maxRequests: 10 });
const app = createApp(fixedWindowLimiter);

app.listen(PORT, () => {
  console.log(`Server (Step 3 - Fixed Window) listening on http://localhost:${PORT}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by Fixed Window: Max 10 req / 10s window)`);
});
