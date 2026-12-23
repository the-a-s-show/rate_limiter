// Tests how clients are identified: IPv4 by address, IPv6 by /64 network.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { getClientKey } from '../src/clientKey.js';
import { createFixedWindowLimiter } from '../src/limiters/fixedWindow.js';

const cases = {
  '1.2.3.4': '1.2.3.4',
  '::ffff:1.2.3.4': '1.2.3.4',
  '::FFFF:102:304': '1.2.3.4',
  '0:0:0:0:0:ffff:1.2.3.4': '1.2.3.4',
  '::ffff:255.255.255.255': '255.255.255.255',
  '2001:db8:0:1::1': '2001:db8:0:1::/64',
  '2001:0DB8:0000:0001:ffff:ffff:ffff:ffff': '2001:db8:0:1::/64',
  '2001:db8:0:2::1': '2001:db8:0:2::/64',
  '2001:db8::1': '2001:db8:0:0::/64',
  '2001:db8::': '2001:db8:0:0::/64',
  '1:2:3:4:5:6:7::': '1:2:3:4::/64',
  '::2:3:4:5:6:7:8': '0:2:3:4::/64',
  '1:2:3:4:5:6:1.2.3.4': '1:2:3:4::/64',
  'fe80::1%eth0': 'fe80:0:0:0::/64',
  '::1': '0:0:0:0::/64',
  'not-an-ip': 'not-an-ip'
};
for (const [ip, expected] of Object.entries(cases)) {
  assert.equal(getClientKey({ ip }), expected, ip);
}
assert.equal(getClientKey({ socket: { remoteAddress: '::ffff:1.2.3.4' } }), '1.2.3.4');
assert.equal(getClientKey({ socket: {} }), 'unknown');
console.log('✅ IPv4 clients are identified by address, IPv6 clients by /64 network');

const limiter = createFixedWindowLimiter({ windowSizeInSeconds: 3600, maxRequests: 2 });
const server = createApp(limiter, { trustProxy: 1 }).listen(0);
await once(server, 'listening');
try {
  const statuses = [];
  for (const ip of ['2001:db8:0:1::1', '2001:db8:0:1::2', '2001:db8:0:1:abcd::3', '2001:db8:0:2::1', '1.1.1.1', '1.1.1.2']) {
    const res = await fetch(`http://localhost:${server.address().port}/limited`, { headers: { 'X-Forwarded-For': ip } });
    await res.text();
    statuses.push(res.status);
  }
  assert.deepEqual(statuses, [200, 200, 429, 200, 200, 200]);
} finally {
  server.close();
  server.closeAllConnections();
}
console.log('✅ Switching addresses within an IPv6 network does not avoid the limit');
