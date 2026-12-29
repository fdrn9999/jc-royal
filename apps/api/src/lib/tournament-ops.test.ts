// Tournaments that need an operator (docs/TOURNAMENT.md "복구 필요 표시"). The rule is one in all of its forms: a row's codes
// (tournamentRecovery), the console list's filter (SQL) and the persistent alerts of the minute check. A resume is stuck
// only while its room has not read it. And the automatic start that did not happen, which the minute cron makes. D1 is
// SQLite with every migration, the console's routes and the cron are the real ones, and the rooms are stand-ins that
// answer or do not.
import { createDb } from '@jc/db';
import { TOURNAMENT_RECOVERY_CODES, type AdminTournamentRow, type OpsAlertDto, type OpsAlertsResponse, type OpsEventsResponse, type OpsIncidentResponse } from '@jc/types';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEnv, AuthUser, Env } from '../env';
import worker from '../index';
import { adminOpsRoutes } from '../routes/admin-ops';
import { adminTournamentRoutes } from '../routes/admin-tournaments';
import { HttpError } from './http';
import { watchOps } from './ops-watch';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from './test-sqlite';
import { TOURNAMENT_SCAN_MAX } from './tournament-ops';

const NOW = Date.parse('2026-11-02T03:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const TN = 'tnrecover001';

beforeAll(loadSqlite);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Columns = Record<string, string | number | null>;

/** A Sit & Go for two as D1 has it: running since half an hour ago, seen a minute ago, unless `columns` say otherwise. */
function tournament(db: SqliteDb, id: string, columns: Columns = {}) {
  const row: Columns = {
    id,
    name: `name of ${id}`,
    status: 'running',
    capacity: 2,
    min_players: 2,
    start_stack: 200,
    levels: '[{"sb":10,"bb":20},{"sb":20,"bb":40}]',
    level_ms: MIN,
    turn_seconds: 20,
    tb_enabled: 1,
    tb_initial_ms: 30_000,
    tb_max_ms: 60_000,
    tb_unit_ms: 10_000,
    tb_refill_hands: 10,
    tb_refill_ms: 5_000,
    min_hands: 0,
    require_verified: 0,
    auto_start: 1,
    room_seen_at: NOW - MIN,
    started_at: NOW - 30 * MIN,
    created_at: NOW - 60 * MIN,
    updated_at: NOW - 30 * MIN,
    ...columns,
  };
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO tournaments (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row));
}

/** The table a Sit & Go was started at. */
const tableOf = (db: SqliteDb, tn: string, status = 'open') =>
  db
    .prepare(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, room_type, status) VALUES (?1, ?1, 6, 10, 20, 0, 0, 'tournament', ?2)`)
    .run(`sng-${tn}`, status);

/** The tables of a multi-table tournament, one for each status: the tournament's row names none of them. */
const tablesOf = (db: SqliteDb, tn: string, ...statuses: string[]) =>
  statuses.forEach((status, i) =>
    db
      .prepare(
        `INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, room_type, status, tournament_id) VALUES (?1, ?1, 6, 10, 20, 0, 0, 'tournament', ?2, ?3)`,
      )
      .run(`mtt-${tn}-${i + 1}`, status, tn),
  );

function entries(db: SqliteDb, tn: string, n: number, status = 'registered') {
  for (let i = 1; i <= n; i++) db.prepare(`INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at) VALUES (?1, ?2, ?3, ?4)`).run(tn, `p${i}`, status, i);
}

/** Two players of a multi-table tournament at its table `k`, whose last hand ended at `at`: one won it, the other sat it out. */
function atTable(db: SqliteDb, tn: string, k: number, at: number) {
  const add = db.prepare(
    `INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at, table_id, seat_index, stack, updated_at) VALUES (?1, ?2, 'playing', 1, ?3, ?4, 100, ?5)`,
  );
  add.run(tn, `p${k}-1`, `mtt-${tn}-${k}`, 0, at);
  add.run(tn, `p${k}-2`, `mtt-${tn}-${k}`, 1, at - 20 * MIN);
}

/** A Sit & Go that starts when full, with both seats taken by members of its own: a minute ago, unless `taken` says when. */
function full(db: SqliteDb, id: string, columns: Columns = {}, taken = [NOW - MIN, NOW - MIN]) {
  tournament(db, id, { status: 'registering', started_at: null, room_seen_at: null, updated_at: Math.max(...taken), ...columns });
  taken.forEach((at, i) => {
    const member = `${id}-${i + 1}`;
    db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, 'x')`).run(member);
    db.prepare(`INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at) VALUES (?1, ?2, 'registered', ?3)`).run(id, member, at);
  });
}

/** What D1 holds of a tournament's start: its status, its table, who plays where with how many chips, and who was told. */
function startOf(db: SqliteDb, id = TN) {
  const all = (sql: string) => db.prepare(sql).all(id);
  return {
    ...(all('SELECT status, version FROM tournaments WHERE id = ?1')[0] as { status: string; version: number }),
    tables: all(`SELECT id, status FROM tables WHERE id LIKE '%' || ?1 || '%'`),
    players: all('SELECT user_id AS id, status, seat_index AS seat, stack FROM tournament_entries WHERE tournament_id = ?1 ORDER BY user_id'),
    told: all(`SELECT user_id AS id FROM messages WHERE id LIKE 'tn:' || ?1 || ':started:%' ORDER BY user_id`).map((m) => m.id),
  };
}

