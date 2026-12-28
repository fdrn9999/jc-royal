// Signing in as an account's owner, a stranger who knows its address and the console's operator meet it (routes/auth.ts,
// routes/admin-auth.ts): whom a limit keeps out, what a limit per IP counts as one place, and that neither the time an
// answer takes nor the check of the bootstrap token gives anything away.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { hashPassword, sha256 } from '../lib/crypto';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../lib/test-sqlite';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';
const RIGHT = 'RightPass123!';
const WRONG = 'WrongPass123!';
const OWNER = '198.51.100.7';
const STRANGER = '203.0.113.200';
const SITE = '/api/auth/login';
const CONSOLE = '/api/admin/auth/login';

let db: SqliteDb;
/** Work the api left for after its answers. */
let later: Promise<unknown>[];
/** A write the pattern matches waits for `until`. */
let held: { query: RegExp; until: Promise<void> } | null;

/** The D1 a request sees: a drizzle insert is a `run`. */
function holding(inner: D1Database): D1Database {
  const of = (sql: string, s: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(s, {
      get(target, key) {
        if (key === 'bind') return (...params: unknown[]) => of(sql, target.bind(...params));
        if (key !== 'run') return Reflect.get(target, key) as unknown;
        return async () => {
          if (held?.query.test(sql)) await held.until;
          return target.run();
        };
      },
    });
  return { ...inner, prepare: (sql: string) => of(sql, inner.prepare(sql)) } as D1Database;
}

interface Sent {
  ip?: string;
  body?: unknown;
  headers?: Record<string, string>;
  env?: Record<string, string | undefined>;
}

async function send(method: 'GET' | 'POST', path: string, { ip = OWNER, body, headers, env }: Sent = {}): Promise<{ status: number; code?: string }> {
  const hub = { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({ ok: true }) }) };
  const bindings = { DB: holding(d1Of(db)), TABLES: hub, PRESENCE: hub, REALTIME: hub, ADMIN_MONITOR: hub, ENVIRONMENT: 'test', ALLOWED_ORIGINS: ORIGIN, ADMIN_ORIGIN: ORIGIN, PBKDF2_ITERATIONS: '1000', INTERNAL_SECRET: 'test-secret', ...env };
  const ctx = { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException: () => undefined, props: {} };
  const r = await worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { origin: ORIGIN, 'cf-connecting-ip': ip, ...headers, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
    }),
    bindings as unknown as Env,
    ctx as unknown as ExecutionContext,
  );
  const code = ((await r.json()) as { error?: { code: string } }).error?.code;
  return code ? { status: r.status, code } : { status: r.status };
}

const signIn = (to: string, password: string, { email = 'me@test.dev', ...sent }: Sent & { email?: string } = {}) => send('POST', to, { ...sent, body: { email, password } });

const REFUSED = { status: 401, code: 'invalid_credentials' };
const LIMITED = { status: 429, code: 'rate_limited' };

