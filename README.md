# Rate limiter

Rate limiting for Express, built from scratch in Node.js. It includes four in-memory algorithms and a Redis version that shares limits between servers.

## Quick start

Requires Node.js 22 or later.

```sh
npm ci
npm start
```

The server listens on http://localhost:3000 and allows each client IP 60 requests per 60 seconds to `/limited`.

```sh
curl -i http://localhost:3000/limited
```

| Endpoint | Rate limited |
|---|---|
| `GET /` | No (health check) |
| `GET /unlimited` | No |
| `GET /limited` | Yes |

## Configuration

Set these as environment variables or in a `.env` file (see [.env.example](.env.example)). The server refuses to start if a limit or `TRUST_PROXY` is invalid.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `RATE_LIMIT_MAX` | `60` | Requests allowed per window, per client |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | Window length in seconds |
| `TRUST_PROXY` | none | Proxies in front of the app (see below) |

### Set `TRUST_PROXY` if you deploy behind a proxy

Clients are identified by IP address (for IPv6, by `/64` network, because one person usually controls a whole one). Behind a load balancer, CDN or reverse proxy, every request appears to come from the proxy, so **all your users share one limit** until you set `TRUST_PROXY`.

| Your setup | Value |
|---|---|
| Clients connect directly | Leave empty |
| One proxy, such as nginx or a load balancer | `1` |
| Two proxies, such as a CDN and then a load balancer | `2` |
| Proxies with known addresses | Their IPs or subnets, such as `10.0.0.0/8,192.168.1.5` |

- **Don't set the number too high.** Clients could then fake their IP address with an `X-Forwarded-For` header and avoid the limit.
- **If you use a number, make sure clients can't reach the app except through the proxies.** Anyone who connects directly could fake their address in the same way.
- `true` is rejected because it trusts any address the client sends.

## Responses

Responses from `/limited` include these headers:

| Header | Meaning |
|---|---|
| `X-RateLimit-Limit` | Requests allowed per window (for the token bucket, its capacity) |
| `X-RateLimit-Remaining` | Requests left right now |
| `X-RateLimit-Reset` | When the current window ends, as a Unix timestamp in seconds. The sliding window log gives the time its oldest request expires; the token bucket doesn't send this header |
| `Retry-After` | Seconds to wait before retrying (only when blocked) |

Blocked requests get status 429 and `{"error":"Too Many Requests"}`. Clients should use `Retry-After`, not `X-RateLimit-Reset`, to decide when to retry: with the sliding window counters, room often appears before the window ends.

## Choosing a limiter

| Algorithm | Create with | Trade-off |
|---|---|---|
| Token bucket | `createTokenBucketLimiter` | Allows short bursts, then a steady rate |
| Fixed window | `createFixedWindowLimiter` | Simplest, but allows up to twice the limit around a window boundary |
| Sliding window log | `createSlidingWindowLogLimiter` | Exact, but stores a timestamp for every allowed request |
| Sliding window counter | `createSlidingWindowCounterLimiter` | Close to exact with little memory; used by `npm start` |
| Redis sliding window counter | `createRedisSlidingWindowCounter` | Shares limits between servers; needs Redis |

The in-memory limiters count separately in each process and start again from zero after a restart. If you run more than one process, use the Redis version for a shared limit.

To use one in your own code, pass it to `createApp`:

```js
import { createApp } from './src/app.js';
import { createTokenBucketLimiter } from './src/limiters/tokenBucket.js';

const limiter = createTokenBucketLimiter({ capacity: 10, refillRate: 1 }); // refillRate is tokens per second
createApp(limiter).listen(3000);
```

The other limiters take `maxRequests` and `windowSizeInSeconds`, both 60 by default. The Redis limiter also needs a `name`.

To limit memory use, each in-memory limiter tracks at most 100,000 clients; change this with `maxClients`. When it's full, the clients not seen for longest are forgotten and start again with a full limit. A client that keeps sending requests stays limited.

Each limiter is ordinary Express middleware, so it also works in an existing app: `app.get('/api', limiter, handler)`. In that case, configure Express's [`trust proxy`](https://expressjs.com/en/guide/behind-proxies/) setting yourself, because `TRUST_PROXY` is only read by `createApp`.

### Example servers

Each algorithm has a small server. Run one with, for example, `node src/server-step3.js`.

| File | Limiter | Limit |
|---|---|---|
| `src/server-step2.js` | Token bucket | 10 tokens, 1 more per second |
| `src/server-step3.js` | Fixed window | 10 requests per 10 seconds |
| `src/server-step4.js` | Sliding window log | 10 requests per 10 seconds |
| `src/server-step5.js` | Sliding window counter | 10 requests per 10 seconds |
| `src/server-step6.js` | Redis sliding window counter | 20 requests per 10 seconds by default |

The limits in steps 2 to 5 are fixed in the code. Those servers also don't read `.env`, so set `PORT` and `TRUST_PROXY` in your shell for those.

## Sharing limits with Redis

```sh
REDIS_URL=redis://localhost:6379 node src/server-step6.js
```

This server uses the same [settings](#configuration) as the default one, but allows 20 requests per 10 seconds unless you set `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_SECONDS`. Use the same values on every server. It also reads:

| Variable | Default | Purpose |
|---|---|---|
| `REDIS_URL` | none | Full address; use `rediss://` for TLS. Overrides the variables below |
| `REDIS_HOST` | `127.0.0.1` | |
| `REDIS_PORT` | `6379` | |
| `REDIS_PASSWORD` | none | |
| `REDIS_FAILURE_MODE` | `open` | What to do when Redis is down: `open` or `memory` (see below) |

If you copy `.env.example`, replace its placeholder `REDIS_URL` or delete that line.

**Limiter names.** Limiters with the same `name` share counts. Use the same name on every server, and a different one for each separate limit.

**When Redis is down.** `REDIS_FAILURE_MODE` decides what happens to requests until Redis is back:

- `open` (default): every request is allowed, so the API stays up but **isn't rate limited**.
- `memory`: each server applies its own in-memory limit with the same settings. A client could use up to the full limit on every server.

In your own code, use the `onRedisFailure` option. If Redis is connected but not answering, requests to `/limited` take up to about half a second longer in either mode.

**Clocks.** Windows are based on Redis's clock, so your servers' clocks don't have to agree. This needs Redis 5 or later. Only the `memory` mode's limits rely on each server's own clock.

**Redis Cluster.** Pass your own `Redis.Cluster` client as `redisClient`. Give it short timeouts and turn off its offline queue; otherwise requests can hang while the cluster is down.

## Tests

```sh
npm test
```

This takes about 30 seconds and needs `redis-server` 7 or later on your `PATH`. The tests start their own temporary Redis and never use the one in your `.env`. GitHub Actions runs them on every push to `main` and on every pull request.

To run one test file, use its script from [package.json](package.json), such as `npm run test:step3`.

## Licence

[MIT](LICENSE)
