// An administrator's change and its record (lib/audit.ts): both are there or neither is, the record says what was done to
// whom, and of two super admins acting on each other at the same moment one stays.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { sha256 } from '../lib/crypto';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../lib/test-sqlite';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';
const NOW = Date.UTC(2026, 9, 20, 3, 1);
const IP = '198.51.100.7';

let db: SqliteDb;
/** Work the api left for after its answers. */
let later: Promise<unknown>[];
/** A batch that holds a statement the pattern matches waits until `expected` of them have come. */
let meeting: { query: RegExp; expected: number; open: () => void; all: Promise<void> } | null;

function meetAt(query: RegExp, expected: number) {
  let open = () => {};
  const all = new Promise<void>((resolve) => (open = resolve));
  meeting = { query, expected, open, all };
}

function meetingD1(inner: D1Database): D1Database {
  return {
    ...inner,
    prepare: (sql: string) => inner.prepare(sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      if (meeting && stmts.some((s) => meeting!.query.test((s as unknown as { sql: string }).sql))) {
        if (--meeting.expected === 0) meeting.open();
        await meeting.all;
      }
      return inner.batch(stmts);
    },
  } as D1Database;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function send(method: string, path: string, body?: unknown, as = 'root', env: Partial<Env> = {}): Promise<{ status: number; json: Json }> {
  const hub = { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({ ok: true }) }) };
  const bindings = { DB: meetingD1(d1Of(db)), TABLES: hub, PRESENCE: hub, REALTIME: hub, ADMIN_MONITOR: hub, ENVIRONMENT: 'test', ALLOWED_ORIGINS: ORIGIN, ADMIN_ORIGIN: ORIGIN, PBKDF2_ITERATIONS: '1000', INTERNAL_SECRET: 'test-secret', ...env };
  const ctx = { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException: () => undefined, props: {} };
  const r = await worker.fetch(
    new Request(`${ORIGIN}/api/admin${path}`, {
      method,
      headers: { origin: ORIGIN, 'cf-connecting-ip': IP, cookie: `jc_asid=${as}-token`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    bindings as unknown as Env,
    ctx as unknown as ExecutionContext,
  );
  const json: Json = await r.json();
  await Promise.all(later);
  return { status: r.status, json };
}

interface Row {
  actor_id: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail: string | null;
  ip: string | null;
}
const records = (outcome: 'ok' | 'failed') =>
  (db.prepare(`SELECT actor_id, action, target_type, target_id, detail, ip FROM admin_audit_log WHERE outcome = ?1 ORDER BY rowid`).all(outcome) as unknown as Row[]).map((r) => ({
    by: r.actor_id,
    action: r.action,
    target: r.target_type === null ? null : [r.target_type, r.target_id],
    detail: r.detail === null ? null : (JSON.parse(r.detail) as unknown),
    ip: r.ip,
  }));

/** Everything stored but the records themselves and the counters every request moves. */
function stored(): Record<string, unknown[]> {
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('admin_audit_log', 'rate_limits', 'ops_metrics')`).all() as unknown as { name: string }[];
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
}

const NO_RECORD = `CREATE TRIGGER no_record BEFORE INSERT ON admin_audit_log WHEN NEW.outcome = 'ok' BEGIN SELECT RAISE(ABORT, 'no record'); END`;
const REASON = 'as agreed by the team';
const STRUCTURE = {
  name: 'Evening SNG',
  capacity: 6,
  minPlayers: 2,
  startStack: 1000,
  levels: [
    { sb: 10, bb: 20 },
    { sb: 20, bb: 40 },
  ],
  levelMinutes: 5,
  turnSeconds: 20,
  timeBank: { enabled: false, initialMs: 0, maxMs: 30_000, unitMs: 10_000, refillHands: 10, refillMs: 0 },
  minHands: 0,
  requireVerified: false,
  autoStart: true,
};
const TABLE = { name: 'Main', maxSeats: 6, smallBlind: 5, bigBlind: 10, minBuyIn: 200, maxBuyIn: 1000 };
const REFILL = { enabled: true, below: 1000, amount: 5000, cooldownMs: 3_600_000 };
const REFERRAL = { enabled: true, referrerAmount: 500, inviteeAmount: 500, dailyCap: 5, totalCap: 50, minHands: 10, burstLimit: 5 };

const run = (sql: string) => db.exec(sql);
const seedPost = () => run(`INSERT INTO posts (id, author_id, title, body, is_notice) VALUES ('p1', 'ann', 'Hello', 'text', 0), ('n1', 'root', 'Old title', 'text', 1)`);
const seedTemplate = () =>
  run(`INSERT INTO tournament_templates (id, name, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, version)
       VALUES ('tpl1', 'Morning SNG', 6, 2, 1000, '[{"sb":10,"bb":20},{"sb":20,"bb":40}]', 300000, 20, 0, 0, 30000, 10000, 10, 0, 0, 3)`);
const seedNotice = () => run(`INSERT INTO service_notices (id, kind, title_ko, title_en, starts_at, created_by) VALUES ('s1', 'general', '공지', 'Notice', ${NOW - 1000}, 'root')`);
const seedRefill = (paused: 0 | 1) => run(`INSERT INTO refill_policies (version, enabled, paused, below, amount, cooldown_ms, change) VALUES (4, 1, ${paused}, 500, 5000, 3600000, 'policy')`);
const seedReferral = (paused: 0 | 1) =>
  run(`INSERT INTO referral_policies (version, enabled, paused, referrer_amount, invitee_amount, daily_cap, total_cap, min_hands, burst_limit, change) VALUES (4, 1, ${paused}, 100, 100, 5, 50, 10, 5, 'policy')`);
const seedSettings = () => run(`INSERT INTO user_settings (user_id, prefs, fav, rev, epoch) VALUES ('ann', '{}', '{"t1":[1,1,1]}', 7, 2)`);

interface Case {
  action: string;
  method: string;
  path: string;
  body?: Json;
  seed?: () => void;
  /** What the record names and says, given the answer. */
  target: (json: Json) => [string, unknown] | null;
  detail: (json: Json) => unknown;
}
const ann = () => ['user', 'ann'] as [string, unknown];
const template = () => ['tournament_template', 'tpl1'] as [string, unknown];
const notice = () => ['notice', 's1'] as [string, unknown];

const CASES: Case[] = [
  { action: 'note.create', method: 'POST', path: '/users/ann/notes', body: { body: 'watch this one' }, target: ann, detail: (a) => ({ noteId: a.id, length: 14 }) },
  {
    action: 'note.delete',
    method: 'DELETE',
    path: '/users/ann/notes/note1',
    seed: () => run(`INSERT INTO admin_notes (id, user_id, author_id, body, created_at) VALUES ('note1', 'ann', 'plain', 'text', 1000)`),
    target: ann,
    detail: () => ({ noteId: 'note1', authorId: 'plain', createdAt: 1000 }),
  },
  { action: 'user.suspend', method: 'POST', path: '/users/ann/suspend', body: { reason: REASON }, target: ann, detail: (a) => ({ reason: REASON, from: 'active', to: 'suspended', previousReason: null, kick: a.kick }) },
  { action: 'user.role', method: 'POST', path: '/users/ann/role', body: { role: 'admin', reason: REASON }, target: ann, detail: () => ({ from: 'user', to: 'admin', reason: REASON }) },
  {
    action: 'user.unsuspend',
    method: 'POST',
    path: '/users/ann/unsuspend',
    body: { reason: REASON },
    seed: () => run(`UPDATE users SET status = 'suspended', suspended_reason = 'spam' WHERE id = 'ann'`),
    target: ann,
    detail: () => ({ reason: REASON, from: 'suspended', to: 'active', suspendedReason: 'spam' }),
  },
  { action: 'user.reset_link', method: 'POST', path: '/users/ann/reset-link', target: ann, detail: () => ({ mailed: false }) },
  {
    action: 'user.vip',
    method: 'PATCH',
    path: '/users/ann/vip',
    body: { enabled: true, color: 'gold', reason: REASON, expectedVersion: 0 },
    target: ann,
    detail: () => ({ from: null, to: 'gold', reason: REASON, change: 'assign', version: 1 }),
  },
  {
    action: 'settings.reset',
    method: 'POST',
    path: '/users/ann/settings/reset',
    body: { reason: REASON, rev: 7 },
    seed: seedSettings,
    target: ann,
    detail: () => ({ reason: REASON, before: { rev: 7, epoch: 2, fields: 0, favourites: 1 }, after: { rev: 8, epoch: 3, fields: 0, favourites: 0 }, restorable: true }),
  },
  {
    action: 'settings.restore',
    method: 'POST',
    path: '/users/ann/settings/restore',
    body: { reason: REASON, rev: 8 },
    seed: () => {
      seedSettings();
      run(`UPDATE user_settings SET fav = '{}', rev = 8, epoch = 3, reset_at = ${NOW - 1000}, reset_by = 'root', reset_rev = 8, prev = '{"prefs":{},"fav":{"t1":[1,1,1]}}'`);
    },
    target: ann,
    detail: () => ({ reason: REASON, resetAt: NOW - 1000, before: { rev: 8, epoch: 3, fields: 0, favourites: 0 }, after: { rev: 9, epoch: 4, fields: 0, favourites: 1 } }),
  },
  {
    action: 'table.create',
    method: 'POST',
    path: '/tables',
    body: { ...TABLE, isPrivate: true, joinCode: 'open-sesame' },
    target: (a) => ['table', a.id],
    detail: () => expect.objectContaining({ ...TABLE, isPrivate: true, joinCode: '***' }) as unknown,
  },
  {
    action: 'reconcile.resolve',
    method: 'POST',
    path: '/reconcile/r1/resolve',
    body: { note: 'known difference' },
    seed: () => run(`INSERT INTO reconciliation_events (id, scope, subject_id, expected, actual) VALUES ('r1', 'user_ledger', 'ann', 10, 20)`),
    target: () => ['reconciliation', 'r1'],
    detail: () => ({ note: 'known difference', action: 'note' }),
  },
  { action: 'board.notice.create', method: 'POST', path: '/board/notices', body: { title: 'New title', body: 'text' }, target: (a) => ['post', a.id], detail: () => ({ title: 'New title' }) },
  { action: 'board.notice.update', method: 'PATCH', path: '/board/notices/n1', body: { title: 'New title', body: 'text' }, seed: seedPost, target: () => ['post', 'n1'], detail: () => null },
  { action: 'board.post.status', method: 'POST', path: '/board/posts/p1/status', body: { status: 'hidden' }, seed: seedPost, target: () => ['post', 'p1'], detail: () => ({ status: 'hidden' }) },
  {
    action: 'board.comment.status',
    method: 'POST',
    path: '/board/comments/c1/status',
    body: { status: 'hidden' },
    seed: () => {
      seedPost();
      run(`INSERT INTO comments (id, post_id, author_id, body) VALUES ('c1', 'p1', 'ann', 'text'); UPDATE posts SET comment_count = 1 WHERE id = 'p1'`);
    },
    target: () => ['comment', 'c1'],
    detail: () => ({ status: 'hidden' }),
  },
  {
    action: 'report.note',
    method: 'POST',
    path: '/reports/rep1/notes',
    body: { body: 'watch this one' },
    seed: () => run(`INSERT INTO reports (id, reporter_id, target_type, target_id, target_user_id, reason) VALUES ('rep1', 'plain', 'player', 'ann', 'ann', 'text')`),
    target: () => ['report', 'rep1'],
    detail: (a) => ({ eventId: a.id, length: 14 }),
  },
  { action: 'service.notice.update', method: 'PATCH', path: '/service/notices/s1', body: { titleKo: '새 공지' }, seed: seedNotice, target: notice, detail: () => ({ before: { titleKo: '공지', startsAt: NOW - 1000, endsAt: null, kind: 'general' }, after: { titleKo: '새 공지', startsAt: NOW - 1000, endsAt: null, kind: 'general' } }) },
  { action: 'service.notice.end', method: 'POST', path: '/service/notices/s1/end', seed: seedNotice, target: notice, detail: () => null },
  { action: 'service.notice.delete', method: 'DELETE', path: '/service/notices/s1', seed: seedNotice, target: notice, detail: () => ({ titleKo: '공지' }) },
  { action: 'tournament_template.create', method: 'POST', path: '/tournament-templates', body: { ...STRUCTURE, reason: REASON }, target: (a) => ['tournament_template', a.template.id], detail: () => ({ reason: REASON, to: expect.objectContaining(STRUCTURE) as unknown }) },
  {
    action: 'tournament_template.update',
    method: 'PUT',
    path: '/tournament-templates/tpl1',
    body: { ...STRUCTURE, reason: REASON, baseVersion: 3 },
    seed: seedTemplate,
    target: template,
    detail: () => ({ reason: REASON, from: expect.objectContaining({ ...STRUCTURE, name: 'Morning SNG' }) as unknown, to: expect.objectContaining(STRUCTURE) as unknown, version: 4 }),
  },
  { action: 'tournament_template.status', method: 'POST', path: '/tournament-templates/tpl1/status', body: { status: 'archived', baseVersion: 3, reason: REASON }, seed: seedTemplate, target: template, detail: () => ({ reason: REASON, to: 'archived' }) },
  {
    action: 'tournament.create',
    method: 'POST',
    path: '/tournaments',
    body: { templateId: 'tpl1', templateVersion: 3, name: 'Tonight' },
    seed: seedTemplate,
    target: (a) => ['tournament', a.tournament.id],
    detail: () => ({ templateId: 'tpl1', templateVersion: 3, name: 'Tonight', structure: expect.objectContaining({ ...STRUCTURE, name: 'Morning SNG' }) as unknown }),
  },
  { action: 'admin.session.end', method: 'DELETE', path: '/security/sessions/plain-session', target: () => ['user', 'plain'], detail: () => ({ sessionId: 'plain-session', own: false, current: false }) },
  {
    action: 'admin.grants.update',
    method: 'PUT',
    path: '/security/admins/plain/grants',
    body: { grants: ['board'], baseVersion: 0, reason: REASON },
    target: () => ['user', 'plain'],
    detail: () => ({ before: [], after: ['board'], gained: ['board'], lost: [], reason: REASON, version: 1 }),
  },
  { action: 'refill.pause', method: 'POST', path: '/refill/pause', body: { reason: REASON }, seed: () => seedRefill(0), target: () => null, detail: () => ({ version: 5, from: 4, reason: REASON }) },
  { action: 'refill.resume', method: 'POST', path: '/refill/resume', body: { reason: REASON }, seed: () => seedRefill(1), target: () => null, detail: () => ({ version: 5, from: 4, reason: REASON }) },
  { action: 'refill.policy', method: 'PUT', path: '/refill/policy', body: { ...REFILL, baseVersion: 4, reason: REASON }, seed: () => seedRefill(0), target: () => null, detail: () => ({ from: { version: 4, paused: false, ...REFILL, below: 500 }, to: { version: 5, paused: false, ...REFILL }, reason: REASON }) },
  { action: 'referral.pause', method: 'POST', path: '/referrals/pause', body: { reason: REASON }, seed: () => seedReferral(0), target: () => null, detail: () => ({ version: 5, from: 4, reason: REASON, waiting: 0 }) },
  { action: 'referral.resume', method: 'POST', path: '/referrals/resume', body: { reason: REASON }, seed: () => seedReferral(1), target: () => null, detail: () => ({ version: 5, from: 4, reason: REASON, waiting: 0 }) },
  { action: 'referral.policy', method: 'PUT', path: '/referrals/policy', body: { ...REFERRAL, baseVersion: 4, reason: REASON }, seed: () => seedReferral(0), target: () => null, detail: () => ({ from: { version: 4, paused: false, ...REFERRAL, referrerAmount: 100, inviteeAmount: 100 }, to: { version: 5, paused: false, ...REFERRAL }, reason: REASON }) },
];

beforeEach(async () => {
  // The clock stands still, so no window ends in the middle of a test.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  db = migratedDb();
  later = [];
  meeting = null;
  for (const [id, role] of [
    ['root', 'super_admin'],
    ['root2', 'super_admin'],
    ['plain', 'admin'],
    ['ann', 'user'],
  ]) {
    db.prepare(`INSERT INTO users (id, email, nickname, role, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, ?2, 'x')`).run(id, role);
    if (role === 'user') continue;
    db.prepare(`INSERT INTO sessions (id, user_id, token_hash, kind, created_at, last_seen_at, expires_at, reauth_at) VALUES (?1 || '-session', ?1, ?2, 'admin', ?3, ?3, ?4, ?3)`).run(
      id,
      await sha256(`${id}-token`),
      NOW,
      NOW + 3_600_000,
    );
  }
});
afterEach(async () => {
  await Promise.all(later);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("an administrator's change", () => {
  it.each(CASES)('$action is on record once, with what it did', async ({ action, method, path, body, seed, target, detail }) => {
    seed?.();
    const before = stored();
    const { status, json } = await send(method, path, body);
    expect([200, 201]).toContain(status);
    expect(stored()).not.toEqual(before);
    expect(records('ok')).toEqual([{ by: 'root', action, target: target(json), detail: detail(json), ip: IP }]);
    expect(records('failed')).toEqual([]);
  });

  it.each(CASES)('$action is not made when it cannot be recorded', async ({ action, method, path, body, seed }) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    seed?.();
    run(NO_RECORD);
    const before = stored();
    expect((await send(method, path, body)).status).toBe(500);
    expect(stored()).toEqual(before);
    expect(records('failed').map((r) => r.action)).toEqual([`${action}.failed`]);
  });

  it('that was made stays on record as made when a later step fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { method, path, body, seed } = CASES.find((k) => k.action === 'board.comment.status')!;
    seed!();
    run(`CREATE TRIGGER no_recount BEFORE UPDATE OF comment_count ON posts BEGIN SELECT RAISE(ABORT, 'no recount'); END`);
    expect((await send(method, path, body)).status).toBe(500);
    expect(db.prepare(`SELECT status FROM comments WHERE id = 'c1'`).all()).toEqual([{ status: 'hidden' }]);
    expect(records('ok').map((r) => r.action)).toEqual(['board.comment.status']);
    expect(records('failed')).toEqual([]);
  });

  it('of a role ends VIP and the feature switches with it, each on record', async () => {
    run(`UPDATE users SET vip_color = 'gold', vip_version = 4 WHERE id = 'ann'`);
    run(`INSERT INTO admin_permissions (user_id, grants) VALUES ('ann', '["board"]')`);
    expect((await send('POST', '/users/ann/role', { role: 'admin', reason: REASON })).status).toBe(200);
    const all = records('ok');
    expect(all.map((r) => [r.action, r.target])).toEqual(expect.arrayContaining([['user.role', ann()], ['user.vip', ann()], ['admin.grants.reset', ann()]]));
    expect(all).toHaveLength(3);
    const of = (action: string) => all.find((r) => r.action === action)!.detail;
    expect(of('user.vip')).toEqual({ from: 'gold', to: null, reason: REASON, cause: 'role', role: 'admin', version: 5 });
    expect(of('admin.grants.reset')).toEqual({ before: ['board'], after: [], reason: REASON, cause: 'role', from: 'user', to: 'admin' });
    expect(db.prepare(`SELECT role, vip_color, vip_version FROM users WHERE id = 'ann'`).all()).toEqual([{ role: 'admin', vip_color: null, vip_version: 5 }]);
    expect(db.prepare(`SELECT * FROM admin_permissions WHERE user_id = 'ann'`).all()).toEqual([]);
  });
});

describe('two super admins acting on each other at the same moment', () => {
  const take = { role: { role: 'user', reason: REASON }, suspend: { reason: REASON } };
  it.each([
    ['role', 'role'],
    ['suspend', 'suspend'],
    ['role', 'suspend'],
  ] as const)('(%s, %s): one is done, the other is refused', async (first, second) => {
    // Both were let in and have read the other's account before either writes.
    meetAt(/^\s*update "?users"?/i, 2);
    const answers = await Promise.all([send('POST', `/users/root2/${first}`, take[first], 'root'), send('POST', `/users/root/${second}`, take[second], 'root2')]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 403]);
    expect(answers.find((a) => a.status === 403)!.json.error.code).toBe('forbidden');
    expect(db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'super_admin' AND status = 'active'`).all()).toEqual([{ n: 1 }]);
    expect(records('ok')).toHaveLength(1);
    expect(records('failed')).toHaveLength(1);
  });

  it.each([
    ['role', '/users/ann/role', { role: 'admin', reason: REASON }],
    ['suspend', '/users/plain/suspend', { reason: REASON }],
  ] as const)('(%s) nothing changes when the role was lost before the write', async (_name, path, body) => {
    run(`UPDATE users SET vip_color = 'gold', vip_version = 4 WHERE id = 'ann'`);
    run(`INSERT INTO admin_permissions (user_id, grants) VALUES ('ann', '["board"]')`);
    run(`INSERT INTO sessions (id, user_id, token_hash, kind, expires_at) SELECT 'ann-console', 'ann', 'x', kind, expires_at FROM sessions WHERE user_id = 'root'`);
    meetAt(/^\s*update "?users"?/i, 2);
    const answer = send('POST', path, body);
    await vi.waitFor(() => expect(meeting!.expected).toBe(1));
    run(`UPDATE users SET role = 'admin' WHERE id = 'root'`);
    const before = stored();
    meeting!.open();
    const r = await answer;
    expect([r.status, r.json.error.code]).toEqual([403, 'forbidden']);
    expect(stored()).toEqual(before);
    expect(records('ok')).toEqual([]);
  });

  it('a plain administrator is still told what they may not do to a super admin', async () => {
    run(`INSERT INTO admin_permissions (user_id, grants) VALUES ('plain', '["sanctions"]')`);
    const r = await send('POST', '/users/root/suspend', { reason: REASON }, 'plain');
    expect([r.status, r.json.error.code]).toEqual([403, 'forbidden']);
  });
});

