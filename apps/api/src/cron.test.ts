// The cron triggers (index.ts `scheduled`): one step that fails keeps none of the others from running.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Env } from './env';
import worker from './index';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from './lib/test-sqlite';

beforeAll(loadSqlite);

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

  const checked = (db: SqliteDb) => (db.prepare(`SELECT COUNT(*) AS n FROM ops_watch`).all()[0] as { n: number }).n;
});
