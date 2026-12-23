import { isIPv6 } from 'node:net';

/**
 * Identifies the client a request is counted against.
 *
 * Uses req.ip, which only honours X-Forwarded-For for proxies trusted by Express's
 * "trust proxy" setting (see TRUST_PROXY). Never read the header directly: clients can forge it.
 *
 * IPv6 addresses are grouped by /64 network, the smallest block normally given to one customer.
 * Otherwise a client could avoid limits by switching between its own addresses.
 *
 * @param {import('express').Request} req
 * @returns {string} An IPv4 address, an IPv6 network such as "2001:db8:0:1::/64", or "unknown"
 */
export function getClientKey(req) {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!isIPv6(ip)) return ip;

  const groups = parseIPv6(ip);

  // Servers listening on both IPv4 and IPv6 see IPv4 clients as ::ffff:a.b.c.d.
  // These must stay separate: they are all in the same /64.
  if (groups.slice(0, 5).every(group => group === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.');
  }

  return `${groups.slice(0, 4).map(group => group.toString(16)).join(':')}::/64`;
}

/** Splits a valid IPv6 address into its eight 16-bit groups. */
function parseIPv6(ip) {
  const [address] = ip.split('%'); // drop the zone, as in fe80::1%eth0
  const [start, end] = address.split('::').map(parseGroups);
  if (end === undefined) return start;
  return [...start, ...Array(8 - start.length - end.length).fill(0), ...end];
}

function parseGroups(text) {
  if (text === '') return [];
  return text.split(':').flatMap(group => {
    if (!group.includes('.')) return parseInt(group, 16);
    const [a, b, c, d] = group.split('.').map(Number); // an IPv4 ending, as in ::ffff:1.2.3.4
    return [(a << 8) | b, (c << 8) | d];
  });
}
