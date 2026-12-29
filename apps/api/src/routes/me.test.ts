// A member's own chip history, page by page, and what reading their statistics may cost (routes/me.ts).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerEntryDto, StatsDto, StatsTrendDto } from '@jc/types';
import type { Env } from '../env';
import worker from '../index';
import { sha256 } from '../lib/crypto';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../lib/test-sqlite';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';

let db: SqliteDb;

async function get(path: string, token = 'tok', DB = d1Of(db)): Promise<Response> {
  const bindings = { DB, ENVIRONMENT: 'test', ALLOWED_ORIGINS: ORIGIN, ADMIN_ORIGIN: ORIGIN, INTERNAL_SECRET: 'test-secret' };
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };
  return worker.fetch(new Request(`${ORIGIN}/api/me/${path}`, { headers: { cookie: `jc_sid=${token}` } }), bindings as unknown as Env, ctx as unknown as ExecutionContext);
}

async function ledger(query: string): Promise<LedgerEntryDto[]> {
  const r = await get(`ledger?${query}`);
  expect(r.status).toBe(200);
  return r.json();
}

/** Every page of `limit` entries from the newest on, each asked for with what the last entry of the one before gives. */
async function pages(limit: number, next: (last: LedgerEntryDto) => string): Promise<string[][]> {
  const out: string[][] = [];
  for (let q = `limit=${limit}`; out.length < 10; ) {
    const page = await ledger(q);
    if (!page.length) break;
    out.push(page.map((e) => e.id));
    q = `limit=${limit}&${next(page.at(-1)!)}`;
  }
  return out;
}

beforeEach(async () => {
  db = migratedDb();
  const now = Date.now();
  db.exec(`INSERT INTO users (id, email, nickname, password_hash) VALUES ('me', 'me@test.dev', 'me', 'x'), ('other', 'other@test.dev', 'other', 'x')`);
  db.prepare(`INSERT INTO sessions (id, user_id, token_hash, kind, reauth_at, created_at, last_seen_at, expires_at) VALUES ('s', 'me', ?1, 'user', ?2, ?2, ?2, ?3)`).run(await sha256('tok'), now, now + 86_400_000);
  // Three of the member's five entries share a millisecond, and their ids are not in the order they were written.
  const add = (id: string, user: string, at: number, balance: number) =>
    db.prepare(`INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, idempotency_key, created_at) VALUES (?1, ?2, 'admin_grant', 100, ?3, ?1, ?4)`).run(id, user, balance, at);
  add('e', 'me', 1_000, 100);
  add('b', 'me', 2_000, 200);
  add('d', 'me', 2_000, 300);
  add('x', 'other', 2_000, 100);
  add('a', 'me', 2_000, 400);
  add('c', 'me', 3_000, 500);
});

it('shows every entry once, also where a page ends between entries of one moment', async () => {
  expect(await pages(2, (e) => `before=${e.createdAt}&beforeId=${e.id}`)).toEqual([['c', 'a'], ['d', 'b'], ['e']]);
});

it('goes on by the time alone for a page that sends no id', async () => {
  expect((await ledger('limit=3&before=2000')).map((e) => e.id)).toEqual(['e']);
});

afterEach(() => {
  vi.useRealTimers();
});

it('answers sixty reads of the statistics a minute, whatever the period, and refuses more until the next minute', async () => {
  // The first second of a minute, the limit's window.
  const minute = Math.floor(Date.now() / 60_000) * 60_000;
  vi.useFakeTimers({ toFake: ['Date'], now: minute + 1_000 });
  db.prepare(`INSERT INTO sessions (id, user_id, token_hash, kind, created_at, last_seen_at, expires_at) VALUES ('s2', 'other', ?1, 'user', ?2, ?2, ?3)`).run(await sha256('tok2'), minute, minute + 86_400_000);
  // The page opened and each period chosen in turn, once a second for a whole minute.
  const reads = ['stats', 'stats?days=7&tz=540', 'stats?days=30&tz=540', 'stats?days=90&tz=540'];
  for (let i = 0; i < 60; i++) expect((await get(reads[i % 4]!)).status, `read ${i + 1}`).toBe(200);

  for (const path of reads) {
    const r = await get(path);
    expect(r.status, path).toBe(429);
    expect(r.headers.get('Retry-After')).toBe('59');
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('rate_limited');
  }
  // Another member, and the rest of the page, are not held up by it.
  expect((await get('stats', 'tok2')).status).toBe(200);
  expect((await get('stats/trend?days=30&tz=540')).status).toBe(200);
  // The days' figures, read with each choice as well, have as many of their own.
  for (let i = 1; i < 60; i++) expect((await get(`stats/trend?days=30&tz=540${i % 2 ? '&scope=sng' : ''}`)).status, `trend ${i + 1}`).toBe(200);
  expect((await get('stats/trend?days=30&tz=540')).status).toBe(429);
  vi.setSystemTime(minute + 60_000);
  expect((await get('stats')).status).toBe(200);
});