function setup() {
  const db = migratedDb();
  /** Rooms that do not answer, what happens in D1 while one is asked, and what a room says. */
  const down = new Set<string>();
  const rooms: { asked?: () => void; says?: (id: string) => object } = {};
  const hub = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (_url: string, init: { body: string }) => Response.json({ ok: true, results: ((JSON.parse(init.body) as { items?: unknown[] }).items ?? []).map(() => 0) }),
    }),
  };
  const env = {
    DB: d1Of(db),
    TABLES: {
      idFromName: (id: string) => id,
      get: (id: string) => ({
        fetch: async () => {
          rooms.asked?.();
          return down.has(id) ? new Response('no answer', { status: 500 }) : Response.json({ ok: true, handInProgress: false, seats: [], issues: [], ...rooms.says?.(id) });
        },
      }),
    },
    REALTIME: hub,
    ADMIN_MONITOR: hub,
    ENVIRONMENT: 'test',
    INTERNAL_SECRET: 'test-secret',
  } as unknown as Env;
  const console_ = new Hono<AppEnv>()
    .use('*', async (c, next) => {
      c.set('db', createDb(c.env.DB));
      c.set('user', { id: 'op', nickname: 'op', role: 'super_admin' } as AuthUser);
      await next();
    })
    .route('/', adminTournamentRoutes)
    .route('/', adminOpsRoutes)
    .onError((e, c) => (e instanceof HttpError ? c.json({ error: { code: e.code } }, e.status) : c.json({ error: { code: String(e) } }, 500)));
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = async <T>(path: string, body?: object) => {
    const init = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {};
    const res = await console_.request(path, init, env, ctx);
    return { status: res.status, body: (await res.json()) as T };
  };
  /** Every tournament the console lists (`recovery`: those its "needs recovery" filter finds). */
  const list = async (recovery = false) => {
    const all: AdminTournamentRow[] = [];
    for (let more = true; more; ) {
      const { body } = await call<{ tournaments: AdminTournamentRow[]; hasMore: boolean }>(`/tournaments?limit=100&offset=${all.length}${recovery ? '&recovery=1' : ''}`);
      all.push(...body.tournaments);
      more = body.hasMore;
    }
    return all;
  };
  /** What the console says of one tournament: its codes, and whether the filter finds it. */
  const needs = async (id = TN) => ({
    codes: (await call<{ tournament: AdminTournamentRow }>(`/tournaments/${id}`)).body.tournament.recovery,
    listed: (await list(true)).some((t) => t.id === id),
  });
  /** One run of the minute check, at `at`: no table is in play here, so it asks no room. */
  const check = (at: number) => {
    vi.setSystemTime(at);
    return watchOps(env, at);
  };
  /** One run of the minute cron, all of it, at `at`, with what it leaves to be done in the background. */
  const minute = async (at: number) => {
    vi.setSystemTime(at);
    const later: Promise<unknown>[] = [];
    await worker.scheduled({ cron: '* * * * *', scheduledTime: at, noRetry: () => {} }, env, { ...ctx, waitUntil: (p: Promise<unknown>) => void later.push(p) });
    await Promise.all(later);
  };
  /** The alerts and the log as the console reads them. */
  const alerts = async (state: 'open' | 'resolved' = 'open') => (await call<OpsAlertsResponse>(`/monitor/alerts?state=${state}`)).body.items;
  const events = async () => (await call<OpsEventsResponse>('/monitor/events?limit=100')).body.items;
  return { db, env, down, rooms, call, list, needs, check, minute, alerts, events };
}

