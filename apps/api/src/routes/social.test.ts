// A member's friends as the page lists them (routes/social.ts), on SQLite with the real migrations: what is unread of
// whom, and that a long conversation read long ago costs the list nothing.
import { beforeAll, beforeEach, expect, it } from 'vitest';
import type { FriendsDto } from '@jc/types';
import type { Env } from '../env';
import worker from '../index';
import { sha256 } from '../lib/crypto';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../lib/test-sqlite';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';

let db: SqliteDb;

/** The friends page's answer, and the statement that read the list. */
async function friends(): Promise<{ list: FriendsDto; sql: string }> {
  const d1 = d1Of(db);
  let sql = '';
  const DB = { ...d1, prepare: (q: string) => ((sql = /FROM friendships/.test(q) ? q : sql), d1.prepare(q)) };
  const bindings = { DB, ENVIRONMENT: 'test', ALLOWED_ORIGINS: ORIGIN, ADMIN_ORIGIN: ORIGIN, INTERNAL_SECRET: 'test-secret' };
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };
  const r = await worker.fetch(new Request(`${ORIGIN}/api/friends`, { headers: { cookie: 'jc_sid=tok' } }), bindings as unknown as Env, ctx as unknown as ExecutionContext);
  expect(r.status).toBe(200);
  return { list: await r.json(), sql };
}

beforeEach(async () => {
  db = migratedDb();
  const now = Date.now();
  // Ids on both sides of the member's own, so the member is first in one pair and second in the other.
  for (const u of ['me', 'ann', 'zoe', 'new', 'old']) db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, 'x')`).run(u);
  db.prepare(`INSERT INTO sessions (id, user_id, token_hash, kind, reauth_at, created_at, last_seen_at, expires_at) VALUES ('s', 'me', ?1, 'user', ?2, ?2, ?2, ?3)`).run(await sha256('tok'), now, now + 86_400_000);
  db.exec(`INSERT INTO friendships (user_a, user_b, requester_id, status, created_at, accepted_at) VALUES
    ('ann', 'me', 'me', 'accepted', 1, 2), ('me', 'zoe', 'zoe', 'accepted', 1, 3), ('me', 'new', 'new', 'pending', 4, NULL)`);
  let seq = 0;
  const say = (from: string, to: string, body: string, read: boolean) => {
    seq++;
    db.prepare(`INSERT INTO direct_messages (id, pair_key, seq, sender_id, recipient_id, body, read_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`).run(
      `m${seq}`, [from, to].sort().join(':'), seq, from, to, body, read ? 100 + seq : null, 100 + seq,
    );
  };
  say('ann', 'me', 'hello', true);
  say('ann', 'me', 'are you there?', false);
  say('ann', 'me', 'a seat is free', false);
  say('me', 'ann', 'coming', false);
  say('zoe', 'me', 'good game', true);
  // Written while they were friends; they are not any more.
  say('old', 'me', 'bye', false);
});

it('counts what the member has not read of each friend, not what a friend has not read', async () => {
  const { list } = await friends();
  expect(list.friends.map((f) => [f.id, f.unread, f.lastMessage?.body, f.lastMessage?.fromMe])).toEqual([
    ['zoe', 0, 'good game', false],
    ['ann', 2, 'coming', true],
  ]);
  expect(list.incoming.map((r) => r.id)).toEqual(['new']);
});

it('finds the unread ones by themselves instead of reading every conversation through', async () => {
  const { sql } = await friends();
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('me').map((r) => String(r.detail));
  expect(plan.filter((l) => l.includes('dm_unread_idx'))).toHaveLength(1);
  // The one step that goes by conversation is the last message's.
  expect(plan.filter((l) => /dm_pair/.test(l)), plan.join('\n')).toHaveLength(1);
});
