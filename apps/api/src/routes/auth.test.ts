// A new password (routes/auth.ts): what it was asked with, a reset link or the current password, still holds when it is
// written, and nobody is let in by the one before it, nor the account deleted with it. D1 here stops one request between
// its read and its write for another to pass it.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { hashPassword, sha256, verifyPassword } from '../lib/crypto';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../lib/test-sqlite';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';
const OLD = 'OldPass123!';
const FIRST = 'FirstNew123!';
const SECOND = 'SecondNew123!';
const LINKS = ['link-one-', 'link-two-'].map((s) => s.padEnd(43, 'x')) as [string, string];

let db: SqliteDb;
let d1: D1Database;
/** Run once, right after the next query the pattern matches was read. */
let after: { query: RegExp; act: () => Promise<unknown> } | null;

/** The D1 a request sees: a drizzle select reads `raw`. */
function stoppable(inner: D1Database): D1Database {
  const of = (sql: string, s: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(s, {
      get(target, key) {
        if (key === 'bind') return (...params: unknown[]) => of(sql, target.bind(...params));
        if (key !== 'raw' && key !== 'all') return Reflect.get(target, key) as unknown;
        return async () => {
          const rows: unknown = await target[key]();
          const stop = after?.query.test(sql) ? after : null;
          if (stop) after = null;
          await stop?.act();
          return rows;
        };
      },
    });
  return { ...inner, prepare: (sql: string) => of(sql, inner.prepare(sql)) } as D1Database;
}

async function post(path: string, body: unknown, session?: string): Promise<{ status: number; code?: string }> {
  const hub = { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({ ok: true }) }) };
  const env = { DB: stoppable(d1), TABLES: hub, PRESENCE: hub, REALTIME: hub, ADMIN_MONITOR: hub, ENVIRONMENT: 'test', ALLOWED_ORIGINS: ORIGIN, ADMIN_ORIGIN: ORIGIN, PBKDF2_ITERATIONS: '1000', INTERNAL_SECRET: 'test-secret' };
  const later: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException: () => undefined, props: {} };
  const r = await worker.fetch(
    new Request(`${ORIGIN}/api${path}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...(session ? { cookie: `jc_sid=${session}` } : {}) },
      body: JSON.stringify(body),
    }),
    env as unknown as Env,
    ctx as unknown as ExecutionContext,
  );
  const code = ((await r.json()) as { error?: { code: string } }).error?.code;
  await Promise.all(later);
  return code ? { status: r.status, code } : { status: r.status };
}

const reset = (token: string, newPassword: string) => post('/auth/password-reset/confirm', { token, newPassword });
const change = (session: string, currentPassword: string, newPassword: string) => post('/auth/me/password', { currentPassword, newPassword }, session);
const remove = (session: string, password: string) => post('/auth/me/delete', { password }, session);
const signIn = (to: 'auth' | 'admin/auth', password: string) => post(`/${to}/login`, { email: 'me@test.dev', password });

async function link(token: string, expiresAt = Date.now() + 60_000) {
  db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?1, ?2, ?3)').run(await sha256(token), 'me', expiresAt);
}

async function device(token: string) {
  const now = Date.now();
  db.prepare('INSERT INTO sessions (id, user_id, token_hash, kind, created_at, last_seen_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)').run(`s-${token}`, 'me', await sha256(token), 'user', now, now + 60_000_000);
}

/** The one password that opens the account. */
async function password() {
  const stored = db.prepare(`SELECT password_hash AS h FROM users WHERE id = 'me'`).all()[0]!.h as string;
  const open: string[] = [];
  for (const p of [OLD, FIRST, SECOND]) if (await verifyPassword(p, stored)) open.push(p);
  return open.join(' ');
}
const devices = () => db.prepare(`SELECT id FROM sessions WHERE user_id = 'me' ORDER BY id`).all().map((r) => r.id);
const openLinks = () => db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE used_at IS NULL').all()[0]!.n;
const told = () => db.prepare(`SELECT json_extract(params, '$.event') AS e FROM notifications WHERE user_id = 'me' AND kind = 'security' ORDER BY rowid`).all().map((r) => r.e);

beforeEach(async () => {
  db = migratedDb();
  d1 = d1Of(db);
  after = null;
  db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES ('me', 'me@test.dev', 'me', ?1)`).run(await hashPassword(OLD, 1000));
  await device('phone');
  await device('laptop');
  for (const l of LINKS) await link(l);
});

