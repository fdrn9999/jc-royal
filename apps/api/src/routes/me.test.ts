// A member's own chip history, page by page, and what reading their statistics may cost (routes/me.ts).
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { LedgerEntryDto } from '@jc/types';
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
