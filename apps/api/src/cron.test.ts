// The cron triggers (index.ts `scheduled`): one step that fails keeps none of the others from running.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Env } from './env';
import worker from './index';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from './lib/test-sqlite';

beforeAll(loadSqlite);
afterEach(() => {
  vi.restoreAllMocks();
});

const DAILY = '30 18 * * *';
const MINUTE = '* * * * *';

async function run(cron: string, db: SqliteDb, env: Partial<Record<keyof Env, unknown>> = {}) {
  const rooms: string[] = [];
  const TABLES = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (url: string) => {
        rooms.push(new URL(url).pathname);
        return Response.json({ ok: true });
      },
    }),
  };
  const log = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log'), vi.spyOn(console, 'warn')].map((s) => s.mockImplementation(() => undefined));
  let failed: unknown = null;
  try {
    await worker.scheduled({ cron, scheduledTime: Date.now(), noRetry: () => undefined } as unknown as ScheduledController, { DB: d1Of(db), TABLES, ENVIRONMENT: 'test', INTERNAL_SECRET: 'test-secret', ...env } as unknown as Env, { waitUntil: () => undefined } as unknown as ExecutionContext);
  } catch (e) {
    failed = e;
  }
  for (const s of log) s.mockRestore();
  return { rooms, failed };
}

describe('the daily cron', () => {
  const stalled = () => {
    const db = migratedDb();
    db.exec(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status, created_at, updated_at) VALUES ('t-1', 't', 6, 5, 10, 200, 1000, 'closing', 1, 1)`);
    return db;
  };

  it('wakes a room whose close stalled', async () => {
    expect(await run(DAILY, stalled())).toEqual({ rooms: ['/internal/t-1/reload'], failed: null });
  });

  it('does so when the clean-up failed, and the run shows as failed', async () => {
    const db = stalled();
    db.exec('DROP TABLE ops_alerts');
    const r = await run(DAILY, db);
    expect(r.rooms).toEqual(['/internal/t-1/reload']);
    expect(String(r.failed)).toContain('ops_alerts');
  });
});

describe('the minute cron', () => {
  it('checks the service when the push outbox could not be read', async () => {
    const db = migratedDb();
    db.exec('DROP TABLE notification_events');
    const r = await run(MINUTE, db, { VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k', VAPID_SUBJECT: 'mailto:ops@example.com' });
    expect(String(r.failed)).toContain('notification_events');
    // The check left its time.
    expect(checked(db)).toBeGreaterThan(0);
  });

  it('goes on without a realtime hub that never answers, and keeps its event for the next run', async () => {
    const db = migratedDb();
    const at = Date.now() - 60_000;
    db.prepare(
      `INSERT INTO realtime_outbox (id, type, recipients, event, status, attempts, next_attempt_at, expires_at, created_at) VALUES ('e-1', 'wallet.changed', '["me"]', '{"eventId":"e-1"}', 'pending', 0, ?1, ?2, ?1)`,
    ).run(at, at + 30 * 60_000);
    // A second passes in a millisecond for the limits, and the call ends with its limit, as a real one does.
    const limit = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => limit(ms / 1000));
    const REALTIME = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (_url: string, init: RequestInit) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error))),
      }),
    };
    const ended = await Promise.race([run(MINUTE, db, { REALTIME }).then((r) => r.failed), new Promise((r) => setTimeout(() => r('still waiting for the hub'), 2_000))]);
    expect(ended).toBeNull();
    expect(checked(db)).toBeGreaterThan(0);
    const [event] = db.prepare('SELECT status, attempts, lease_until AS held, next_attempt_at AS next, last_error AS error FROM realtime_outbox').all();
    expect(event).toMatchObject({ status: 'pending', attempts: 1, held: null, error: expect.stringContaining('timeout') as string });
    expect(event!.next).toBeGreaterThan(Date.now());
  });

  const checked = (db: SqliteDb) => (db.prepare(`SELECT COUNT(*) AS n FROM ops_watch`).all()[0] as { n: number }).n;
});