describe('a new password', () => {
  it('set through a link signs every device out, ends the other links and is told to the member', async () => {
    expect(await reset(LINKS[0], FIRST)).toEqual({ status: 200 });
    expect(await password()).toBe(FIRST);
    expect([devices(), openLinks(), told()]).toEqual([[], 0, ['password_reset']]);
    expect(await reset(LINKS[1], SECOND)).toEqual({ status: 400, code: 'invalid_token' });
    expect(await password()).toBe(FIRST);
  });

  it('changed by the member keeps the device it was changed on', async () => {
    expect(await change('phone', OLD, FIRST)).toEqual({ status: 200 });
    expect(await password()).toBe(FIRST);
    expect([devices(), openLinks(), told()]).toEqual([['s-phone'], 0, ['password_change']]);
    expect(await change('phone', OLD, SECOND)).toEqual({ status: 400, code: 'invalid_credentials' });
    expect(await password()).toBe(FIRST);
  });

  it('is not replaced through a link that it ended meanwhile', async () => {
    after = { query: /from "password_resets"/i, act: () => change('phone', OLD, FIRST) };
    expect(await reset(LINKS[0], SECOND)).toEqual({ status: 400, code: 'invalid_token' });
    expect(await password()).toBe(FIRST);
    expect([devices(), told()]).toEqual([['s-phone'], ['password_change']]);
  });

  it('is not set twice through one link', async () => {
    after = { query: /from "password_resets"/i, act: () => reset(LINKS[0], FIRST) };
    expect(await reset(LINKS[0], SECOND)).toEqual({ status: 400, code: 'invalid_token' });
    expect(await password()).toBe(FIRST);
    expect(told()).toEqual(['password_reset']);
  });

  it('is not replaced by a change that was let in by the password before it', async () => {
    after = { query: /from "users"/i, act: () => reset(LINKS[0], FIRST) };
    expect(await change('phone', OLD, SECOND)).toEqual({ status: 400, code: 'invalid_credentials' });
    expect(await password()).toBe(FIRST);
    expect([devices(), told()]).toEqual([[], ['password_reset']]);
  });

  it.each(['auth', 'admin/auth'] as const)('leaves no sign-in (%s) that was let in by the password before it', async (to) => {
    db.exec(`UPDATE users SET role = 'super_admin'`);
    after = { query: /from "users"/i, act: () => reset(LINKS[0], FIRST) };
    expect(await signIn(to, OLD)).toEqual({ status: 401, code: 'invalid_credentials' });
    expect(devices()).toEqual([]);
    expect(await signIn(to, FIRST)).toEqual({ status: 200 });
    expect(devices()).toHaveLength(1);
  });

  it('is kept, with the account and all it has, from a deletion that was let in by the password before it', async () => {
    db.exec(`INSERT INTO users (id, email, nickname, password_hash) VALUES ('f', 'f@test.dev', 'f', 'x');
      INSERT INTO friendships (user_a, user_b, requester_id, status) VALUES ('f', 'me', 'me', 'accepted')`);
    after = { query: /from "users"/i, act: () => reset(LINKS[0], FIRST) };
    expect(await remove('phone', OLD)).toEqual({ status: 400, code: 'invalid_credentials' });
    const account = () => db.prepare(`SELECT status, email, nickname FROM users WHERE id = 'me'`).all()[0];
    expect(account()).toEqual({ status: 'active', email: 'me@test.dev', nickname: 'me' });
    expect(await password()).toBe(FIRST);
    const friends = () => db.prepare(`SELECT COUNT(*) AS n FROM friendships`).all()[0]!.n;
    expect([friends(), told()]).toEqual([1, ['password_reset']]);

    // With the password that counts, all of it goes.
    expect(await signIn('auth', FIRST)).toEqual({ status: 200 });
    await device('tablet');
    expect(await remove('tablet', FIRST)).toEqual({ status: 200 });
    expect(account()).toEqual({ status: 'deleted', email: 'deleted-me@deleted.invalid', nickname: 'deleted-me' });
    expect([friends(), devices(), told()]).toEqual([0, [], []]);
  });

  it('is not set through a link that ran out while it was being prepared', async () => {
    after = { query: /from "password_resets"/i, act: async () => db.exec('UPDATE password_resets SET expires_at = 1') };
    expect(await reset(LINKS[0], FIRST)).toEqual({ status: 400, code: 'invalid_token' });
    expect(await password()).toBe(OLD);
    expect([devices(), told()]).toEqual([['s-laptop', 's-phone'], []]);
  });
});
