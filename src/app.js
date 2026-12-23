import { STATUS_CODES } from 'node:http';
import express from 'express';
import { parseTrustProxy } from './config.js';

/**
 * Factory function to create an Express application with optional rate limiting middleware.
 * @param {import('express').RequestHandler} [rateLimiterMiddleware] - Optional rate limiter middleware for protected routes.
 * @param {Object} [options]
 * @param {boolean|number|string} [options.trustProxy] - Express "trust proxy" value. Defaults to the TRUST_PROXY env var.
 * @returns {express.Application}
 */
export function createApp(rateLimiterMiddleware = null, options = {}) {
  const app = express();
  app.set('trust proxy', options.trustProxy ?? parseTrustProxy(process.env.TRUST_PROXY));

  app.use(express.json());

  // Health check / root
  app.get('/', (req, res) => {
    res.json({ status: 'ok', message: 'Rate Limiter API Service' });
  });

  // Unlimited endpoint: Always returns 200 OK
  app.get('/unlimited', (req, res) => {
    res.status(200).json({
      status: 'success',
      message: 'Unlimited endpoint accessed successfully',
      timestamp: new Date().toISOString()
    });
  });

  // Limited endpoint: Protected by rate limiter middleware if provided
  const limitedHandlers = [];
  if (rateLimiterMiddleware) {
    limitedHandlers.push(rateLimiterMiddleware);
  }

  limitedHandlers.push((req, res) => {
    res.status(200).json({
      status: 'success',
      message: 'Limited endpoint accessed successfully',
      timestamp: new Date().toISOString()
    });
  });

  app.get('/limited', ...limitedHandlers);

  // Express's default error page includes the stack trace unless NODE_ENV is "production"
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    const status = err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error('Unhandled request error:', err);

    const error = err.type === 'entity.parse.failed' ? 'Invalid JSON' : STATUS_CODES[status] || 'Error';
    res.status(status).json({ error });
  });

  return app;
}