/** Tournaments in every state the rule tells apart, on both sides of its times. Returns how many. */
function everyState(db: SqliteDb) {
  let n = 0;
  const id = () => `grid${String(++n).padStart(8, '0')}`;
  const ago = (...minutes: (number | null)[]) => minutes.map((m) => (m === null ? null : NOW - m * MIN));
  for (const pause_requested of [0, 1])
    for (const pause_changed_at of ago(null, 1, 5, 20))
      for (const paused_at of ago(null, 1, 4, 5, 6, 16, 25))
        for (const room_seen_at of ago(null, 1, 20))
          for (const started_at of ago(1, 30)) tournament(db, id(), { pause_requested, pause_changed_at, paused_at, room_seen_at, started_at });
  // Multi-table: one table plays, the other's last hand ended so long ago.
  for (const status of ['running', 'aborted'])
    for (const pause_requested of [0, 1])
      for (const paused_at of ago(null, 1))
        for (const [table_seats, turn_seconds] of [[6, 20], [9, 20], [9, 60]] as const)
          for (const last of ago(1, 14, 16, 35, 37)) {
            const tn = id();
            tournament(db, tn, { format: 'mtt', table_seats, turn_seconds, status, pause_requested, paused_at, ...(status === 'aborted' ? { aborted_at: NOW - MIN } : {}) });
            atTable(db, tn, 1, NOW - MIN);
            atTable(db, tn, 2, last!);
          }
  for (const status of ['finished', 'aborted'])
    for (const ended of ago(5, 11))
      for (const table of [null, 'open', 'closing', 'closed']) {
        const tn = id();
        tournament(db, tn, { status, [`${status}_at`]: ended, table_id: `sng-${tn}` });
        if (table) tableOf(db, tn, table);
      }
  for (const status of ['finished', 'aborted'])
    for (const ended of ago(5, 11))
      for (const tables of [[], ['closed', 'open'], ['closing', 'closed'], ['closed', 'closed']]) {
        const tn = id();
        tournament(db, tn, { format: 'mtt', table_seats: 6, status, [`${status}_at`]: ended });
        tablesOf(db, tn, ...tables);
      }
  for (const status of ['registering', 'closed', 'cancelled'])
    for (const auto_start of [0, 1])
      for (const taken of [1, 2])
        for (const updated_at of ago(1, 3)) {
          const tn = id();
          tournament(db, tn, { status, auto_start, updated_at, started_at: null, room_seen_at: null });
          entries(db, tn, taken);
        }
  return n;
}

describe('the "needs recovery" rule', () => {
  it('is one rule in both of its forms: the filter finds exactly the tournaments that carry a code', async () => {
    const { db, list } = setup();
    const n = everyState(db);
    const all = await list();
    expect(all).toHaveLength(n);
    const ids = (rows: AdminTournamentRow[]) => rows.map((t) => t.id).sort();
    expect(ids(await list(true))).toEqual(ids(all.filter((t) => t.recovery.length > 0)));
    // Every code is among them, and so are tournaments with none.
    expect([...new Set(all.flatMap((t) => t.recovery))].sort()).toEqual([...TOURNAMENT_RECOVERY_CODES].sort());
    expect(all.some((t) => t.status === 'running' && t.recovery.length === 0)).toBe(true);
  });

  it('takes a resume for stuck only while the clock its pause stopped has not run again', async () => {
    const { db, needs } = setup();
    const asked = { pause_changed_at: NOW - 5 * MIN };
    tournament(db, 'tnstillstops', { ...asked, paused_at: NOW - 6 * MIN });
    // Resumed and played on; then everyone still in went away, and the clock stopped again.
    tournament(db, 'tnranandstop', { ...asked, paused_at: NOW - 3 * MIN });
    expect(await needs('tnstillstops')).toEqual({ codes: ['resume_stuck'], listed: true });
    expect(await needs('tnranandstop')).toEqual({ codes: [], listed: false });
  });
});

describe('a resume', () => {
  /** Paused by an operator, its clock stopped a minute after. */
  const paused = (db: SqliteDb) =>
    tournament(db, TN, { table_id: `sng-${TN}`, pause_requested: 1, pause_changed_at: NOW - 6 * MIN, paused_at: NOW - 5 * MIN, room_seen_at: NOW - 5 * MIN });
  const resume = { baseVersion: 1 };

  it('its room has read is not stuck, however long nobody can be dealt to', async () => {
    const { db, call, needs } = setup();
    paused(db);
    expect((await call(`/tournaments/${TN}/resume`, resume)).body).toMatchObject({ roomConfirmed: true });
    // Everyone still in is away: the clock stands where the pause stopped it, and there is nothing to recover.
    vi.setSystemTime(NOW + 3 * MIN);
    expect(await needs()).toEqual({ codes: [], listed: false });
  });

  it('its room has not read is stuck, until the room answers', async () => {
    const { db, down, call, needs } = setup();
    paused(db);
    down.add(`sng-${TN}`);
    expect((await call(`/tournaments/${TN}/resume`, resume)).body).toMatchObject({ roomConfirmed: false });
    vi.setSystemTime(NOW + 3 * MIN);
    expect(await needs()).toEqual({ codes: ['resume_stuck'], listed: true });
    expect((await call(`/tournaments/${TN}/recover`, {})).status).toBe(503);
    expect(await needs()).toEqual({ codes: ['resume_stuck'], listed: true });
    down.clear();
    expect((await call<{ tournament: AdminTournamentRow }>(`/tournaments/${TN}/recover`, {})).body.tournament.recovery).toEqual([]);
    expect(await needs()).toEqual({ codes: [], listed: false });
  });

  it('leaves a pause asked for meanwhile as it is', async () => {
    const { db, rooms, call, needs } = setup();
    paused(db);
    // Another operator pauses again while the room is being asked, and the clock never stops.
    rooms.asked = () => db.exec(`UPDATE tournaments SET pause_requested = 1, pause_changed_at = ${NOW + 1}, paused_at = NULL, version = 3 WHERE id = '${TN}'`);
    expect((await call(`/tournaments/${TN}/resume`, resume)).status).toBe(200);
    vi.setSystemTime(NOW + 11 * MIN);
    expect(await needs()).toEqual({ codes: ['pause_stuck'], listed: true });
    rooms.asked = undefined;
    expect((await call(`/tournaments/${TN}/recover`, {})).status).toBe(200);
    expect(await needs()).toEqual({ codes: ['pause_stuck'], listed: true });
  });
});

