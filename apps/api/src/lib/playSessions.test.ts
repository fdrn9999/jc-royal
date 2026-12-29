// A member's stays at the cash tables (lib/playSessions.ts) on SQLite with the real migrations: which hands belong to
// which stay, what a page and a report say, and that nothing of another member or of a tournament is in them.
import { PLAY_SESSION_CURVE_MAX, PLAY_SESSIONS_PAGE } from '@jc/types';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listPlaySessions, playSessionReport } from './playSessions';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from './test-sqlite';

beforeAll(loadSqlite);

const T0 = Date.parse('2026-12-20T10:00:00Z');
const MIN = 60_000;

let db: SqliteDb;
let d1: D1Database;
let numbers: number;
beforeEach(() => {
  db = migratedDb();
  d1 = d1Of(db);
  numbers = 0;
  for (const u of ['me', 'other']) db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, 'x')`).run(u);
  for (const t of ['ta', 'tb']) {
    db.prepare(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in) VALUES (?1, 'Table ' || ?1, 6, 50, 100, 2000, 20000)`).run(t);
  }
});

function sit(id: string, o: { user?: string; table?: string; from: number; to?: number; buyIn?: number; cashOut?: number }) {
  db.prepare(
    `INSERT INTO table_sessions (id, table_id, user_id, seat_index, buy_in, cash_out, status, created_at, closed_at) VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8)`,
  ).run(id, o.table ?? 'ta', o.user ?? 'me', o.buyIn ?? 10_000, o.to === undefined ? null : (o.cashOut ?? 10_000), o.to === undefined ? 'seated' : 'closed', o.from, o.to ?? null);
}

/** A hand of `user` at `table`; `bb` null: recorded without the counted columns. */
function hand(id: string, o: { user?: string; table?: string; at: number; end?: number; net: number; bb?: number | null; position?: string; tournament?: string }) {
  const end = o.end ?? o.at + MIN / 2;
  const bb = o.bb === undefined ? 100 : o.bb;
  db.prepare(
    `INSERT INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log, tournament_id) VALUES (?1, ?2, ?3, ?4, ?5, '[]', 0, 't', '{}', ?6)`,
  ).run(id, o.table ?? 'ta', ++numbers, o.at, end, o.tournament ?? null);
  db.prepare(
    `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, went_to_showdown, ended_at, position, vpip, pfr, saw_flop, pot_won, post_bets, post_calls, big_blind, tournament_id)
     VALUES (?1, ?2, 0, '["As","Kd"]', 10000, 10000 + ?3, ?3, MAX(?3, 0), 0, ?4, ?5, ?6, 0, 0, MAX(?3, 0), 0, 0, ?7, ?8)`,
  ).run(id, o.user ?? 'me', o.net, end, o.position ?? 'BTN', o.net === 0 ? 0 : 1, bb, o.tournament ?? null);
}

