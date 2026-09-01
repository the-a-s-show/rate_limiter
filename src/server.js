import { createApp } from './app.js';

const PORT = process.env.PORT || 3000;
const app = createApp();

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
  console.log(`- GET /unlimited (unprotected)`);
  console.log(`- GET /limited   (protected by active rate limiter)`);
});