describe('the page of a multi-table tournament', () => {
  interface Page {
    tournament: AdminTournamentRow;
    entries: { userId: string; seat: number; tableId: string | null; connected: boolean | null }[];
    coordinator: { answered: boolean };
    tables: { id: string; status: string; lastAt: number | null; room: object | null }[];
  }
  const seat = (userId: string, state: string, connected: boolean) => ({ userId, state, connected, stack: 100, sitOutSince: state === 'sittingOut' ? NOW - MIN : null });

  it('shows each of its tables as D1 and its room have it, and who sits where, while its coordinator does not answer', async () => {
    const { db, down, rooms, call } = setup();
    tournament(db, TN, { format: 'mtt', table_seats: 6 });
    tablesOf(db, TN, 'open', 'open', 'closed');
    atTable(db, TN, 1, NOW - MIN);
    atTable(db, TN, 2, NOW - 16 * MIN);
    down.add(`mtt-${TN}-2`);
    rooms.says = () => ({
      handNumber: 7,
      status: 'waiting',
      connections: 3,
      issues: ['next_hand_overdue'],
      seats: [seat('p1-1', 'waiting', true), seat('p1-2', 'sittingOut', false), { state: 'empty', connected: false, sitOutSince: null }],
    });
    const { body } = await call<Page>(`/tournaments/${TN}`);
    expect(body.coordinator).toEqual({ answered: false });
    expect(body.tables).toEqual([
      {
        id: `mtt-${TN}-1`,
        status: 'open',
        lastAt: NOW - MIN,
        room: { answered: true, handInProgress: false, handNumber: 7, connections: 3, seated: 2, away: 1, issues: ['next_hand_overdue'] },
      },
      {
        id: `mtt-${TN}-2`,
        status: 'open',
        lastAt: NOW - 16 * MIN,
        room: { answered: false, handInProgress: null, handNumber: null, connections: null, seated: null, away: null, issues: [] },
      },
      { id: `mtt-${TN}-3`, status: 'closed', lastAt: null, room: null },
    ]);
    expect(Object.fromEntries(body.entries.map((e) => [e.userId, [e.tableId, e.connected]]))).toEqual({
      'p1-1': [`mtt-${TN}-1`, true],
      'p1-2': [`mtt-${TN}-1`, false],
      'p2-1': [`mtt-${TN}-2`, null],
      'p2-2': [`mtt-${TN}-2`, null],
    });
  });

  it('reads D1 as often for ten tables as for two', async () => {
    const reads = async (n: number) => {
      const { db, env, call } = setup();
      tournament(db, TN, { format: 'mtt', table_seats: 6 });
      tablesOf(db, TN, ...Array.from({ length: n }, () => 'open'));
      for (let k = 1; k <= n; k++) atTable(db, TN, k, NOW);
      const prepare = vi.spyOn(env.DB, 'prepare');
      expect((await call<Page>(`/tournaments/${TN}`)).body.tables).toHaveLength(n);
      return prepare.mock.calls.length;
    };
    expect(await reads(10)).toBe(await reads(2));
  });
});