describe('the first super admin', () => {
  const TOKEN = 'a-token-of-this-test-only';
  const bootstrap = () => send('POST', '/auth/bootstrap', { token: TOKEN, email: 'ann@test.dev' }, 'nobody', { ADMIN_BOOTSTRAP_TOKEN: TOKEN });
  const role = () => (db.prepare(`SELECT role FROM users WHERE id = 'ann'`).all() as { role: string }[])[0]?.role;
  beforeEach(() => run(`UPDATE users SET role = 'user'`));

  it('is on record once', async () => {
    expect((await bootstrap()).status).toBe(200);
    expect(role()).toBe('super_admin');
    expect(records('ok')).toEqual([{ by: 'ann', action: 'admin.bootstrap', target: ann(), detail: null, ip: IP }]);
  });

  it('is not made when it cannot be recorded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    run(NO_RECORD);
    expect((await bootstrap()).status).toBe(500);
    expect(role()).toBe('user');
  });
});

describe('a tournament page', () => {
  it('shows who did what to it, without their address', async () => {
    seedTemplate();
    const { json } = await send('POST', '/tournaments', { templateId: 'tpl1', templateVersion: 3 });
    const page = await send('GET', `/tournaments/${json.tournament.id}`);
    expect(page.json.history).toEqual([expect.objectContaining({ action: 'tournament.create', actor: { id: 'root', nickname: 'root', role: 'super_admin' }, outcome: 'ok' })]);
    expect(page.json.history[0]).not.toHaveProperty('ip');
    expect(JSON.stringify(page.json)).not.toContain(IP);
  });
});