describe('the list of sessions', () => {
  it('lists the member’s own stays, newest first, with the chips brought and taken away', async () => {
    sit('s1', { from: T0, to: T0 + 60 * MIN, buyIn: 10_000, cashOut: 12_500 });
    sit('theirs', { user: 'other', from: T0, to: T0 + 60 * MIN });
    sit('s2', { table: 'tb', from: T0 + 120 * MIN, buyIn: 5000 });
    expect(await listPlaySessions(d1, 'me', {})).toEqual({
      more: false,
      sessions: [
        { id: 's2', tableId: 'tb', tableName: 'Table tb', startedAt: T0 + 120 * MIN, endedAt: null, buyIn: 5000, cashOut: null, net: null, hands: 0, counted: 0, bbWon: null, minBigBlind: null, maxBigBlind: null },
        { id: 's1', tableId: 'ta', tableName: 'Table ta', startedAt: T0, endedAt: T0 + 60 * MIN, buyIn: 10_000, cashOut: 12_500, net: 2500, hands: 0, counted: 0, bbWon: null, minBigBlind: null, maxBigBlind: null },
      ],
    });
  });

  it('counts a hand to the stay it started in, also when the member folded and stood up before it ended', async () => {
    sit('s1', { from: T0, to: T0 + 10 * MIN });
    sit('s2', { from: T0 + 11 * MIN, to: T0 + 30 * MIN });
    hand('before', { at: T0 - 5 * MIN, net: 1 });
    hand('h1', { at: T0 + MIN, net: 300 });
    hand('folded', { at: T0 + 9 * MIN, end: T0 + 12 * MIN, net: -100 });
    hand('h2', { at: T0 + 13 * MIN, net: 50 });
    hand('after', { at: T0 + 31 * MIN, net: 1 });
    const { sessions } = await listPlaySessions(d1, 'me', {});
    expect(sessions.map((s) => [s.id, s.hands, s.bbWon])).toEqual([['s2', 1, 0.5], ['s1', 2, 2]]);
  });

  it('counts a hand folded before standing up however long after that it ended, and nothing later at the table', async () => {
    sit('s1', { from: T0, to: T0 + 10 * MIN });
    sit('s2', { from: T0 + 400 * MIN, to: T0 + 500 * MIN });
    hand('h1', { at: T0 + MIN, net: 300 });
    hand('folded', { at: T0 + 9 * MIN, end: T0 + 390 * MIN, net: -100 });
    hand('next', { at: T0 + 401 * MIN, net: 50 });
    const { sessions } = await listPlaySessions(d1, 'me', {});
    expect(sessions.map((s) => [s.id, s.hands, s.bbWon])).toEqual([['s2', 1, 0.5], ['s1', 2, 2]]);
    expect(await playSessionReport(d1, 'me', 's1')).toMatchObject({ hands: 2, handsNet: 200 });
  });

  it('leaves out hands at another table at the same time, of another member and of a tournament', async () => {
    sit('s1', { from: T0, to: T0 + 60 * MIN });
    sit('s2', { table: 'tb', from: T0, to: T0 + 60 * MIN });
    hand('a', { at: T0 + MIN, net: 10 });
    hand('b1', { table: 'tb', at: T0 + MIN, net: 20 });
    hand('b2', { table: 'tb', at: T0 + 2 * MIN, net: 20 });
    hand('theirs', { user: 'other', at: T0 + 3 * MIN, net: 30 });
    hand('tourney', { at: T0 + 4 * MIN, net: 40, tournament: 'tn' });
    const { sessions } = await listPlaySessions(d1, 'me', {});
    expect(sessions.map((s) => [s.id, s.hands])).toEqual([['s2', 2], ['s1', 1]]);
  });

  it('reads big blinds from the hands: both ends when they changed, and never from a hand recorded without', async () => {
    sit('s1', { from: T0, to: T0 + 60 * MIN });
    hand('small', { at: T0 + MIN, net: 200, bb: 100 });
    hand('big', { at: T0 + 2 * MIN, net: -200, bb: 400 });
    hand('unknown', { at: T0 + 3 * MIN, net: 9999, bb: null });
    const { sessions } = await listPlaySessions(d1, 'me', {});
    expect(sessions[0]).toMatchObject({ hands: 3, counted: 2, bbWon: 1.5, minBigBlind: 100, maxBigBlind: 400 });
  });

  it('gives as many as asked for, so that a list read further down comes back whole', async () => {
    for (let i = 0; i < 6; i++) sit(`s${i}`, { from: T0 + i * MIN, to: T0 + i * MIN + 1000 });
    const five = await listPlaySessions(d1, 'me', { limit: 5 });
    expect(five.sessions.map((s) => s.id)).toEqual(['s5', 's4', 's3', 's2', 's1']);
    expect(five.more).toBe(true);
    expect(await listPlaySessions(d1, 'me', { limit: 5, before: 's1' })).toMatchObject({ sessions: [{ id: 's0' }], more: false });
  });

  it('pages by the last id shown, and not by another member’s', async () => {
    const n = PLAY_SESSIONS_PAGE + 3;
    for (let i = 0; i < n; i++) sit(`s${i}`, { from: T0 + i * 10 * MIN, to: T0 + (i * 10 + 5) * MIN });
    sit('theirs', { user: 'other', from: T0 + 9999 * MIN });
    const first = await listPlaySessions(d1, 'me', {});
    expect(first.more).toBe(true);
    expect(first.sessions.map((s) => s.id)).toEqual(Array.from({ length: PLAY_SESSIONS_PAGE }, (_, i) => `s${n - 1 - i}`));
    const second = await listPlaySessions(d1, 'me', { before: first.sessions.at(-1)!.id });
    expect(second).toMatchObject({ more: false, sessions: [{ id: 's2' }, { id: 's1' }, { id: 's0' }] });
    expect(await listPlaySessions(d1, 'me', { before: 'theirs' })).toEqual({ sessions: [], more: false });
  });
});