describe('the alert of a tournament that needs an operator', () => {
  it('opens once, with the tournament and the code, and is over when the state is', async () => {
    const { db, check, alerts, events } = setup();
    tournament(db, TN, { pause_requested: 1, pause_changed_at: NOW - 11 * MIN });
    await check(NOW);
    expect(await alerts()).toMatchObject([
      { code: 'tournament_issue', severity: 'error', tableId: null, table: null, detail: { issue: 'pause_stuck', tournament: TN }, openedAt: NOW, seen: 1 },
    ]);
    await check(NOW + MIN);
    expect(await alerts()).toMatchObject([{ detail: { issue: 'pause_stuck', tournament: TN }, openedAt: NOW, seen: 2 }]);

    // The hand is over, and the clock stops.
    db.exec(`UPDATE tournaments SET paused_at = ${NOW + MIN} WHERE id = '${TN}'`);
    await check(NOW + 2 * MIN);
    expect(await alerts()).toEqual([]);
    expect(await alerts('resolved')).toMatchObject([{ detail: { issue: 'pause_stuck', tournament: TN }, resolvedAt: NOW + 2 * MIN }]);
    expect((await events()).map((e) => [e.at - NOW, e.kind, e.code, e.tableId, e.summary])).toEqual([
      [2 * MIN, 'alert_resolved', 'tournament_issue', null, `tournament ${TN} needs recovery: pause_stuck: no longer seen`],
      [0, 'alert_opened', 'tournament_issue', null, `tournament ${TN} needs recovery: pause_stuck`],
    ]);

    // It is there again: an alert of its own.
    db.exec(`UPDATE tournaments SET paused_at = NULL WHERE id = '${TN}'`);
    await check(NOW + 3 * MIN);
    expect(await alerts()).toMatchObject([{ detail: { issue: 'pause_stuck', tournament: TN }, openedAt: NOW + 3 * MIN, seen: 1 }]);
    expect(await alerts('resolved')).toHaveLength(1);
  });

  it('is one for each tournament and each of its codes', async () => {
    const { db, check, alerts } = setup();
    const about = async () => (await alerts()).map((a) => `${a.detail.tournament} ${a.detail.issue}`).sort();
    tournament(db, TN, { room_seen_at: null, paused_at: NOW - 30 * MIN, pause_changed_at: NOW - 5 * MIN });
    tournament(db, 'tnrecover002', { room_seen_at: null });
    await check(NOW);
    expect(await about()).toEqual([`${TN} resume_stuck`, `${TN} room_silent`, 'tnrecover002 room_silent']);
    db.exec(`UPDATE tournaments SET pause_changed_at = NULL WHERE id = '${TN}'`);
    await check(NOW + MIN);
    expect(await about()).toEqual([`${TN} room_silent`, 'tnrecover002 room_silent']);
  });

  it('is there for exactly the tournaments and the codes the console lists', async () => {
    const { db, list, check } = setup();
    everyState(db);
    await check(NOW);
    await check(NOW);
    const open = db.prepare(`SELECT detail FROM ops_alerts WHERE resolved_at IS NULL AND confirmed_at IS NOT NULL`).all() as { detail: string }[];
    const listed = (await list(true)).flatMap((t) => t.recovery.map((code) => `${t.id} ${code}`));
    expect(listed.length).toBeGreaterThan(100);
    expect(
      open
        .map((a) => JSON.parse(a.detail) as { issue: string; tournament: string })
        .map((d) => `${d.tournament} ${d.issue}`)
        .sort(),
    ).toEqual(listed.sort());
  });

  it('names a multi-table tournament one of whose tables finishes no hand, while its others play on', async () => {
    const { db, check, alerts, needs } = setup();
    tournament(db, TN, { format: 'mtt', table_seats: 6 });
    atTable(db, TN, 1, NOW);
    atTable(db, TN, 2, NOW - 14 * MIN);
    await check(NOW);
    expect(await alerts()).toEqual([]);
    expect(await needs()).toEqual({ codes: [], listed: false });
    // Its coordinator goes on writing, and so do the other tables.
    const plays = (at: number, table: string) => db.exec(`UPDATE tournaments SET room_seen_at = ${at}; UPDATE tournament_entries SET updated_at = ${at} WHERE table_id = 'mtt-${TN}-${table}'`);
    plays(NOW + 2 * MIN, '1');
    await check(NOW + 2 * MIN);
    expect(await alerts()).toMatchObject([{ code: 'tournament_issue', severity: 'error', tableId: null, detail: { issue: 'table_stuck', tournament: TN } }]);
    expect(await needs()).toEqual({ codes: ['table_stuck'], listed: true });
    // It has finished a hand.
    plays(NOW + 3 * MIN, '2');
    await check(NOW + 3 * MIN);
    expect(await alerts()).toEqual([]);
    expect(await needs()).toEqual({ codes: [], listed: false });
  });

  it('names a multi-table tournament that is over and has a table left open, until that one is closed', async () => {
    const { db, check, alerts, needs } = setup();
    tournament(db, TN, { format: 'mtt', table_seats: 6, status: 'finished', finished_at: NOW - 11 * MIN });
    tablesOf(db, TN, 'closed', 'open', 'closed');
    await check(NOW);
    await check(NOW + MIN);
    expect(await alerts()).toMatchObject([{ severity: 'warning', detail: { issue: 'table_open', tournament: TN } }]);
    expect(await needs()).toEqual({ codes: ['table_open'], listed: true });
    db.exec(`UPDATE tables SET status = 'closed' WHERE tournament_id = '${TN}'`);
    await check(NOW + 2 * MIN);
    expect(await alerts()).toEqual([]);
    expect(await needs()).toEqual({ codes: [], listed: false });
  });

  it('waits for a second check with a clock that stands: a resume after a long pause leaves it so for a moment', async () => {
    const { db, check, alerts, events } = setup();
    tournament(db, TN, { paused_at: NOW - 20 * MIN });
    await check(NOW);
    expect(await alerts()).toEqual([]);
    // The first hand after the pause is dealt, and the clock runs.
    db.exec(`UPDATE tournaments SET paused_at = NULL, room_seen_at = ${NOW + 1} WHERE id = '${TN}'`);
    await check(NOW + MIN);
    expect(await events()).toEqual([]);

    db.exec(`UPDATE tournaments SET paused_at = ${NOW - 20 * MIN} WHERE id = '${TN}'`);
    await check(NOW + 2 * MIN);
    expect(await alerts()).toEqual([]);
    await check(NOW + 3 * MIN);
    expect(await alerts()).toMatchObject([{ severity: 'warning', detail: { issue: 'stalled', tournament: TN } }]);
  });

  it('finds a tournament that is over by its table, until the table is closed', async () => {
    const { db, check, alerts } = setup();
    tournament(db, TN, { status: 'finished', finished_at: NOW - 11 * MIN, table_id: `sng-${TN}` });
    tableOf(db, TN);
    await check(NOW);
    expect(await alerts()).toMatchObject([{ severity: 'warning', detail: { issue: 'table_open', tournament: TN } }]);
    db.exec(`UPDATE tables SET status = 'closed'`);
    await check(NOW + MIN);
    expect(await alerts()).toEqual([]);
  });

  it(`stays when a read cut at ${TOURNAMENT_SCAN_MAX} tournaments may not have seen its tournament`, async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { db, check, alerts } = setup();
    tournament(db, TN, { pause_requested: 1, pause_changed_at: NOW - 11 * MIN });
    await check(NOW);
    // Its clock stops, and as many others as one check reads are running.
    db.exec(`UPDATE tournaments SET paused_at = ${NOW} WHERE id = '${TN}'`);
    for (let n = 1; n <= TOURNAMENT_SCAN_MAX; n++) tournament(db, `other${String(n).padStart(7, '0')}`);
    await check(NOW + MIN);
    expect(await alerts()).toMatchObject([{ detail: { issue: 'pause_stuck', tournament: TN } }]);
    expect(warned).toHaveBeenCalledOnce();

    // Two of them are over: the read sees all that are left.
    db.exec(`UPDATE tournaments SET status = 'finished', finished_at = ${NOW} WHERE id IN ('other0000001', 'other0000002')`);
    await check(NOW + 2 * MIN);
    expect(await alerts()).toEqual([]);
    expect(warned).toHaveBeenCalledOnce();
  });

  it(`reaches every tournament within a few checks when there are more than ${TOURNAMENT_SCAN_MAX}`, async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { db, check } = setup();
    // Every one of them needs an operator and goes on needing one: none makes room for the others by itself.
    const all = TOURNAMENT_SCAN_MAX + 20;
    for (let n = 1; n <= all; n++) tournament(db, `many${String(n).padStart(8, '0')}`, { room_seen_at: null });
    for (let n = 0; n < 8; n++) await check(NOW + n * MIN);
    expect(db.prepare(`SELECT COUNT(DISTINCT json_extract(detail, '$.tournament')) AS n FROM ops_alerts WHERE code = 'tournament_issue' AND resolved_at IS NULL`).all()).toEqual([{ n: all }]);
  });

  it('has as related alerts those of its own tournament, not of another nor of the whole service, and these have no tournament', async () => {
    const { db, call, check, alerts } = setup();
    tournament(db, TN, { room_seen_at: null, paused_at: NOW - 30 * MIN, pause_changed_at: NOW - 5 * MIN });
    tournament(db, 'tnrecover002', { room_seen_at: null });
    await check(NOW);
    const add = db.prepare(
      `INSERT INTO ops_alerts (id, dedupe_key, code, severity, table_id, summary, detail, first_seen_at, confirmed_at, last_seen_at, seen)
       VALUES (?1, ?1, ?1, 'warning', NULL, ?1, '{}', ?2, ?2, ?2, 1)`,
    );
    for (const code of ['server_errors', 'outbox_backlog']) add.run(code, NOW);
    const open = await alerts();
    const named = (a: OpsAlertDto) => (a.detail.tournament ? `${a.detail.tournament} ${a.detail.issue}` : a.code);
    const related = async (of: string) => (await call<OpsIncidentResponse>(`/monitor/alerts/${open.find((a) => named(a) === of)!.id}`)).body.related.map(named);
    expect(open.map(named).sort()).toEqual(['outbox_backlog', 'server_errors', `${TN} resume_stuck`, `${TN} room_silent`, 'tnrecover002 room_silent']);
    expect(await related(`${TN} resume_stuck`)).toEqual([`${TN} room_silent`]);
    expect(await related('tnrecover002 room_silent')).toEqual([]);
    expect(await related('server_errors')).toEqual(['outbox_backlog']);
  });

  it("names its tournament in the line an administrator's note leaves, as in the others", async () => {
    const { db, call, check, alerts, events } = setup();
    tournament(db, TN, { room_seen_at: null });
    await check(NOW);
    const id = (await alerts())[0]!.id;
    expect((await call(`/monitor/alerts/${id}/handling`, { handling: 'investigating' })).status).toBe(200);
    expect(await alerts()).toMatchObject([{ id, handling: 'investigating' }]);
    expect((await events()).find((e) => e.kind === 'alert_handled')).toMatchObject({ code: 'tournament_issue', alertId: id, summary: `tournament ${TN}: handling new -> investigating` });
  });

  it("holds nothing of a private tournament but its id: not its name, its host or its code's hash", async () => {
    const { db, check, alerts, events } = setup();
    tournament(db, TN, { name: 'Our secret evening', is_private: 1, host_id: 'host-of-it', join_code_hash: 'hash-of-the-code', room_seen_at: null });
    await check(NOW);
    const seen = JSON.stringify([await alerts(), await events()]);
    db.exec(`UPDATE tournaments SET room_seen_at = ${NOW} WHERE id = '${TN}'`);
    await check(NOW + MIN);
    const kept = JSON.stringify([db.prepare('SELECT * FROM ops_alerts').all(), db.prepare('SELECT * FROM ops_events').all()]);
    expect(await alerts('resolved')).toHaveLength(1);
    for (const text of [seen, kept]) {
      expect(text).toContain(TN);
      expect(text).not.toMatch(/secret evening|host-of-it|hash-of-the-code/);
    }
  });
});