it('looks up the players of each hand once for the pots, without sorting the rows of all the hands together', async () => {
  const sent: string[] = [];
  const d1 = d1Of(db);
  const DB = { prepare: (sql: string) => (sent.push(sql), d1.prepare(sql)), batch: (s: D1PreparedStatement[]) => d1.batch(s) } as unknown as D1Database;
  expect((await get('stats', 'tok', DB)).status).toBe(200);
  const plans = sent.filter((sql) => sql.includes('hand_players')).map((sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => String(r.detail)));
  const pots = plans.filter((p) => p.some((d) => d.includes('(hand_id=?)')));
  expect(pots).toHaveLength(1);
  expect(pots[0]!.filter((d) => d.includes('(hand_id=?)'))).toHaveLength(1);
  expect(pots[0]!.filter((d) => d.includes('GROUP BY'))).toEqual([]);
});

describe('statistics by kind of game and blind', () => {
  let number = 0;
  /** A recorded hand of the member: +`net` chips from `position` over the big blind `bb` (null: a row from before it was recorded). */
  const hand = (id: string, o: { net: number; bb: number | null; position?: string | null; tournament?: string; user?: string }) => {
    db.prepare(`INSERT OR IGNORE INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log) VALUES (?1, 't', ?2, 1, 2, '[]', 0, 'test', '{}')`).run(id, ++number);
    db.prepare(
      `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, went_to_showdown, ended_at, position, vpip, pfr, saw_flop, pot_won, big_blind, tournament_id)
       VALUES (?1, ?2, 0, '[]', 1000, 1000 + ?3, ?3, MAX(?3, 0), 0, ?4, ?5, 1, 0, 0, MAX(?3, 0), ?6, ?7)`,
    ).run(id, o.user ?? 'me', o.net, Date.now() - 1_000, o.position === undefined ? 'BTN' : o.position, o.bb, o.tournament ?? null);
  };
  const tournament = (id: string, format: 'sng' | 'mtt', o: { record?: boolean; started?: boolean; user?: string; entry?: string } = {}) => {
    db.prepare(
      `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start, format, record_hands, started_at)
       VALUES (?1, ?1, 'finished', 6, 2, 1500, '[]', 60000, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, ?2, ?3, ?4)`,
    ).run(id, format, o.record === false ? 0 : 1, o.started === false ? null : 1);
    db.prepare(`INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at) VALUES (?1, ?2, ?3, 1)`).run(id, o.user ?? 'me', o.entry ?? 'eliminated');
  };
  const stats = async (query = ''): Promise<StatsDto> => {
    const r = await get(`stats${query}`);
    expect(r.status, query).toBe(200);
    return r.json();
  };
  const trend = async (query: string): Promise<StatsTrendDto> => {
    const r = await get(`stats/trend${query}`);
    expect(r.status, query).toBe(200);
    return r.json();
  };

  beforeEach(() => {
    db.exec(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in) VALUES ('t', 't', 6, 5, 10, 200, 1000)`);
    hand('c1', { net: 50, bb: 10 });
    hand('c2', { net: -20, bb: 10, position: 'SB' });
    hand('c3', { net: 300, bb: 100 });
    hand('c4', { net: 7, bb: null, position: null });
    tournament('s1', 'sng');
    hand('t1', { net: 400, bb: 40, tournament: 's1' });
    tournament('m1', 'mtt');
    hand('t2', { net: -600, bb: 200, tournament: 'm1', position: 'BB' });
    hand('t3', { net: -100, bb: 50, tournament: 'm1' });
    // Another member's hands in the same tournaments are never counted.
    tournament('s2', 'sng', { user: 'other' });
    hand('t1', { net: -400, bb: 40, tournament: 's1', user: 'other' });
  });

  it('counts cash hands unless asked, and each kind of tournament on its own', async () => {
    const plain = await stats();
    expect(plain).toMatchObject({ handsPlayed: 4, netChips: 337, counted: 3 });
    expect(await stats('?scope=cash')).toEqual(plain);
    // BB/100 takes each hand over the blind it was played at.
    expect(await stats('?scope=sng')).toMatchObject({ handsPlayed: 1, netChips: 400, counted: 1, bb100: 1_000 });
    expect(await stats('?scope=mtt')).toMatchObject({ handsPlayed: 2, netChips: -700, counted: 2, bb100: -250 });
    const at = (s: StatsDto, position: string) => s.positions.find((p) => p.position === position)!.hands;
    const mtt = await stats('?scope=mtt&days=7&tz=540');
    expect([mtt.days, at(mtt, 'BB'), at(mtt, 'BTN'), at(mtt, 'SB')]).toEqual([7, 1, 1, 0]);
  });

  it('counts one blind of the cash hands, and says how many hands each blind has, also those without a recorded blind', async () => {
    const blinds = [
      { bigBlind: 10, hands: 2 },
      { bigBlind: 100, hands: 1 },
      { bigBlind: null, hands: 1 },
    ];
    expect((await stats()).blinds).toEqual(blinds);
    const ten = await stats('?bb=10');
    // The list stays whole whatever blind is chosen: it is what there is to choose from.
    expect(ten).toMatchObject({ handsPlayed: 2, netChips: 30, counted: 2, bb100: 150, blinds });
    expect(ten.positions.filter((p) => p.hands).map((p) => [p.position, p.hands, p.net])).toEqual([['BTN', 1, 50], ['SB', 1, -20]]);
    expect(await stats('?bb=10&days=7&tz=0&scope=cash')).toMatchObject({ days: 7, handsPlayed: 2 });
    expect(await stats('?bb=25')).toMatchObject({ handsPlayed: 0, winRate: null, bb100: null, blinds });
    // A tournament's blinds go up as it is played: no list to choose from.
    expect((await stats('?scope=sng')).blinds).toEqual([]);
  });

  it('names the kinds of game the member has recorded hands in', async () => {
    expect((await stats()).scopes).toEqual(['cash', 'sng', 'mtt']);
    db.exec(`DELETE FROM tournament_entries WHERE user_id = 'me'`);
    // Entered but not played in, or played in while hands weren't recorded: nothing to show for it.
    tournament('s3', 'sng', { record: false });
    tournament('s4', 'sng', { started: false, entry: 'registered' });
    tournament('m2', 'mtt', { entry: 'unregistered' });
    expect((await stats()).scopes).toEqual(['cash']);
  });

  it('draws the days of the same hands', async () => {
    const sum = async (query: string) => (await trend(query)).points.map((p) => [p.hands, p.net, p.counted, p.bbWon]);
    expect(await sum('?days=7&tz=0')).toEqual([[4, 337, 3, 6]]);
    expect(await sum('?days=7&tz=0&scope=sng')).toEqual([[1, 400, 1, 10]]);
    expect(await sum('?days=7&tz=0&scope=mtt')).toEqual([[2, -700, 2, -5]]);
    expect(await sum('?days=7&tz=0&bb=10')).toEqual([[2, 30, 2, 3]]);
  });

  it('refuses a kind of game or a blind it does not know, and a blind for tournaments', async () => {
    for (const query of ['scope=practice', 'scope=', 'bb=0', 'bb=-10', 'bb=1.5', 'bb=x', 'bb=', 'scope=sng&bb=40', 'scope=mtt&bb=40']) {
      for (const path of ['stats', 'stats/trend']) {
        const r = await get(`${path}?${query}`);
        expect(r.status, `${path}?${query}`).toBe(400);
        expect(((await r.json()) as { error: { code: string } }).error.code).toBe('bad_request');
      }
    }
  });
});
