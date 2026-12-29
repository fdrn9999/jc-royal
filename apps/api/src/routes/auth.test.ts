// A new password (routes/auth.ts): what it was asked with, a reset link or the current password, still holds when it is
// written, and nobody is let in by the one before it, nor the account deleted with it. D1 here stops one request between
// its read and its write for another to pass it. Then a withdrawal: what others read of the member's nickname goes with
// the account, and nothing else does.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { hashPassword, sha256, verifyPassword } from '../lib/crypto';
import { notices } from '../lib/notices';
import { settleReferral } from '../lib/referral';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../lib/test-sqlite';
import { tournamentNotice } from '../lib/tournament';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';
const OLD = 'OldPass123!';
const FIRST = 'FirstNew123!';
const SECOND = 'SecondNew123!';
const LINKS = ['link-one-', 'link-two-'].map((s) => s.padEnd(43, 'x')) as [string, string];

let db: SqliteDb;
let d1: D1Database;
/** Run once, right after the next query (or batch with one) the pattern matches was answered. */
let after: { query: RegExp; act: () => Promise<unknown> } | null;
/** The rooms asked to read D1 again, whether rooms answer at all, and the cards every lobby was sent (id: name). */
let reloaded: string[];
let silent: boolean;
let lobby: Record<string, string>;

/** The D1 a request sees: a drizzle select reads `raw`. */
function stoppable(inner: D1Database): D1Database {
  const answered = async (sql: string) => {
    const stop = after?.query.test(sql) ? after : null;
    if (stop) after = null;
    await stop?.act();
  };
  const of = (sql: string, s: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(s, {
      get(target, key) {
        if (key === 'bind') return (...params: unknown[]) => of(sql, target.bind(...params));
        if (key !== 'raw' && key !== 'all' && key !== 'first') return Reflect.get(target, key) as unknown;
        return async () => {
          const rows = await (target[key] as () => Promise<unknown>).call(target);
          await answered(sql);
          return rows;
        };
      },
    });
  return {
    ...inner,
    prepare: (sql: string) => of(sql, inner.prepare(sql)),
    batch: async (all: D1PreparedStatement[]) => {
      const rows = await inner.batch(all);
      await answered(all.map((s) => (s as unknown as { sql: string }).sql).join(';'));
      return rows;
    },
  } as D1Database;
}

function envNow(): Env {
  const hubOf = (took: (url: string, body: unknown) => void) => ({
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (url: string, init: RequestInit) => {
        took(url, init.body);
        return Response.json({ ok: true });
      },
    }),
  });
  const hub = hubOf(() => undefined);
  const rooms = hubOf((url) => {
    const [, id, action] = /internal\/(.+)\/(.+)$/.exec(url)!;
    if (action === 'reload') reloaded.push(id!);
    if (silent) throw new Error('the room does not answer');
  });
  const pages = hubOf((_, sent) => {
    const { event } = JSON.parse(sent as string) as { event?: { type: string; resourceId: string; payload: { name: string } } };
    if (event?.type === 'lobby.table.updated') lobby[event.resourceId] = event.payload.name;
  });
  return { DB: stoppable(d1), TABLES: rooms, PRESENCE: hub, REALTIME: pages, ADMIN_MONITOR: hub, ENVIRONMENT: 'test', ALLOWED_ORIGINS: ORIGIN, ADMIN_ORIGIN: ORIGIN, PBKDF2_ITERATIONS: '1000', INTERNAL_SECRET: 'test-secret' } as unknown as Env;
}

async function post(path: string, body: unknown, session?: string, method = 'POST'): Promise<{ status: number; code?: string }> {
  const later: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException: () => undefined, props: {} };
  const r = await worker.fetch(
    new Request(`${ORIGIN}/api${path}`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...(session ? { cookie: `${path.startsWith('/admin/') ? 'jc_asid' : 'jc_sid'}=${session}` } : {}) },
      body: JSON.stringify(body),
    }),
    envNow(),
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

