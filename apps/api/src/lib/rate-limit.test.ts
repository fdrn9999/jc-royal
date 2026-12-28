import type { Context } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AppEnv } from '../env';
import worker from '../index';
import { networkOf, rateLimit } from './rate-limit';
import { d1Of, loadSqlite, migratedDb } from './test-sqlite';

beforeAll(loadSqlite);

describe('settings for tests and measurement', () => {
  /** How many of five requests a limit of two lets through. */
  const passed = async (ENVIRONMENT: string) => {
    const c = { env: { DB: d1Of(migratedDb()), ENVIRONMENT, RATE_LIMIT_IP_SCALE: '1000' }, header: () => undefined } as unknown as Context<AppEnv>;
    let n = 0;
    for (let i = 0; i < 5; i++)
      await rateLimit(c, 'login-ip:1.2.3.4', 2, 60 * 60_000, { perIp: true }).then(
        () => n++,
        () => undefined,
      );
    return n;
  };
  const health = async (ENVIRONMENT: string) => {
    const env = { DB: d1Of(migratedDb()), ENVIRONMENT, D1_STATS: '1' } as unknown as AppEnv['Bindings'];
    return worker.fetch(new Request('https://jc.test/api/health'), env, { waitUntil: () => undefined } as unknown as ExecutionContext);
  };

  it('relax nothing in production', async () => {
    expect(await passed('development')).toBe(5);
    expect(await passed('production')).toBe(2);
  });

  it('show no D1 counts in production', async () => {
    expect((await health('development')).headers.get('x-d1-queries')).toBe('0');
    const live = await health('production');
    expect(live.status).toBe(200);
    expect(live.headers.get('x-d1-queries')).toBeNull();
  });
});

describe('networkOf', () => {
  it('keeps an IPv4 address whole and an IPv6 address to its /64', () => {
    expect(networkOf('203.0.113.7')).toBe('203.0.113.7');
    expect(networkOf('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(networkOf('2001:0DB8:0001:0002:aaaa::1')).toBe('2001:db8:1:2::/64');
    // Two devices of one home share the /64; another home does not.
    expect(networkOf('2001:db8:1:2::abcd')).toBe(networkOf('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    expect(networkOf('2001:db8:1:3::1')).not.toBe(networkOf('2001:db8:1:2::1'));
    expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(networkOf('::1')).toBe('0:0:0:0::/64');
  });

  it('takes the /48 where it is asked for, and an IPv4 address written as IPv6 for that address', () => {
    expect(networkOf('2001:0DB8:0001:0002:aaaa::1', 48)).toBe('2001:db8:1::/48');
    expect(networkOf('2001:db8::1', 48)).toBe('2001:db8:0::/48');
    expect(networkOf('203.0.113.7', 48)).toBe('203.0.113.7');
    for (const prefix of [48, 64] as const) expect(networkOf('::FFFF:203.0.113.7', prefix)).toBe('203.0.113.7');
  });
});
