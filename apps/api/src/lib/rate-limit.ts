import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { fail } from './http';

/**
 * Fixed-window counter stored in D1 (single atomic upsert per check).
 * Throws 429 when `limit` is exceeded within `windowMs`.
 */
export async function rateLimit(c: Context<AppEnv>, bucket: string, limit: number, windowMs: number, opts: { perIp?: boolean } = {}) {
  // Local test runs share one client IP; RATE_LIMIT_IP_SCALE relaxes only IP-keyed buckets there, and nothing in production.
  if (opts.perIp && c.env.ENVIRONMENT !== 'production') limit *= Math.max(1, Number(c.env.RATE_LIMIT_IP_SCALE ?? 1) || 1);
  const now = Date.now();
  const windowStart = now - (now % windowMs);
  const key = `${bucket}`;
  const row = await c.env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END,
       window_start = ?2
     RETURNING count`,
  )
    .bind(key, windowStart)
    .first<{ count: number }>();
  if ((row?.count ?? 0) > limit) {
    c.header('Retry-After', String(Math.ceil((windowStart + windowMs - now) / 1000)));
    fail(429, 'rate_limited', 'too many requests');
  }
}

/** The whole address a request came from, for what records it. A limit counts `clientNetwork`. */
export function clientIp(c: Context<AppEnv>): string {
  return c.req.header('cf-connecting-ip') ?? 'local';
}

/** The network an address belongs to: the address itself for IPv4, for IPv6 its /64 (one home's devices) or its /48 (the most one line usually has). */
export function networkOf(ip: string, prefix: 48 | 64 = 64): string {
  // An IPv4 address can come written as IPv6 (::ffff:203.0.113.7). By their first groups all of those would be one network.
  const lower = ip.toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (!lower.includes(':')) return lower;
  const [head = '', tail] = lower.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return `${groups
    .slice(0, prefix / 16)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/${prefix}`;
}

/** Whom a limit per IP counts: whoever has one IPv6 address has the 2^64 of its network and could use a new one for every request. */
export const clientNetwork = (c: Context<AppEnv>, prefix?: 48 | 64): string => networkOf(clientIp(c), prefix);