describe('the automatic start of a full tournament that did not happen', () => {
  const statuses = (db: SqliteDb) => Object.fromEntries(db.prepare('SELECT id, status FROM tournaments').all().map((t) => [t.id, t.status]));
  /** D1 refuses the start of the tournaments `which` (SQL on the row). */
  const startDown = (db: SqliteDb, which = 'TRUE') => db.exec(`CREATE TRIGGER start_down BEFORE UPDATE ON tournaments WHEN NEW.status = 'running' AND ${which} BEGIN SELECT RAISE(ABORT, 'start down'); END`);
  const running = (db: SqliteDb) => Object.values(statuses(db)).filter((status) => status === 'running').length;
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

  it('is made by the next run of the minute cron, once', async () => {
    const { db, minute } = setup();
    full(db, TN);
    await minute(NOW);
    const begun = startOf(db);
    const seated = (id: string) => ({ id, status: 'playing', seat: expect.any(Number) as number, stack: 200 });
    expect(begun).toEqual({
      status: 'running',
      version: 2,
      tables: [{ id: `sng-${TN}`, status: 'open' }],
      players: [seated(`${TN}-1`), seated(`${TN}-2`)],
      told: [`${TN}-1`, `${TN}-2`],
    });
    expect(new Set(begun.players.map((p) => p.seat)).size).toBe(2);
    // The players' pages hear of it now, not with the next minute's run.
    expect([...new Set(db.prepare('SELECT status FROM realtime_outbox').all().map((e) => e.status))]).toEqual(['sent']);
    await minute(NOW + MIN);
    expect(startOf(db)).toEqual(begun);
  });

  it('is tried every minute until it works, an alert after two', async () => {
    const { db, minute, alerts } = setup();
    const errors = quiet();
    startDown(db);
    full(db, TN);
    const before = startOf(db);
    for (const n of [0, 1, 2]) await minute(NOW + n * MIN);
    expect(startOf(db)).toEqual(before);
    expect(errors).toHaveBeenCalledTimes(3);
    expect(await alerts()).toMatchObject([{ severity: 'error', detail: { issue: 'start_stuck', tournament: TN } }]);
    db.exec('DROP TRIGGER start_down');
    await minute(NOW + 3 * MIN);
    expect(startOf(db).status).toBe('running');
    await minute(NOW + 4 * MIN);
    expect(await alerts()).toEqual([]);
  });

  it('waits for a maintenance to end', async () => {
    const { db, minute } = setup();
    db.prepare(`INSERT INTO maintenance_windows (id, starts_at, ends_at, created_by) VALUES ('m', ?1, ?2, 'op')`).run(NOW - MIN, NOW + MIN);
    full(db, TN);
    await minute(NOW);
    expect(startOf(db).status).toBe('registering');
    await minute(NOW + MIN);
    expect(startOf(db).status).toBe('running');
  });

  it('is made only for one that starts by itself, is open and has every seat taken', async () => {
    const { db, minute } = setup();
    full(db, 'tnbyoperator', { auto_start: 0 });
    full(db, 'tnregisclose', { status: 'closed' });
    full(db, 'tncancelled1', { status: 'cancelled', cancelled_at: NOW - MIN });
    full(db, 'tnoneseatfre', { capacity: 3 });
    // Filled just now: the registration that filled it is starting it.
    full(db, 'tnjustfilled', { updated_at: NOW - 5_000 });
    const before = statuses(db);
    await minute(NOW);
    expect(statuses(db)).toEqual(before);
    await minute(NOW + MIN);
    expect(statuses(db)).toEqual({ ...before, tnjustfilled: 'running' });
  });

  it('is made until six hours after the last registration: an older one is left to an operator, with its alert', async () => {
    const { db, minute, alerts } = setup();
    const both = (at: number) => [at, at];
    full(db, 'tnsixhourago', {}, both(NOW - 6 * HOUR));
    full(db, 'tnolderstill', {}, both(NOW - 6 * HOUR - 1));
    full(db, 'tnweeksofage', {}, both(NOW - 21 * 24 * HOUR));
    const before = [startOf(db, 'tnolderstill'), startOf(db, 'tnweeksofage')];
    for (const n of [0, 1, 2]) await minute(NOW + n * MIN);
    expect(statuses(db)).toEqual({ tnsixhourago: 'running', tnolderstill: 'registering', tnweeksofage: 'registering' });
    expect([startOf(db, 'tnolderstill'), startOf(db, 'tnweeksofage')]).toEqual(before);
    const open = (await alerts()).map((a) => [a.detail.issue, a.detail.tournament]);
    expect(open.sort()).toEqual([
      ['start_stuck', 'tnolderstill'],
      ['start_stuck', 'tnweeksofage'],
    ]);
  });

  it('goes by the last registration alone: not by the first, nor by what else has changed since', async () => {
    const { db, minute } = setup();
    // Old, and its host has just had a new join code made: nobody has come back for that.
    full(db, 'tnnewcodenow', { updated_at: NOW - MIN }, [NOW - 21 * 24 * HOUR, NOW - 6 * HOUR - 1]);
    // Open for days until its last seat was taken, by whichever of the two.
    full(db, 'tnlastseat01', {}, [NOW - 5 * 24 * HOUR, NOW - HOUR]);
    full(db, 'tnlastseat02', {}, [NOW - HOUR, NOW - 5 * 24 * HOUR]);
    await minute(NOW);
    expect(statuses(db)).toEqual({ tnnewcodenow: 'registering', tnlastseat01: 'running', tnlastseat02: 'running' });
  });

  it('is given up after six hours of failing: an operator who opens the registration anew then has to start it', async () => {
    const { db, call, minute, alerts } = setup();
    const errors = quiet();
    startDown(db);
    full(db, TN, {}, [NOW, NOW]);
    const end = NOW + 6 * HOUR;
    for (const at of [NOW + MIN, end, end + MIN]) await minute(at);
    expect(errors).toHaveBeenCalledTimes(2);
    expect(await alerts()).toMatchObject([{ detail: { issue: 'start_stuck', tournament: TN } }]);

    db.exec(`INSERT INTO users (id, email, nickname, password_hash) VALUES ('op', 'op@test.dev', 'op', 'x')`);
    const press = (path: string, body: object = {}) => call(`/tournaments/${TN}/${path}`, { ...body, baseVersion: startOf(db).version });
    for (const action of ['close', 'open']) expect((await press('registration', { action })).status).toBe(200);
    db.exec('DROP TRIGGER start_down');
    for (const n of [2, 3, 4]) await minute(end + n * MIN);
    expect(startOf(db).status).toBe('registering');
    expect(await alerts()).toMatchObject([{ detail: { issue: 'start_stuck', tournament: TN } }]);
    expect((await press('start')).status).toBe(200);
    expect(startOf(db).status).toBe('running');
  });

  it('frees the seat of a player who no longer qualifies, and leaves it open to the next', async () => {
    const { db, minute } = setup();
    full(db, TN);
    db.exec(`UPDATE users SET status = 'suspended' WHERE id = '${TN}-2'`);
    await minute(NOW);
    const open = startOf(db);
    expect(open).toMatchObject({ status: 'registering', players: [{ status: 'registered' }, { status: 'dropped' }], told: [] });
    await minute(NOW + MIN);
    expect(startOf(db)).toEqual(open);
  });

  it('is left to an operator who closes the registration meanwhile', async () => {
    const { db, rooms, minute } = setup();
    full(db, TN);
    full(db, 'tnrecover002');
    // While the room of the one started first is being told, the other's registration is closed.
    rooms.asked = () => db.exec(`UPDATE tournaments SET status = 'closed', version = version + 1 WHERE status = 'registering'`);
    await minute(NOW);
    expect(Object.values(statuses(db)).sort()).toEqual(['closed', 'running']);
  });

  it('is made for ten in a minute, the others in the next', async () => {
    const { db, minute } = setup();
    for (let n = 10; n < 22; n++) full(db, `tnmany0000${n}`);
    // Those with a seat free take none of the ten places.
    for (let n = 10; n < 40; n++) full(db, `tnwaiting0${n}`, { capacity: 3 });
    await minute(NOW);
    expect(running(db)).toBe(10);
    await minute(NOW + MIN);
    expect(running(db)).toBe(12);
  });

  it('holds up no other when it fails: not in its run, nor, with ten of them, in the next ones', async () => {
    const { db, minute } = setup();
    const errors = quiet();
    startDown(db, `NEW.id LIKE 'tnstuck%'`);
    for (let n = 10; n < 15; n++) for (const id of ['tnstuck000', 'tnready000']) full(db, id + n);
    await minute(NOW);
    expect(running(db)).toBe(5);
    expect(errors).toHaveBeenCalledTimes(5);

    for (let n = 15; n < 20; n++) full(db, `tnstuck000${n}`);
    full(db, TN);
    // Ten of the eleven are tried in a run, chosen at random: eight runs leave this one out with odds of 5 in a billion.
    for (let n = 1; n < 9 && startOf(db).status !== 'running'; n++) await minute(NOW + n * MIN);
    expect(startOf(db).status).toBe('running');
  });

  it('is made when the check for the alerts fails', async () => {
    const { db, minute } = setup();
    const errors = quiet();
    db.exec('DROP TABLE ops_alerts');
    full(db, TN);
    await minute(NOW);
    expect(errors).toHaveBeenCalledOnce();
    expect(startOf(db).status).toBe('running');
  });
});
