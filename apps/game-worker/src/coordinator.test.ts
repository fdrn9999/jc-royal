// A multi-table tournament's coordinator on its own (docs/TOURNAMENT_MTT.md): an in-memory Durable Object and the D1 of
// test-sqlite.ts, with tables that call it when a test says so. What an operator is told of it is read by the minute
// check itself (apps/api/src/lib/tournament-ops.ts).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSqlite } from '../../api/src/lib/test-sqlite';
import { watchTournaments } from '../../api/src/lib/tournament-ops';
import { FakeStorage, RoomHarness, roomClock } from './room-harness';

const TN = 'tncoordinate';
const MIN = 60_000;

beforeAll(loadSqlite);
beforeEach(() => roomClock());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A tournament of four, started a moment ago at two tables of two, as the api leaves it in D1. */
async function started() {
  const h = new RoomHarness();
  const now = Date.now();
  h.db.exec(`INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms,
      tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start, format, table_seats, started_at, paused_at, level_left_ms, players_left, tables_left, created_at, updated_at)
    VALUES ('${TN}', 'mtt', 'running', 4, 2, 100, '[{"sb":10,"bb":20}]', ${60 * MIN}, 20, 0, 0, 0, 0, 1, 0, 0, 0, 0, 'mtt', 6, ${now}, ${now}, ${60 * MIN}, 4, 2, ${now}, ${now})`);
  ['a', 'b', 'c', 'd'].forEach((u, i) => {
    const table = `mtt-${TN}-${i < 2 ? 1 : 2}`;
    h.db.exec(`INSERT OR IGNORE INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, room_type, status, tournament_id)
        VALUES ('${table}', 't', 6, 10, 20, 0, 0, 'tournament', 'open', '${TN}');
      INSERT INTO users (id, email, password_hash, nickname) VALUES ('${u}', '${u}@x.dev', 'x', '${u}');
      INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at, table_id, seat_index, stack, updated_at) VALUES ('${TN}', '${u}', 'playing', 1, '${table}', ${i % 2}, 100, ${now});`);
  });
  const { TournamentCoordinator } = await import('./coordinator');
  const storage = new FakeStorage();
  const stub = { fetch: async () => Response.json({ ok: true }) };
  const objects = { idFromName: (n: string) => n, get: () => stub } as unknown as DurableObjectNamespace;
  const ctx = { storage, waitUntil: (p: Promise<unknown>) => void p.catch(() => undefined) } as unknown as DurableObjectState;
  const wake = () => new TournamentCoordinator(ctx, { DB: h.d1, INTERNAL_SECRET: 'secret', ENVIRONMENT: 'test', REALTIME: objects, TABLES: objects });
  let c = wake();
  const post = (op: string, body: object = {}) =>
    c.fetch(new Request(`https://coordinator/${op}`, { method: 'POST', headers: { 'x-jc-internal': 'secret' }, body: JSON.stringify({ tournamentId: TN, ...body }) }));
  await post('init');
  return {
    h,
    storage,
    post,
    /** The coordinator starts again: nothing in memory, the storage as it is. */
    restart: () => void (c = wake()),
    /** The clock moves on by `ms`, and the coordinator's alarm runs. */
    later: async (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
      storage.alarm = null;
      await c.alarm();
    },
    /** An operator's pause or resume: asked for in D1, then the coordinator is told. */
    pause: async (on: boolean) => {
      h.db.exec(`UPDATE tournaments SET pause_requested = ${on ? 1 : 0} WHERE id = '${TN}'`);
      expect((await post('reload')).status).toBe(200);
    },
    /** Why the minute check says it needs an operator. */
    issues: async () => (await watchTournaments(h.d1, Date.now(), new Set())).map((o) => o.detail?.issue),
  };
}

describe('a table that finishes no hand', () => {
  it('is reported after a quarter of an hour of play, and none of a pause counts', async () => {
    const t = await started();
    await t.later(14 * MIN);
    expect(await t.issues()).toEqual([]);
    await t.pause(true);
    await t.later(40 * MIN);
    expect(await t.issues()).toEqual([]);
    await t.pause(false);
    expect(await t.issues()).toEqual([]);
    await t.later(14 * MIN);
    expect(await t.issues()).toEqual([]);
    await t.later(2 * MIN);
    expect(await t.issues()).toEqual(['table_stuck']);
  });

  it('is counted from the end of a maintenance', async () => {
    const t = await started();
    const now = Date.now();
    t.h.db.exec(`INSERT INTO maintenance_windows (id, starts_at, ends_at, created_by) VALUES ('m1', ${now + MIN}, ${now + 60 * MIN}, 'op')`);
    await t.later(30 * MIN);
    await t.later(31 * MIN);
    expect(await t.issues()).toEqual([]);
    await t.later(16 * MIN);
    expect(await t.issues()).toEqual(['table_stuck']);
  });
});

