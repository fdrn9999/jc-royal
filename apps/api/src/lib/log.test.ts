// What the server's log says of a failure (lib/log.ts): where and why, never a value a statement or a mail was given.
import { schema } from '@jc/db';
import { drizzle } from 'drizzle-orm/d1';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { errorText } from './log';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from './test-sqlite';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';
const IP = '198.51.100.7';
const EMAIL = 'ann@mail.test';
const PASSWORD = 'correct horse 9';

let db: SqliteDb;
let logged: unknown[][];
beforeEach(() => {
  db = migratedDb();
  logged = [];
  for (const level of ['error', 'warn'] as const) vi.spyOn(console, level).mockImplementation((...line: unknown[]) => void logged.push(line));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Everything the log keeps of a value: an error is written with its stack, its cause and its own fields. */
const shown = (x: unknown): string => (x instanceof Error ? [x.stack, JSON.stringify(x), shown(x.cause)].join('\n') : typeof x === 'string' ? x : JSON.stringify(x) ?? '');
const log = () => logged.map((line) => line.map(shown).join(' ')).join('\n');

async function send(method: string, path: string, body?: unknown, more: Record<string, unknown> = {}): Promise<number> {
  const later: Promise<unknown>[] = [];
  const hub = { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({ ok: true }) }) };
  const bindings = { DB: d1Of(db), TABLES: hub, PRESENCE: hub, REALTIME: hub, ADMIN_MONITOR: hub, ENVIRONMENT: 'test', ALLOWED_ORIGINS: ORIGIN, ADMIN_ORIGIN: ORIGIN, PBKDF2_ITERATIONS: '1000', INTERNAL_SECRET: 'test-secret', ...more };
  const r = await worker.fetch(
    new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': IP }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    bindings as unknown as Env,
    { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext,
  );
  await Promise.all(later);
  return r.status;
}

describe('errorText', () => {
  it('says why a query failed and which one, without its values', async () => {
    const row = { id: 'ann', email: EMAIL, nickname: 'ann', passwordHash: 'pbkdf2$1$c2FsdA$aGFzaA' };
    const users = drizzle(d1Of(db), { schema }).insert(schema.users);
    await users.values(row);
    const e: unknown = await users.values({ ...row, id: 'ann-2', nickname: 'ann-2' }).catch((x: unknown) => x);
    expect(shown(e)).toContain(EMAIL);
    const text = errorText(e);
    expect(text).toContain('UNIQUE constraint failed: users.email');
    expect(text).toContain('(insert users)');
    for (const value of [EMAIL, 'ann-2', row.passwordHash]) expect(text).not.toContain(value);
    expect(text).not.toContain('\n');
  });

  it("keeps another error's class and message", () => {
    expect(errorText(new TypeError('x is not a function'))).toBe('TypeError: x is not a function');
    expect(errorText('closed')).toBe('closed');
  });

  it('leaves out the value the driver refused', () => {
    expect(errorText(new Error("D1_TYPE_ERROR: Type 'bigint' not supported for value '4821'"))).toBe("Error: D1_TYPE_ERROR: Type 'bigint' not supported");
  });
});

describe('the log of a request that failed', () => {
  it('names the route and the cause, not what was sent', async () => {
    db.exec('ALTER TABLE users RENAME TO users_away');
    expect(await send('POST', '/api/auth/login', { email: EMAIL, password: PASSWORD })).toBe(500);
    expect(log()).toMatch(/unhandled POST \/api\/auth\/login .*no such table: (main\.)?users/);
    for (const value of [EMAIL, PASSWORD, IP]) expect(log()).not.toContain(value);
  });

  it('names the declared route, not the path that was asked', async () => {
    const code = 'JCQ7M2XPA';
    db.exec('ALTER TABLE referral_codes RENAME TO referral_codes_away');
    expect(await send('GET', `/api/auth/referral/${code}`)).toBe(500);
    expect(log()).toMatch(/unhandled GET \/api\/auth\/referral\/:code .*no such table: (main\.)?referral_codes/);
    expect(log()).not.toContain(code);
  });

  it('says that a record was not written, not what it held', async () => {
    db.prepare(`INSERT INTO users (id, email, nickname, password_hash, role) VALUES ('ann', ?1, 'ann', '!', 'admin')`).run(EMAIL);
    db.exec(`CREATE TRIGGER no_record BEFORE INSERT ON admin_audit_log BEGIN SELECT RAISE(ABORT, 'no record'); END`);
    expect(await send('POST', '/api/admin/auth/login', { email: EMAIL, password: PASSWORD })).toBe(401);
    expect(log()).toMatch(/failed login not audited .*no record.*\(insert admin_audit_log\)/);
    expect(log()).not.toContain(IP);
  });

  it("says how the mail provider refused, not the message's address", async () => {
    vi.stubGlobal('fetch', async () => Response.json({ statusCode: 422, name: 'validation_error', message: `Invalid \`to\` field: ${EMAIL}` }, { status: 422 }));
    const mail = { RESEND_API_KEY: 'key', MAIL_FROM: 'JC <no-reply@jc.test>', APP_ORIGIN: ORIGIN };
    expect(await send('POST', '/api/auth/email-verification/request', { email: EMAIL, locale: 'en' }, mail)).toBe(502);
    expect(log()).toMatch(/verification mail failed .*resend 422 validation_error/);
    expect(log()).not.toContain(EMAIL);
  });
});