async function device(token: string, user = 'me', kind = 'user') {
  const now = Date.now();
  db.prepare('INSERT INTO sessions (id, user_id, token_hash, kind, created_at, last_seen_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)').run(`s-${token}`, user, await sha256(token), kind, now, now + 60_000_000);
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
  reloaded = [];
  silent = false;
  lobby = {};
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

describe('a withdrawal', () => {
  const ROOM = '탈퇴한 회원의 방';

  const member = (id: string, nickname = id, locale = 'ko') =>
    db.prepare(`INSERT INTO users (id, email, nickname, password_hash, locale) VALUES (?1, ?1 || '@test.dev', ?2, 'x', ?3)`).run(id, nickname, locale);
  /** A table, last changed at 1. */
  const room = (id: string, name: string, { by = 'me', type = 'member', status = 'closed' } = {}) =>
    db
      .prepare(
        `INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, created_by, room_type, status, updated_at)
         VALUES (?1, ?2, 6, 5, 10, 100, 1000, ?3, ?4, ?5, 1)`,
      )
      .run(id, name, by, type, status);
  /** A private tournament of `host`'s from the site's template, running at its table, with an entrant who was told so. */
  async function cup(id: string, name: string, host: string, entrant: string) {
    const rules =
      'capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start';
    room(`sng-${id}`, name, { by: entrant, type: 'tournament' });
    db.prepare(
      `INSERT INTO tournaments (id, name, host_id, table_id, template_id, is_private, status, ${rules})
       SELECT ?1, ?2, ?3, 'sng-' || ?1, id, 1, 'running', ${rules} FROM tournament_templates WHERE id = 'sng-6-default'`,
    ).run(id, name, host);
    db.prepare(`INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at) VALUES (?1, ?2, 'playing', 1)`).run(id, entrant);
    await d1.batch([tournamentNotice(d1, { id, name }, 'started', ['playing'], `tn.status = 'running'`, 1)]);
  }
  const names = () => Object.fromEntries(db.prepare('SELECT id, name FROM tables').all().map((r) => [r.id, r.name]));

  it.each([
    // As a word of its own, in either case; not inside another word or number.
    { nickname: 'ace', gone: ['ace의 방', "ACE's table", '놀러와ace2', 'ace_room'], kept: ['Space race', '에이스'] },
    { nickname: '77', gone: ['77님의 방', 'room 77!', 'a77b'], kept: ['1977 club', '7-7'] },
    { nickname: 'a_b', gone: ['a_b 방'], kept: ['aXb 방', 'a b'] },
    // Hangul runs on without a space, so wherever it stands in a name the member chose.
    { nickname: '민준', gone: ['민준의 방', '김민준배'], kept: ['민 준'] },
    // The name the site proposes is the member's, whatever they were called then.
    { nickname: 'now', gone: ['was님의 방', "Was_it's room"], kept: ["Come to Bob's room", '우리 모두님의 방'] },
  ])('takes $nickname out of the names of their rooms', async ({ nickname, gone, kept }) => {
    db.prepare(`UPDATE users SET nickname = ?1 WHERE id = 'me'`).run(nickname);
    for (const name of [...gone, ...kept]) room(name, name);
    expect(await remove('phone', OLD)).toEqual({ status: 200 });
    expect(names()).toEqual(Object.fromEntries([...gone.map((n) => [n, ROOM]), ...kept.map((n) => [n, n])]));
  });

  it('does so for any number of rooms, in the language of the account', async () => {
    db.exec(`UPDATE users SET locale = 'en'`);
    for (let i = 0; i < 120; i++) room(`r${i}`, "me's room");
    expect(await remove('phone', OLD)).toEqual({ status: 200 });
    expect(new Set(Object.values(names()))).toEqual(new Set(["Withdrawn member's room"]));
  });

  it('leaves a tournament the name its template gave it', async () => {
    db.exec(`UPDATE users SET nickname = 'max'`);
    member('f');
    await cup('cup000000001', '6-max SNG', 'me', 'f');
    await cup('cup000000002', 'max 6', 'me', 'f');
    expect(await remove('phone', OLD)).toEqual({ status: 200 });
    expect(names()).toEqual({ 'sng-cup000000001': '6-max SNG', 'sng-cup000000002': ROOM });
  });

  it.each([false, true])('is seen by whoever is in one of the rooms, or looks at the lobby (rooms silent: %s)', async (none) => {
    silent = none;
    room('open', 'me님의 방', { status: 'open' });
    room('closing', '놀러와 me!', { status: 'closing' });
    room('closed', 'me님의 방');
    room('other', '홀덤 모임', { status: 'open' });
    expect(await remove('phone', OLD)).toEqual({ status: 200 });
    expect([...new Set(reloaded)].sort()).toEqual(['closing', 'open']);
    expect(lobby).toEqual({ open: ROOM, closing: ROOM });
    // Their time of the last change moves with it. A closed room shows it as the time it closed.
    expect(db.prepare('SELECT id FROM tables WHERE updated_at > 1 ORDER BY id').all().map((r) => r.id)).toEqual(['closing', 'open']);
  });

  describe('and what others read', () => {
    /** The member's nickname where others read it, and next to it the same words about somebody else. */
    beforeEach(async () => {
      member('f');
      member('g', 'g', 'en');
      member('x', 'me2');
      member('y');
      room('mine', 'me님의 방', { status: 'open' });
      room('theirs', 'me님의 방', { by: 'f', status: 'open' });
      room('site', 'me & friends', { type: 'official' });
      // Copies of a room's name: an invitation to it, its inbox item, a friend seen there. One is from before a change of name.
      const item = db.prepare(`INSERT INTO notifications (id, user_id, kind, key, actor_id, ref, params, created_at, updated_at, expires_at) VALUES (?1, 'g', ?2, ?1, ?3, ?4, ?5, 1, 1, 9e15)`);
      for (const [i, id] of ['mine', 'theirs'].entries()) {
        db.prepare(`INSERT INTO direct_messages (id, pair_key, sender_id, recipient_id, body, kind, table_id, seq) VALUES (?1, 'f:g', 'f', 'g', 'was님의 방', 'invite', ?1, ?2)`).run(id, i);
        item.run(`invite ${id}`, 'invite', 'f', id, '{"table":"me님의 방"}');
        item.run(`friend ${id}`, 'friend_table', 'f', id, '{"name":"me님의 방"}');
      }
      // Rewards told both ways, as they always were: the member came with f's code, as x did, and g with the member's.
      const paid = (id: string, to: string, side: 'referrer' | 'invitee', other: string, locale: 'ko' | 'en') => {
        const n = notices(locale).referralPaid(side, 1000, other);
        db.prepare(`INSERT INTO messages (id, user_id, category, title, body) VALUES (?1, ?2, 'system', ?3, ?4)`).run(id, to, n.title, n.body);
      };
      for (const [referrer, invitee] of [['f', 'me'], ['f', 'x'], ['f', 'y'], ['me', 'g'], ['x', 'f']]) {
        db.prepare(
          `INSERT INTO referrals (id, code, referrer_id, invitee_id, status, referrer_status, invitee_status, policy_version, referrer_amount, invitee_amount, min_hands, email_hash)
           VALUES (?1 || '-' || ?2, 'code', ?1, ?2, 'settled', 'paid', 'paid', 1, 1000, 1000, 0, ?2)`,
        ).run(referrer, invitee);
      }
      paid('f of me', 'f', 'referrer', 'me', 'ko');
      paid('f of x', 'f', 'referrer', 'me2', 'ko');
      // By its id, whatever the member was called then; so not one about y, who had that nickname before the member.
      paid('rf:f-me:referrer', 'f', 'referrer', 'was', 'ko');
      paid('rf:f-y:referrer', 'f', 'referrer', 'me', 'ko');
      paid('g of me', 'g', 'invitee', 'was', 'en');
      paid('f by x', 'f', 'invitee', 'me2', 'ko');
      paid('g of another', 'g', 'referrer', 'was', 'en');
      db.exec(`INSERT INTO messages (id, user_id, category, title, body, sender_id) VALUES ('typed', 'g', 'notice', 'Referral reward paid', 'You signed up with a referral code from ''our stand''.', 'x')`);
      await cup('cup000000001', "me's 'cup'", 'me', 'g');
      await cup('cup000000002', "me's 'cup'", 'f', 'g');
      // Only its host invites to one.
      item.run('cup mine', 'tournament_invite', 'me', 'cup000000001', `{"name":"me's 'cup'"}`);
      item.run('cup theirs', 'tournament_invite', 'f', 'cup000000002', `{"name":"me's 'cup'"}`);
    });

    const texts = () =>
      Object.fromEntries(
        db
          .prepare(
            `SELECT 'room ' || id AS place, name AS text FROM tables UNION ALL SELECT 'tournament ' || id, name FROM tournaments UNION ALL SELECT 'invitation ' || id, body FROM direct_messages
             UNION ALL SELECT id, params FROM notifications WHERE user_id <> 'me' UNION ALL SELECT id, body FROM messages`,
          )
          .all()
          .map((r) => [r.place, r.text]),
      );

    it('names them no more, and says the same about everybody else', async () => {
      const before = texts();
      expect(await remove('phone', OLD)).toEqual({ status: 200 });
      expect(texts()).toEqual({
        ...before,
        'room mine': ROOM,
        'invitation mine': ROOM,
        'invite mine': JSON.stringify({ table: ROOM }),
        'friend mine': JSON.stringify({ name: ROOM }),
        'f of me': notices('ko').referralPaid('referrer', 1000, null).body,
        'rf:f-me:referrer': notices('ko').referralPaid('referrer', 1000, null).body,
        'g of me': notices('en').referralPaid('invitee', 1000, null).body,
        'cup mine': undefined,
        'tournament cup000000001': ROOM,
        'room sng-cup000000001': ROOM,
        'tn:cup000000001:started:g': notices('en').tournamentStarted(ROOM).body,
      });
    });

    it('stays as it is when the deletion is refused', async () => {
      const before = texts();
      after = { query: /from "users"/i, act: () => reset(LINKS[0], FIRST) };
      expect(await remove('phone', OLD)).toEqual({ status: 400, code: 'invalid_credentials' });
      expect([texts(), reloaded, lobby]).toEqual([before, [], {}]);
    });
  });

  describe('while somebody else is at it', () => {
    const CUP = "me's cup";
    /** The withdrawal, as soon as the other request has read what `query` matches. */
    const withdrawAt = (query: RegExp) => {
      after = { query, act: async () => expect(await remove('phone', OLD)).toEqual({ status: 200 }) };
    };
    const all = (sql: string) => db.prepare(sql).all().map((r) => Object.values(r)[0]);
    const cupIs = () => db.prepare('SELECT name, status FROM tournaments').all()[0];
    const told = () => all(`SELECT body FROM messages WHERE category = 'system' ORDER BY user_id`);
    const friends = (a: string, b: string) => db.prepare(`INSERT INTO friendships (user_a, user_b, requester_id, status) VALUES (?1, ?2, ?1, 'accepted')`).run(a, b);

    beforeEach(async () => {
      member('f');
      member('g');
      await device('f-phone', 'f');
      member('op');
      db.exec(`UPDATE users SET role = 'super_admin' WHERE id = 'op'`);
      await device('console', 'op', 'admin');
      db.prepare(`UPDATE sessions SET reauth_at = ?1 WHERE user_id = 'op'`).run(Date.now());
      await cup('cup000000001', CUP, 'me', 'f');
      db.exec(`DELETE FROM messages`);
    });
    /** The same tournament before its start, with two entrants. */
    const registering = () =>
      db.exec(`UPDATE tournaments SET status = 'registering', table_id = NULL, min_players = 2, min_hands = 0, require_verified = 0, roster = 2;
        DELETE FROM tables;
        INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at) VALUES ('cup000000001', 'g', 'registered', 2);
        UPDATE tournament_entries SET status = 'registered'`);

    it('a tournament that starts is called by its new name, at its table and in the notices', async () => {
      registering();
      withdrawAt(/FROM tournament_entries e JOIN users u/);
      expect(await post('/tournaments/cup000000001/start', {}, 'laptop')).toEqual({ status: 200 });
      expect([cupIs(), names()]).toEqual([{ name: ROOM, status: 'running' }, { 'sng-cup000000001': ROOM }]);
      expect(told()).toEqual([notices('ko').tournamentStarted(ROOM).body, notices('ko').tournamentStarted(ROOM).body]);
    });

    it('a tournament its host was cancelling stays, and nobody is told', async () => {
      registering();
      withdrawAt(/t\.host_id AS hostId/);
      expect(await post('/tournaments/cup000000001/cancel', {}, 'laptop')).toEqual({ status: 409, code: 'tournament_state' });
      expect([cupIs(), told()]).toEqual([{ name: ROOM, status: 'registering' }, []]);
    });

    it.each(['cancel', 'abort'])('an operator who saw the old name looks again before the %s', async (action) => {
      if (action === 'cancel') registering();
      const { version, status } = db.prepare('SELECT version, status FROM tournaments').all()[0]!;
      withdrawAt(/ AS privateHost/);
      expect(await post(`/admin/tournaments/cup000000001/${action}`, { baseVersion: version, reason: 'called off', confirmName: CUP }, 'console')).toEqual({ status: 409, code: 'tournament_conflict' });
      expect([cupIs(), told()]).toEqual([{ name: ROOM, status }, []]);
    });

    it('a room an operator renamed meanwhile keeps that name, there and in the invitations', async () => {
      room('open', 'me님의 방', { status: 'open' });
      room('other', "me's room", { status: 'open' });
      db.exec(`INSERT INTO direct_messages (id, pair_key, sender_id, recipient_id, body, kind, table_id, seq) VALUES ('i', 'f:g', 'f', 'g', 'me님의 방', 'invite', 'open', 1)`);
      after = { query: /from "tables"/i, act: async () => db.exec(`UPDATE tables SET name = '목요 홀덤', updated_at = 2 WHERE id = 'open'`) };
      expect(await remove('phone', OLD)).toEqual({ status: 200 });
      expect(names()).toEqual({ open: '목요 홀덤', other: ROOM, 'sng-cup000000001': ROOM });
      expect(all('SELECT body FROM direct_messages')).toEqual(['목요 홀덤']);
      expect(reloaded).not.toContain('open');
    });

    /** What the site sends for a new room, and for the settings of one. */
    const NEW = { name: 'me님의 방', maxSeats: 6, bigBlind: 10, minBuyIn: 100, maxBuyIn: 1000, allowSpectators: true, isPrivate: false };
    const SETTINGS = { name: 'me님의 방', allowSpectators: false, isPrivate: false };
    const account = () => db.prepare(`SELECT status, nickname, avatar_url AS avatar FROM users WHERE id = 'me'`).all()[0];
    /** The other request, as soon as the withdrawal has read what the member named. */
    const meanwhile = (act: () => Promise<unknown>) => {
      after = { query: /^select .*from "tables"/i, act };
    };

    it.each([
      { what: 'opened', act: () => post('/rooms', NEW, 'laptop'), status: 201 },
      { what: 'renamed', act: () => post('/rooms/open', SETTINGS, 'laptop', 'PATCH'), status: 200 },
    ])('a room $what from another device goes without the name too', async ({ act, status }) => {
      room('open', '홀덤 모임', { status: 'open' });
      let other: unknown;
      meanwhile(async () => (other = await act()));
      expect([await remove('phone', OLD), other]).toEqual([{ status: 200 }, { status }]);
      expect(Object.values(names())).not.toContain('me님의 방');
      expect(Object.values(lobby)).toContain(ROOM);
    });

    it('so does a private tournament opened from another device', async () => {
      db.exec(`UPDATE tournaments SET status = 'finished'; UPDATE tournament_templates SET min_hands = 0, require_verified = 0`);
      let other: unknown;
      meanwhile(async () => (other = await post('/tournaments/private', { templateId: 'sng-6-default', name: 'me & friends' }, 'laptop')));
      expect([await remove('phone', OLD), other]).toEqual([{ status: 200 }, { status: 201 }]);
      expect(all('SELECT name FROM tournaments')).toEqual([ROOM, ROOM]);
    });

    it('a nickname changed on another device is the one that goes', async () => {
      room('open', 'nova 모임', { status: 'open' });
      meanwhile(() => post('/auth/me', { nickname: 'nova' }, 'laptop', 'PATCH'));
      expect(await remove('phone', OLD)).toEqual({ status: 200 });
      expect(names().open).toBe(ROOM);
    });

    it('is refused, and changes nothing, while the rooms change each time they are read', async () => {
      let read = 0;
      const again = () => meanwhile(async () => {
        room(`r${++read}`, 'me님의 방', { status: 'open' });
        again();
      });
      again();
      expect(await remove('phone', OLD)).toEqual({ status: 409, code: 'account_conflict' });
      after = null;
      expect(read).toBe(3);
      expect([account(), devices(), reloaded, lobby]).toEqual([{ status: 'active', nickname: 'me', avatar: null }, ['s-laptop', 's-phone'], [], {}]);
      expect(names()).toEqual({ r1: 'me님의 방', r2: 'me님의 방', r3: 'me님의 방', 'sng-cup000000001': CUP });
      expect(await remove('phone', OLD)).toEqual({ status: 200 });
      expect(new Set(Object.values(names()))).toEqual(new Set([ROOM]));
    });

    it('a password changed after the rooms were read keeps the account', async () => {
      meanwhile(() => reset(LINKS[0], FIRST));
      expect(await remove('phone', OLD)).toEqual({ status: 400, code: 'invalid_credentials' });
      expect([account(), cupIs()]).toEqual([{ status: 'active', nickname: 'me', avatar: null }, { name: CUP, status: 'running' }]);
    });

    it('a second withdrawal at the same time renames nothing any more', async () => {
      room('open', 'me님의 방', { status: 'open' });
      meanwhile(async () => {
        expect(await remove('laptop', OLD)).toEqual({ status: 200 });
        db.exec(`UPDATE tables SET name = '목요 홀덤' WHERE id = 'open'`);
      });
      expect(await remove('phone', OLD)).toEqual({ status: 400, code: 'invalid_credentials' });
      expect(names()).toEqual({ open: '목요 홀덤', 'sng-cup000000001': ROOM });
    });

    it('settings of a room saved from another device do not bring its name back', async () => {
      room('open', 'me님의 방', { status: 'open' });
      withdrawAt(/from "tables"/);
      expect(await post('/rooms/open', SETTINGS, 'laptop', 'PATCH')).toEqual({ status: 404, code: 'not_found' });
      expect(names().open).toBe(ROOM);
      expect([reloaded, lobby]).toEqual([['open'], { open: ROOM }]);
    });

    it('settings of a room that closed meanwhile are not saved', async () => {
      room('open', '홀덤 모임', { status: 'open' });
      after = { query: /from "tables"/, act: async () => db.exec(`UPDATE tables SET status = 'closed' WHERE id = 'open'`) };
      expect(await post('/rooms/open', SETTINGS, 'laptop', 'PATCH')).toEqual({ status: 404, code: 'not_found' });
      expect([names().open, reloaded, lobby]).toEqual(['홀덤 모임', [], {}]);
    });

    it('nothing new is opened in their name', async () => {
      db.exec(`UPDATE tournaments SET status = 'finished'; UPDATE tournament_templates SET min_hands = 0, require_verified = 0`);
      withdrawAt(/INTO rate_limits/);
      expect(await post('/rooms', NEW, 'laptop')).toEqual({ status: 401, code: 'unauthorized' });
      expect(names()).toEqual({ 'sng-cup000000001': ROOM });
    });

    it('nor a private tournament', async () => {
      db.exec(`UPDATE tournaments SET status = 'finished'; UPDATE tournament_templates SET min_hands = 0, require_verified = 0`);
      withdrawAt(/FROM tournament_templates WHERE id/);
      expect(await post('/tournaments/private', { templateId: 'sng-6-default', name: CUP }, 'laptop')).toEqual({ status: 403, code: 'tournament_ineligible' });
      expect(all('SELECT name FROM tournaments')).toEqual([ROOM]);
    });

    it('a profile saved from another device does not come back', async () => {
      withdrawAt(/from "users"/);
      expect(await post('/auth/me', { nickname: 'nova', avatarUrl: 'https://img.test/me.png' }, 'laptop', 'PATCH')).toEqual({ status: 401, code: 'unauthorized' });
      expect(account()).toEqual({ status: 'deleted', nickname: 'deleted-me', avatar: null });
    });

    it('an invitation to the room says what the room is called when it is sent', async () => {
      room('open', 'me님의 방', { status: 'open' });
      friends('f', 'g');
      withdrawAt(/SELECT id, name FROM tables/);
      expect(await post('/friends/g/invite', { tableId: 'open' }, 'f-phone')).toEqual({ status: 201 });
      expect(all('SELECT body FROM direct_messages')).toEqual([ROOM]);
      expect(all(`SELECT params FROM notifications WHERE user_id = 'g'`)).toEqual([JSON.stringify({ table: ROOM })]);
    });

    it.each([
      { side: 'referrer', to: 'f', referrer: 'f', invitee: 'me', query: /SET referrer_status = 'paid'/ },
      { side: 'invitee', to: 'g', referrer: 'me', invitee: 'g', query: /SELECT u\.id, u\.nickname, u\.status, u\.locale FROM referrals/ },
    ] as const)('a reward paid to the $side is told without the name', async ({ side, to, referrer, invitee, query }) => {
      db.exec('UPDATE referral_policies SET enabled = 1');
      db.prepare(
        `INSERT INTO referrals (id, code, referrer_id, invitee_id, status, referrer_status, invitee_status, policy_version, referrer_amount, invitee_amount, min_hands, email_hash)
          VALUES ('r', 'code', ?1, ?2, 'pending', 'pending', 'pending', 1, 1000, 1000, 0, 'hash')`,
      ).run(referrer, invitee);
      withdrawAt(query);
      expect((await settleReferral(envNow(), 'r')).paid[side]).toBe(1000);
      expect(db.prepare('SELECT body FROM messages WHERE user_id = ?1').all(to)).toEqual([{ body: notices('ko').referralPaid(side, 1000, null).body }]);
    });
  });
});
