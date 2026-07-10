/**
 * Token-bucket rate limiting for the HTTP (remote MCP) transport.
 *
 * - Anonymous clients: keyed by IP, ANON_LIMIT requests/minute.
 * - Clients presenting `Authorization: Bearer <api-key>`: keyed by the key,
 *   KEYED_LIMIT requests/minute.
 *
 * In-memory by design: one small Fly machine serves the free tier. If this
 * ever scales past one instance, swap the Map for Redis INCR/PEXPIRE.
 */

import type { Request, Response, NextFunction } from 'express';

const ANON_LIMIT = Number(process.env.MCP_RATE_LIMIT_ANON ?? 30); // req/min
const KEYED_LIMIT = Number(process.env.MCP_RATE_LIMIT_KEYED ?? 300); // req/min
const WINDOW_MS = 60_000;

interface Bucket {
  tokens: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

// Periodically drop expired buckets so the map can't grow unbounded.
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, WINDOW_MS).unref();

export function rateLimit(req: Request, res: Response, next: NextFunction): void {
  const auth = req.header('authorization');
  const apiKey = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null;

  const key = apiKey ? `key:${apiKey}` : `ip:${req.ip ?? 'unknown'}`;
  const limit = apiKey ? KEYED_LIMIT : ANON_LIMIT;

  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { tokens: limit, resetAt: now + WINDOW_MS };
    buckets.set(key, bucket);
  }

  if (bucket.tokens <= 0) {
    const retryAfterSec = Math.ceil((bucket.resetAt - now) / 1000);
    res
      .status(429)
      .set('Retry-After', String(retryAfterSec))
      .json({
        jsonrpc: '2.0',
        error: { code: -32000, message: `Rate limit exceeded. Retry in ${retryAfterSec}s.` },
        id: null,
      });
    return;
  }

  bucket.tokens -= 1;
  res.set('X-RateLimit-Limit', String(limit));
  res.set('X-RateLimit-Remaining', String(bucket.tokens));
  next();
}