describe('the report of a session', () => {
  it('is only for the member who sat there', async () => {
    sit('theirs', { user: 'other', from: T0, to: T0 + MIN });
    expect(await playSessionReport(d1, 'me', 'theirs')).toBeNull();
    expect(await playSessionReport(d1, 'me', 'nothing')).toBeNull();
  });

  it('sums the hands, draws them in the order played and names the ones that moved most', async () => {
    sit('s1', { from: T0, to: T0 + 60 * MIN, buyIn: 10_000, cashOut: 10_150 });
    hand('h1', { at: T0 + MIN, net: 300, position: 'BTN' });
    hand('h2', { at: T0 + 2 * MIN, net: 0, position: 'BB' });
    hand('h3', { at: T0 + 3 * MIN, net: -500, position: 'SB' });
    hand('h4', { at: T0 + 4 * MIN, net: 350, position: 'BTN' });
    const r = (await playSessionReport(d1, 'me', 's1'))!;
    expect(r).toMatchObject({ id: 's1', net: 150, handsNet: 150, hands: 4, counted: 4, bbWon: 1.5, bb100: 37.5, won: { n: 2, of: 4 }, vpip: { n: 3, of: 4 } });
    expect(r.curve.map((p) => [p.hand, p.net])).toEqual([[1, 300], [2, 300], [3, -200], [4, 150]]);
    expect(r.swings.map((h) => [h.id, h.net])).toEqual([['h3', -500], ['h4', 350], ['h1', 300]]);
    expect(r.swings[0]).toEqual({ id: 'h3', handNumber: 3, endedAt: T0 + 3.5 * MIN, net: -500, holeCards: ['As', 'Kd'], position: 'SB' });
    expect(r.positions.find((p) => p.position === 'BTN')).toEqual({ position: 'BTN', hands: 2, vpip: 2, pfr: 0, net: 650, counted: 2, bb100: 325 });
    expect(r.positions.find((p) => p.position === 'EP')).toMatchObject({ hands: 0, bb100: null });
  });

  it('says nothing about play where no hand is recorded', async () => {
    sit('s1', { from: T0, buyIn: 4000 });
    expect(await playSessionReport(d1, 'me', 's1')).toMatchObject({ endedAt: null, net: null, hands: 0, handsNet: 0, bb100: null, won: { n: 0, of: 0 }, curve: [], swings: [] });
  });

  it('is read at one moment: a member who leaves and sits down again meanwhile has no hand of the next stay in it', async () => {
    sit('s1', { from: T0 });
    hand('h1', { at: T0 + MIN, net: 300 });
    let left = false;
    // Right after the first answer of the database, whichever it is.
    const meanwhile = async <T>(answer: Promise<T>) => {
      const read = await answer;
      if (!left) {
        left = true;
        db.prepare(`UPDATE table_sessions SET status = 'closed', cash_out = 10300, closed_at = ?1 WHERE id = 's1'`).run(T0 + 2 * MIN);
        sit('s2', { from: T0 + 3 * MIN });
        hand('h2', { at: T0 + 4 * MIN, net: -700 });
      }
      return read;
    };
    const racing = {
      prepare: (sql: string) => {
        const bind = (...args: unknown[]) => {
          const stmt = d1.prepare(sql).bind(...args);
          const first = stmt.first.bind(stmt) as () => Promise<unknown>;
          return Object.assign(stmt, { first: () => meanwhile(first()) });
        };
        return { bind };
      },
      batch: (stmts: D1PreparedStatement[]) => meanwhile(d1.batch(stmts)),
    } as unknown as D1Database;
    const r = (await playSessionReport(racing, 'me', 's1'))!;
    expect(left).toBe(true);
    expect(r.swings.map((h) => h.id)).toEqual(['h1']);
    expect(r).toMatchObject({ endedAt: null, net: null, hands: 1, handsNet: 300 });
    expect(await playSessionReport(d1, 'me', 's1')).toMatchObject({ endedAt: T0 + 2 * MIN, net: 300, hands: 1, handsNet: 300 });
  });

  it('keeps a long session’s curve short, with its last hand', async () => {
    const n = PLAY_SESSION_CURVE_MAX * 2 + 7;
    sit('s1', { from: T0, to: T0 + (n + 1) * MIN });
    for (let i = 0; i < n; i++) hand(`h${i}`, { at: T0 + (i + 0.5) * MIN, net: 1 });
    const { curve, hands } = (await playSessionReport(d1, 'me', 's1'))!;
    expect(hands).toBe(n);
    expect(curve.length).toBeLessThanOrEqual(PLAY_SESSION_CURVE_MAX);
    expect(curve.length).toBeGreaterThan(PLAY_SESSION_CURVE_MAX / 2);
    expect(curve.at(-1)).toMatchObject({ hand: n, net: n });
    expect(curve.every((p) => p.net === p.hand)).toBe(true);
  });
});