beforeEach(async () => {
  // The clock stands still, so no window ends in the middle of a test.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 9, 20, 3, 1) });
  db = migratedDb();
  later = [];
  held = null;
  db.prepare(`INSERT INTO users (id, email, nickname, role, password_hash) VALUES ('me', 'me@test.dev', 'me', 'super_admin', ?1)`).run(await hashPassword(RIGHT, 1000));
});
afterEach(async () => {
  await Promise.all(later);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('wrong passwords', () => {
  // `each`: the tries one network has at one address in 15 minutes. `all`: those of every network together.
  const ROUTES = [
    { on: 'the site', to: SITE, each: 10, all: 100 },
    { on: 'the console', to: CONSOLE, each: 5, all: 50 },
  ];

  it.each(ROUTES)('of a stranger do not keep the owner out of $on', async ({ to, each }) => {
    for (let i = 0; i < each; i++) expect(await signIn(to, WRONG, { ip: STRANGER })).toEqual(REFUSED);
    // Out of tries, the stranger is refused with the right password too: nothing tells that it is the right one.
    expect(await signIn(to, WRONG, { ip: STRANGER })).toEqual(LIMITED);
    expect(await signIn(to, RIGHT, { ip: STRANGER })).toEqual(LIMITED);
    expect(await signIn(to, RIGHT)).toEqual({ status: 200 });
  });

  it.each(ROUTES)('from many networks end at $all for one address on $on', async ({ to, each, all }) => {
    /** How many of the tries a network sends, more than it has, get as far as the password. */
    const checked = async (network: number) => {
      let n = 0;
      for (let i = 0; i < each + 10; i++) if ((await signIn(to, WRONG, { ip: `203.0.113.${network}` })).status === 401) n++;
      return n;
    };
    // What a network sends beyond its own tries counts against nobody: short of ten networks, the owner still gets in.
    const networks = all / each;
    for (let n = 1; n < networks; n++) expect(await checked(n)).toBe(each);
    expect(await signIn(to, RIGHT)).toEqual({ status: 200 });
    // The last one has what is left (the owner's own sign-in counts), and then the right password is refused from everywhere.
    expect(await checked(networks)).toBe(each - 1);
    expect(await signIn(to, RIGHT)).toEqual(LIMITED);
    // The accounts beside it are not touched, and the 15 minutes end.
    expect(await signIn(to, WRONG, { email: 'other@test.dev' })).toEqual(REFUSED);
    vi.setSystemTime(Date.now() + 15 * 60_000);
    expect(await signIn(to, RIGHT)).toEqual({ status: 200 });
  });

  it.each(ROUTES)('are counted per line on $on: a /48 as one, an IPv4 address written as IPv6 as itself', async ({ to, each, all }) => {
    // One IPv6 line has up to a /48. Ten of its /64 networks could reach the limit on the address, if each had its own tries.
    let checked = 0;
    for (let i = 0; i < all; i++) if ((await signIn(to, WRONG, { ip: `2001:db8:1:${i % 10}::1` })).status === 401) checked++;
    expect(checked).toBe(each);
    expect(await signIn(to, RIGHT, { ip: '2001:db8:2::1' })).toEqual({ status: 200 });
    // Read as IPv6, every IPv4 address would be in one network, and the stranger's tries would be the owner's as well.
    for (let i = 0; i < each; i++) expect(await signIn(to, WRONG, { ip: `::ffff:${STRANGER}` })).toEqual(REFUSED);
    expect(await signIn(to, RIGHT, { ip: `::ffff:${OWNER}` })).toEqual({ status: 200 });
    expect(await signIn(to, RIGHT, { ip: STRANGER })).toEqual(LIMITED);
  });
});

describe('a limit per IP', () => {
  const TOKEN = 'a-reset-link-nobody-was-sent';
  const socket = (kind: 'jc_sid' | 'jc_asid') => ({ upgrade: 'websocket', cookie: `${kind}=m0` });
  /** Whoever sends try `i`: the codes are limited per member as well (10), so four members share the tries. */
  const member = (i: number) => ({ cookie: `jc_sid=m${i % 4}` });

  const LIMITS: { of: string; limit: number; ask: (i: number, ip: string) => Promise<{ status: number; code?: string }> }[] = [
    { of: 'sign-ins on the site', limit: 30, ask: (i, ip) => signIn(SITE, WRONG, { ip, email: `n${i}@test.dev` }) },
    { of: 'sign-ins on the console', limit: 20, ask: (i, ip) => signIn(CONSOLE, WRONG, { ip, email: `n${i}@test.dev` }) },
    { of: 'bootstrap tokens', limit: 5, ask: (_, ip) => send('POST', '/api/admin/auth/bootstrap', { ip }) },
    { of: 'sign-up codes asked for', limit: 20, ask: (i, ip) => send('POST', '/api/auth/email-verification/request', { ip, body: { email: `n${i}@test.dev` } }) },
    { of: 'sign-up codes tried', limit: 60, ask: (_, ip) => send('POST', '/api/auth/email-verification/confirm', { ip, body: { email: 'n@test.dev', code: '000000' } }) },
    { of: 'sign-ups', limit: 10, ask: (_, ip) => send('POST', '/api/auth/register', { ip }) },
    { of: 'nicknames checked', limit: 60, ask: (_, ip) => send('GET', '/api/auth/nickname-available?nickname=me', { ip }) },
    { of: 'referral codes checked', limit: 30, ask: (_, ip) => send('GET', '/api/auth/referral/JC7K4P2', { ip }) },
    { of: 'reset mails', limit: 5, ask: (i, ip) => send('POST', '/api/auth/password-reset/request', { ip, body: { email: `n${i}@test.dev` } }) },
    { of: 'reset links tried', limit: 10, ask: (_, ip) => send('POST', '/api/auth/password-reset/confirm', { ip, body: { token: TOKEN, newPassword: RIGHT } }) },
    { of: 'join codes of tables', limit: 30, ask: (i, ip) => send('POST', '/api/tables/none/access', { ip, headers: member(i), body: { code: 'guess' } }) },
    { of: 'join codes of tournaments', limit: 30, ask: (i, ip) => send('POST', '/api/tournaments/join', { ip, headers: member(i), body: { code: 'guess' } }) },
    { of: 'table sockets', limit: 60, ask: (_, ip) => send('GET', '/ws/tables/none', { ip, headers: socket('jc_sid') }) },
    { of: 'realtime sockets', limit: 30, ask: (_, ip) => send('GET', '/ws/realtime', { ip, headers: socket('jc_sid') }) },
    { of: 'control center sockets', limit: 30, ask: (_, ip) => send('GET', '/ws/admin/monitor', { ip, headers: socket('jc_asid') }) },
  ];

  beforeEach(async () => {
    const now = Date.now();
    const session = async (kind: 'user' | 'admin', user: string) =>
      db.prepare('INSERT INTO sessions (id, user_id, token_hash, kind, created_at, last_seen_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)').run(`${kind}-${user}`, user, `${await sha256(user)}`, kind, now, now + 60_000_000);
    for (const id of ['m0', 'm1', 'm2', 'm3']) {
      db.prepare(`INSERT INTO users (id, email, nickname, role, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, 'super_admin', 'x')`).run(id);
      await session('user', id);
    }
  });

  it.each(LIMITS)('($of) counts the addresses of one IPv6 network as one', async ({ of, limit, ask }) => {
    if (of === 'control center sockets') db.exec(`UPDATE sessions SET kind = 'admin' WHERE user_id = 'm0'`);
    // A device picks its addresses in its network itself: here a new one for every request.
    const from = (network: number, device: number) => `2001:db8:0:${network}:${(device + 1).toString(16)}::1`;
    const answers = new Set<number>();
    for (let i = 0; i < limit; i++) answers.add((await ask(i, from(1, i))).status);
    expect([...answers]).not.toContain(429);
    expect(await ask(limit, from(1, limit))).toEqual(LIMITED);
    expect((await ask(limit + 1, from(2, 0))).status).not.toBe(429);
  });

  it('leaves the whole address where one is recorded', async () => {
    const ip = '2001:db8:0:1:aaaa:bbbb:cccc:dddd';
    for (const to of [SITE, CONSOLE]) expect(await signIn(to, RIGHT, { ip })).toEqual({ status: 200 });
    expect(await signIn(CONSOLE, WRONG, { ip })).toEqual(REFUSED);
    await Promise.all(later);
    expect(db.prepare(`SELECT kind, ip FROM sessions WHERE user_id = 'me' ORDER BY kind`).all()).toEqual([{ kind: 'admin', ip }, { kind: 'user', ip }]);
    expect(db.prepare('SELECT action, ip FROM admin_audit_log ORDER BY action').all()).toEqual([{ action: 'admin.login', ip }, { action: 'admin.login.failed', ip }]);
  });
});

describe('an address nobody signed up with', () => {
  /** The rounds a refused sign-in asked of PBKDF2, which are nearly all of its time (a clock would not give the same twice). */
  async function rounds(to: string, email: string, iterations: number) {
    const asked = vi.spyOn(crypto.subtle, 'deriveBits');
    expect(await signIn(to, WRONG, { email, env: { PBKDF2_ITERATIONS: String(iterations) } })).toEqual(REFUSED);
    const n = asked.mock.calls.map(([how]) => (how as { iterations: number }).iterations);
    asked.mockRestore();
    return n;
  }

  it.each([
    { on: 'the site', to: SITE, iterations: 1000 },
    { on: 'the site', to: SITE, iterations: 2500 },
    { on: 'the console', to: CONSOLE, iterations: 1000 },
    { on: 'the console', to: CONSOLE, iterations: 2500 },
  ])('is refused on $on after the $iterations rounds a member’s takes', async ({ to, iterations }) => {
    db.prepare(`UPDATE users SET password_hash = ?1 WHERE id = 'me'`).run(await hashPassword(RIGHT, iterations));
    db.exec(`INSERT INTO users (id, email, nickname, is_bot, password_hash) VALUES ('b', 'bot-b@bots.invalid', 'Bot-B', 1, 'bot:no-sign-in')`);
    expect(await rounds(to, 'me@test.dev', iterations)).toEqual([iterations]);
    expect(await rounds(to, 'nobody@test.dev', iterations)).toEqual([iterations]);
    // A table bot's account has no password to check.
    expect(await rounds(to, 'bot-b@bots.invalid', iterations)).toEqual([iterations]);
  });

  it('is not told from a member’s by the wait for the audit log, which has the member’s failed sign-in all the same', async () => {
    let release = () => {};
    held = { query: /insert into "admin_audit_log"/i, until: new Promise((done) => (release = done)) };
    const answer = signIn(CONSOLE, WRONG, { ip: STRANGER });
    const first = await Promise.race([answer, new Promise((late) => setTimeout(late, 1000, 'no answer before the row is written'))]);
    release();
    expect(first).toEqual(REFUSED);
    await Promise.all(later);
    expect(db.prepare('SELECT actor_id, action, target_id, outcome, ip FROM admin_audit_log').all()).toEqual([
      { actor_id: 'me', action: 'admin.login.failed', target_id: 'me', outcome: 'failed', ip: STRANGER },
    ]);
  });
});

describe('the bootstrap token', () => {
  const TOKEN = 'the-token-of-this-deployment';
  const role = () => db.prepare(`SELECT role FROM users WHERE id = 'me'`).all()[0]!.role;
  let tries = 0;
  const bootstrap = (token: string, configured?: string) => send('POST', '/api/admin/auth/bootstrap', { ip: `203.0.113.${++tries}`, body: { token, email: 'me@test.dev' }, env: { ADMIN_BOOTSTRAP_TOKEN: configured } });

  beforeEach(() => db.exec(`UPDATE users SET role = 'user'`));

  it('is compared as a whole, wherever a wrong one differs and however long it is', async () => {
    const digests = vi.spyOn(crypto.subtle, 'digest');
    for (const wrong of [`X${TOKEN.slice(1)}`, `${TOKEN.slice(0, -1)}X`, TOKEN.slice(0, -1), `${TOKEN}X`]) {
      digests.mockClear();
      expect(await bootstrap(wrong, TOKEN), wrong).toEqual({ status: 403, code: 'forbidden' });
      // The same steps for each of them: both tokens are digested, and the digests (one length) are what is compared.
      expect(digests.mock.calls.length, wrong).toBe(2);
    }
    expect(role()).toBe('user');
    expect(await bootstrap(TOKEN, TOKEN)).toEqual({ status: 200 });
    expect(role()).toBe('super_admin');
  });

  it('opens nothing where none, or one too short to be a secret, is configured', async () => {
    for (const configured of [undefined, '', 'short']) expect(await bootstrap(TOKEN, configured)).toEqual({ status: 403, code: 'forbidden' });
    // Whoever guesses the short one cannot send it.
    expect(await bootstrap('short', 'short')).toEqual({ status: 400, code: 'bad_request' });
    expect(role()).toBe('user');
  });
});
