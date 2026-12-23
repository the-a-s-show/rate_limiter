/**
 * Parses TRUST_PROXY into a value for Express's "trust proxy" setting.
 *
 * - unset, empty or "false": trust no proxy; X-Forwarded-For is ignored
 * - a whole number: how many proxies sit in front of this app
 * - anything else: comma-separated proxy IPs/subnets (validated by Express)
 *
 * "true" is rejected: it trusts the whole X-Forwarded-For chain, so clients could choose their own IP.
 */
export function parseTrustProxy(value) {
  const setting = (value ?? '').trim();
  if (setting === '' || setting === 'false') return false;
  if (setting === 'true') {
    throw new Error('TRUST_PROXY=true lets clients spoof their IP. Use the number of proxies, or their IPs/subnets.');
  }
  return /^\d+$/.test(setting) ? Number(setting) : setting;
}

/** Reads a positive whole number from the environment, throwing if it is set but invalid. */
export function readPositiveInt(name, defaultValue) {
  const raw = process.env[name]?.trim();
  if (!raw) return defaultValue;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive whole number, got "${raw}"`);
  }
  return value;
}
