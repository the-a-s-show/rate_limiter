/**
 * Identifies the client a request is counted against.
 *
 * Uses req.ip, which only honours X-Forwarded-For for proxies trusted by Express's
 * "trust proxy" setting (see TRUST_PROXY). Never read the header directly: clients can forge it.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
export function getClientKey(req) {
  return req.ip || req.socket.remoteAddress || 'unknown';
}