describe('what a finish leaves to write', () => {
  const BADGE = /INTO user_badges[^;]*tournament_win/;
  const PUSH = /INTO notification_events/;
  const [T1, T2] = [`mtt-${TN}-1`, `mtt-${TN}-2`];

  /** Played to the end: b goes out and a's table is broken up, d goes out at the other, where a then beats c. */
  async function playedOut(t: Awaited<ReturnType<typeof started>>) {
    // Members who want every push.
    t.h.db.exec(`INSERT INTO notification_settings (user_id, service, night) SELECT id, 1, 1 FROM users;
      INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, endpoint_hash, p256dh, auth)
        SELECT 'p-' || id, id, 's-' || id, 'https://push.test/' || id, id, 'k', 'k' FROM users`);
    const call = async (table: string, applied: number, seq?: number, ...stacks: [string, number][]) => {
      const report = seq ? { seq, stacks: stacks.map(([userId, stack]) => ({ userId, stack, startStack: 100 })), order: stacks.filter(([, n]) => n > 0).map(([u]) => u) } : null;
      const r = await t.post('call', { table, applied, report });
      expect(r.status).toBe(200);
      return (await r.json()) as { rev: number; status: string };
    };
    await call(T1, (await call(T1, 0, 1, ['a', 200], ['b', 0])).rev);
    const { rev } = await call(T2, 0, 1, ['c', 200], ['d', 0]);
    expect((await call(T2, rev, 2, ['a', 400], ['c', 0])).status).toBe('finished');
    // Both tables ask how it ended, as they do after a restart.
    return async () => void [await call(T1, 99), await call(T2, 99)];
  }
  const wins = (t: Awaited<ReturnType<typeof started>>) => t.h.db.prepare(`SELECT user_id AS u FROM user_badges WHERE badge = 'play:tournament_win'`).all().map((r) => r.u);
  const pushes = (t: Awaited<ReturnType<typeof started>>) => t.h.db.prepare(`SELECT user_id AS u FROM notification_events WHERE type = 'tournament_result' ORDER BY user_id`).all().map((r) => r.u);
  const reported = (t: Awaited<ReturnType<typeof started>>) => [
    t.h.db.prepare(`SELECT id, last_issue AS issue FROM tables WHERE last_issue IS NOT NULL`).all(),
    t.h.db.prepare(`SELECT COALESCE(SUM(n), 0) AS n FROM ops_metrics WHERE metric = 'room_error'`).all()[0]!.n,
  ];
  /** The alarm runs as long as one is set, 15 seconds after the last. */
  const alarms = async (t: Awaited<ReturnType<typeof started>>, max = 10) => {
    let n = 0;
    for (; n < max && t.storage.alarm !== null; n++) await t.later(15_000);
    return n;
  };

  it.each([
    ['achievement', BADGE],
    ['push', PUSH],
  ])('writes the %s D1 refused again, also after a restart, and then rests', async (_what, sql) => {
    const t = await started();
    t.h.d1Refuses = (s) => sql.test(s);
    await playedOut(t);
    await alarms(t, 2);
    expect(sql === BADGE ? wins(t) : pushes(t)).toEqual([]);

    t.restart();
    t.h.d1Refuses = null;
    expect(await alarms(t)).toBe(1);
    expect([wins(t), pushes(t), reported(t)]).toEqual([['a'], ['a', 'b', 'c', 'd'], [[], 0]]);
  });

  it('is given up on after a few tries, which the tables asking meanwhile do not use up, and says so once', async () => {
    const t = await started();
    t.h.d1Refuses = (s) => BADGE.test(s);
    const ask = await playedOut(t);
    for (let i = 0; i < 5; i++) await ask();
    expect(reported(t)).toEqual([[], 0]);

    expect(await alarms(t)).toBe(3);
    await ask();
    expect([wins(t), pushes(t)]).toEqual([[], ['a', 'b', 'c', 'd']]);
    expect(reported(t)).toEqual([[{ id: T2, issue: expect.stringContaining('tournament result not fully written: achievement') }], 1]);
  });

  it('is said with a later alarm when D1 refuses that as well', async () => {
    const t = await started();
    t.h.d1Refuses = (s) => BADGE.test(s) || /SET last_issue/.test(s);
    await playedOut(t);
    expect(await alarms(t, 5)).toBe(5);
    expect(reported(t)).toEqual([[], 0]);
    t.h.d1Refuses = (s) => BADGE.test(s);
    expect(await alarms(t)).toBe(1);
    expect(reported(t)).toEqual([[{ id: T2, issue: expect.stringContaining('achievement') }], 1]);
  });
});
