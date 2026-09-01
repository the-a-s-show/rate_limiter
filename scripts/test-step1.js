import { createApp } from '../src/app.js';
import http from 'http';

const app = createApp();
const server = http.createServer(app);

server.listen(0, async () => {
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;

  console.log(`Testing Step 1 Base API on ${baseUrl}...`);

  try {
    // Test /unlimited
    const resUnlimited = await fetch(`${baseUrl}/unlimited`);
    const dataUnlimited = await resUnlimited.json();
    console.log(`GET /unlimited status: ${resUnlimited.status}`);
    console.log(`Response:`, dataUnlimited);

    if (resUnlimited.status !== 200) {
      throw new Error(`Expected 200 for /unlimited, got ${resUnlimited.status}`);
    }

    // Test /limited
    const resLimited = await fetch(`${baseUrl}/limited`);
    const dataLimited = await resLimited.json();
    console.log(`GET /limited status: ${resLimited.status}`);
    console.log(`Response:`, dataLimited);

    if (resLimited.status !== 200) {
      throw new Error(`Expected 200 for /limited, got ${resLimited.status}`);
    }

    console.log('✅ Step 1 Base API Setup tests passed successfully!');
  } catch (err) {
    console.error('❌ Step 1 Test failed:', err);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
