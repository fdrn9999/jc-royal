// A member's own chip history, page by page (routes/me.ts).
import { beforeAll, beforeEach, expect, it } from 'vitest';
import type { LedgerEntryDto } from '@jc/types';
import type { Env } from '../env';
import worker from '../index';
import { sha256 } from '../lib/crypto';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../lib/test-sqlite';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';

let db: SqliteDb;

async function ledger(query: string): Promise<LedgerEntryDto[]> {
  const bindings = { DB: d1Of(db), ENVIRONMENT: 'test', ALLOWED_ORIGINS: ORIGIN, ADMIN_ORIGIN: ORIGIN, INTERNAL_SECRET: 'test-secret' };
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };
  const r = await worker.fetch(new Request(`${ORIGIN}/api/me/ledger?${query}`, { headers: { cookie: 'jc_sid=tok' } }), bindings as unknown as Env, ctx as unknown as ExecutionContext);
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
