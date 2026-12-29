import { beforeAll, describe, expect, it } from 'vitest';
import { BASE, Client, newUser, PASSWORD, sharedAdmin, uniq } from '../support/client';
import { columnsWith, d1 } from '../support/d1';
import { isMyTurn, TableSocket } from '../support/ws';

let admin: Client;

beforeAll(async () => {
  admin = sharedAdmin();
  expect((await admin.get('/api/admin/auth/me')).status).toBe(200);
});

/** One row of named counts, e.g. `SELECT (SELECT COUNT(*) …) AS dms, …`. */
const counts = async (sql: string) => (await d1<Record<string, number>>(sql))[0]!;

type User = Awaited<ReturnType<typeof newUser>>;
async function befriend(a: User, b: User) {
  expect((await a.client.post('/api/friends/requests', { userId: b.me.id })).status).toBe(201);
  expect((await b.client.post(`/api/friends/${a.me.id}/accept`)).status).toBe(200);
}

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, label: string, ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 250))) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timeout waiting for ${label}; last: ${JSON.stringify(v).slice(0, 400)}`);
  }
}

/** Pays referral rewards at sign-up while `run` runs (the latest policy is in force), then puts back the terms there were. */
async function withReferralRewards(run: () => Promise<void>) {
  const terms = 'enabled, paused, referrer_amount, invitee_amount, daily_cap, total_cap, min_hands, burst_limit';
  const add = (from: string) =>
    d1(`INSERT INTO referral_policies (version, ${terms}, change) SELECT (SELECT MAX(version) + 1 FROM referral_policies), t.*, 'policy' FROM (${from}) t`);
  const { version } = await counts('SELECT MAX(version) AS version FROM referral_policies');
  await add('SELECT 1, 0, 1000, 700, 20, 100, 0, 1000');
  try {
    await run();
  } finally {
    await add(`SELECT ${terms} FROM referral_policies WHERE version = ${version}`);
  }
}

const runDailyCleanUp = async () => {
  // Local wrangler dev runs cron handlers only on request; this is the primary (API) worker's scheduled handler.
  const res = await fetch(`${BASE()}/cdn-cgi/local/scheduled?cron=${encodeURIComponent('30 18 * * *')}`);
  expect(res.status, await res.text()).toBe(200);
};

describe('account deletion', () => {
  it('deletes 1:1 messages both ways, inbox, Academy records, hand notes, notes about players and reset links; keeps ledger and reports', async () => {
    const a = await newUser();
    const b = await newUser();
    await befriend(a, b);
    await a.client.post(`/api/dm/${b.me.id}`, { text: 'from a' });
    await b.client.post(`/api/dm/${a.me.id}`, { text: 'from b' });
    const fromA = (await b.client.get(`/api/dm/${a.me.id}`)).body.messages.find((m: { body: string }) => m.body === 'from a');
    // Reports in both directions: A as reporter and as the reported member.
    const post = (await b.client.post('/api/board/posts', { title: 'B post', body: 'spam' })).body;
    expect((await a.client.post('/api/reports', { targetType: 'post', targetId: post.id, reason: 'spam' })).status).toBe(201);
    expect((await b.client.post('/api/reports', { targetType: 'dm', targetId: fromA.id, reason: 'abuse' })).status).toBe(201);
    const now = Date.now();
    const id = a.me.id;
    await d1(
      `INSERT INTO academy_progress (user_id, data, version, updated_at) VALUES ('${id}', '{}', 1, ${now});` +
        `INSERT INTO academy_gto_progress (user_id, data, version, updated_at) VALUES ('${id}', '{}', 1, ${now});` +
        `INSERT INTO user_badges (user_id, badge, awarded_at) VALUES ('${id}', 'first-lesson', ${now});` +
        `INSERT INTO hand_notes (user_id, hand_id, ended_at, bookmarked, tags, memo, rev, created_at, updated_at) VALUES ('${id}', 'del-${id}', ${now}, 1, 1, 'memo', 1, ${now}, ${now});` +
        `INSERT INTO player_notes (user_id, subject_id, color, memo, rev, created_at, updated_at) VALUES ('${id}', '${b.me.id}', 'red', 'by a', 1, ${now}, ${now}), ('${b.me.id}', '${id}', NULL, 'about a', 1, ${now}, ${now});` +
        `INSERT INTO password_resets (token_hash, user_id, expires_at, created_at) VALUES ('del-${id}', '${id}', ${now + 1_800_000}, ${now});` +
        `INSERT INTO challenge_completions (user_id, code, period, points, completed_at) VALUES ('${id}', 'd_hands_10', 1, 1, ${now});`,
    );
    // Account settings and a favourite table, saved the way a device does.
    const saved = await a.client.req('PUT', '/api/me/settings', { user: id, epoch: 0, base: 0, prefs: { theme: { v: 'crimson', ago: 0 } }, fav: [{ id: 'del-table', on: true, ago: 0 }] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const state = () =>
      counts(
        `SELECT (SELECT COUNT(*) FROM direct_messages WHERE sender_id = '${id}' OR recipient_id = '${id}') AS dms, ` +
          ['messages', 'academy_progress', 'academy_gto_progress', 'user_badges', 'challenge_completions', 'hand_notes', 'user_settings', 'password_resets', 'sessions', 'chip_ledger'].map((t) => `(SELECT COUNT(*) FROM ${t} WHERE user_id = '${id}') AS ${t}`).join(', ') +
          `, (SELECT COUNT(*) FROM player_notes WHERE user_id = '${id}' OR subject_id = '${id}') AS player_notes` +
          `, (SELECT COUNT(*) FROM friendships WHERE user_a = '${id}' OR user_b = '${id}') AS friendships` +
          `, (SELECT COUNT(*) FROM reports WHERE reporter_id = '${id}' OR target_user_id = '${id}') AS reports`,
      );
    const before = await state();
    expect(before).toMatchObject({ dms: 2, academy_progress: 1, academy_gto_progress: 1, user_badges: 1, challenge_completions: 1, hand_notes: 1, player_notes: 2, user_settings: 1, password_resets: 1, friendships: 1, reports: 2 });
    expect(before.messages).toBeGreaterThan(0); // the welcome message
    expect(before.sessions).toBeGreaterThan(0);
    expect(before.chip_ledger).toBeGreaterThan(0);

    expect((await a.client.post('/api/auth/me/delete', { password: PASSWORD })).status).toBe(200);

    // Gone: 1:1 messages both ways, inbox, Academy records, achievements and challenges, hand notes, notes about players (by and about the member), account settings, reset links, sessions and friendships.
    // Kept under the member id: the ledger (chip integrity) and both reports, with the evidence copied at report time.
    expect(await state()).toEqual({ dms: 0, messages: 0, academy_progress: 0, academy_gto_progress: 0, user_badges: 0, challenge_completions: 0, hand_notes: 0, player_notes: 0, user_settings: 0, password_resets: 0, sessions: 0, friendships: 0, chip_ledger: before.chip_ledger, reports: 2 });
    const reported = (await admin.get(`/api/admin/reports?userId=${id}`)).body.items as { targetId: string; context: { body: string } }[];
    expect(reported.find((r) => r.targetId === fromA.id)?.context.body).toBe('from a');
    const [u] = await d1<{ email: string; birth_date: string | null; status: string }>(`SELECT email, birth_date, status FROM users WHERE id = '${id}'`);
    expect(u).toEqual({ email: `deleted-${a.me.id}@deleted.invalid`, birth_date: null, status: 'deleted' });
  });

  it('board shows a withdrawn author without the tombstone nickname, and drops reply mentions of them', async () => {
    const a = await newUser();
    const b = await newUser();
    const post = (await a.client.post('/api/board/posts', { title: 'Leaving soon', body: 'hello' })).body;
    const top = (await b.client.post(`/api/board/posts/${post.id}/comments`, { body: 'top' })).body;
    const mid = (await a.client.post(`/api/board/posts/${post.id}/comments`, { body: 'reply by a', parentId: top.id })).body;
    const last = (await b.client.post(`/api/board/posts/${post.id}/comments`, { body: 'reply to a', parentId: mid.id })).body;
    const before = (await b.client.get(`/api/board/posts/${post.id}`)).body;
    expect(before.comments.find((x: { id: string }) => x.id === last.id).replyTo).toBe(a.me.nickname);

    expect((await a.client.post('/api/auth/me/delete', { password: PASSWORD })).status).toBe(200);

    const after = (await b.client.get(`/api/board/posts/${post.id}`)).body;
    const withdrawn = { id: a.me.id, nickname: '', avatarUrl: null, isAdmin: false, withdrawn: true };
    expect(after.author).toEqual(withdrawn);
    expect(after.comments.find((x: { id: string }) => x.id === mid.id)).toMatchObject({ author: withdrawn, body: 'reply by a' });
    expect(after.comments.find((x: { id: string }) => x.id === last.id).replyTo).toBeNull();
    expect(after.comments.find((x: { id: string }) => x.id === top.id).author).toMatchObject({ id: b.me.id, nickname: b.me.nickname });
    const listed = (await b.client.get('/api/board/posts')).body.posts.find((p: { id: string }) => p.id === post.id);
    expect(listed.author).toEqual(withdrawn);
    expect(JSON.stringify(after)).not.toContain('deleted-');
  });

  // The search goes through every column of every table, so a place added later is covered too: one that is to keep the
  // nickname or the address has to be named here, with its reason.
  it('leaves the nickname and the address in no column, but for the records named here', () =>
    withReferralRewards(async () => {
      const sockets: TableSocket[] = [];
      try {
        // Referral notices both ways: the member signed up with a friend's code, somebody else with theirs.
        const code = async (u: User) => (await u.client.get('/api/me/referral')).body.code as string;
        const friend = await newUser();
        const former = uniq('was').slice(0, 16);
        const leaver = await newUser(former, { referralCode: await code(friend), locale: 'ko' });
        const guest = await newUser(undefined, { referralCode: await code(leaver), locale: 'en' });
        const notice = async (u: User, title: string) => {
          const inbox = (await u.client.get('/api/messages')).body as { title: string; body: string }[];
          return inbox.find((m) => m.title === title)?.body.split('\n')[0];
        };
        expect(await until(() => notice(friend, '추천 보상 지급 안내'), Boolean, 'the referrer told')).toContain(former);
        expect(await until(() => notice(guest, 'Referral reward paid'), Boolean, 'the new member told')).toContain(former);
        await befriend(guest, friend);
        await befriend(leaver, friend);

        const open = async (name: string) => {
          const r = await leaver.client.post('/api/rooms', { name, maxSeats: 2, bigBlind: 10, minBuyIn: 100, maxBuyIn: 1000 });
          expect(r.status, JSON.stringify(r.body)).toBe(201);
          return r.body.id as string;
        };
        const sit = async (u: User, tableId: string, seatIndex: number) => {
          const ws = await TableSocket.open(u.client, tableId);
          sockets.push(ws);
          expect(await ws.request({ t: 'sit', seatIndex, buyIn: 300 })).toMatchObject({ t: 'ack' });
          return ws;
        };
        // A hand in the room under the name the site proposes, which the guest's friend is told of; a report from it.
        const played = await open(`${former}님의 방`);
        const host = await sit(leaver, played, 0);
        const other = await sit(guest, played, 1);
        const { hand } = await host.waitState((s) => !!s.hand && s.hand.stage !== 'settled' && s.hand.actorSeat !== null, 15_000, 'hand dealt');
        expect((await guest.client.post('/api/reports', { targetType: 'player', targetId: leaver.me.id, tableId: played, reason: 'abuse' })).status).toBe(201);
        expect((await leaver.client.post(`/api/rooms/${played}/close`, {})).status).toBe(200);
        await other.waitState((s) => s.hand?.id === hand!.id);
        await (isMyTurn(host.state!) ? host : other).act('fold');
        await until(
          () => counts(`SELECT (SELECT COUNT(*) FROM tables WHERE id = '${played}' AND status = 'closed') AS closed, (SELECT COUNT(*) FROM hands WHERE table_id = '${played}') AS hands`),
          (n) => n.closed === 1 && n.hands === 1,
          'the hand recorded and the room closed',
        );

        // From here on under another nickname: a private tournament, joined by one and offered to another before it was
        // called off, and a room where the guest still sits.
        const current = uniq('now_').slice(0, 16);
        expect((await leaver.client.patch('/api/auth/me', { nickname: current })).status).toBe(200);
        const cup = await leaver.client.post('/api/tournaments/private', { templateId: 'sng-6-default', name: `${current}배` });
        expect(cup.status, JSON.stringify(cup.body)).toBe(201);
        expect((await guest.client.post('/api/tournaments/join', { code: cup.body.code })).status).toBe(200);
        expect((await leaver.client.post(`/api/tournaments/${cup.body.id}/invite`, { userId: friend.me.id })).status).toBe(201);
        expect((await leaver.client.post(`/api/tournaments/${cup.body.id}/cancel`)).status).toBe(200);
        const kept = await open(`놀러와 ${current}!`);
        const seated = await sit(guest, kept, 0);
        expect((await guest.client.post(`/api/friends/${friend.me.id}/invite`, { tableId: kept })).status).toBe(201);
        // An operator looked them up by both.
        for (const q of [current, leaver.email]) expect((await admin.get(`/api/admin/users?q=${encodeURIComponent(q)}`)).body).toHaveLength(1);

        const words = [former, current, leaver.email.split('@')[0]!];
        // The search sees them where they are, and reads inside the packed log of a hand.
        expect(columnsWith(words)).toEqual(
          expect.arrayContaining(['users.nickname', 'users.email', 'tables.name', 'tournaments.name', 'messages.body', 'direct_messages.body', 'notifications.params', 'reports.context', 'admin_audit_log.detail', 'rate_limits.key']),
        );
        expect(columnsWith(['initialSnapshot'])).toEqual(['hands.event_log']);

        expect((await leaver.client.post('/api/auth/me/delete', { password: PASSWORD })).status).toBe(200);

        expect(columnsWith(words)).toEqual([
          'admin_audit_log.detail', // who looked at whom: what an operator searched for
          'rate_limits.key', // requests counted per address, until the daily clean-up
          'reports.context', // the evidence as it was when the member was reported: the table's name
        ]);
        // What the others see instead, the open room at once.
        await seated.waitState((s) => s.table.name === '탈퇴한 회원의 방', 10_000, 'the room renamed');
        expect(await notice(friend, '추천 보상 지급 안내')).toBe('회원님의 추천 코드로 새 회원이 가입해 추천 보상을 받았습니다.');
        expect(await notice(guest, 'Referral reward paid')).toBe('You signed up with a referral code, so you received a referral reward.');
        expect(await seated.request({ t: 'leave' })).toMatchObject({ t: 'ack' });

        // A day later the counted requests are gone too.
        await d1(`UPDATE rate_limits SET window_start = window_start - 172800000 WHERE key LIKE '%:${leaver.email}'`);
        await runDailyCleanUp();
        expect(columnsWith(words)).toEqual(['admin_audit_log.detail', 'reports.context']);
      } finally {
        for (const s of sockets) s.close();
      }
    }));
});

describe('operator access is recorded', () => {
  it('member list, member detail and report list each leave an audit row', async () => {
    const a = await newUser();
    const b = await newUser();
    await befriend(a, b);
    await a.client.post(`/api/dm/${b.me.id}`, { text: 'rude' });
    const msg = (await b.client.get(`/api/dm/${a.me.id}`)).body.messages[0];
    const rep = (await b.client.post('/api/reports', { targetType: 'dm', targetId: msg.id, reason: 'abuse' })).body;

    expect((await admin.get(`/api/admin/users?q=${encodeURIComponent(a.email)}`)).body).toHaveLength(1);
    expect((await admin.get(`/api/admin/users/${a.me.id}`)).status).toBe(200);
    expect((await admin.get(`/api/admin/reports?userId=${a.me.id}`)).body.items).toHaveLength(1);

    const log = (await admin.get('/api/admin/audit?limit=10')).body as { action: string; targetId: string | null; detail: Record<string, unknown> }[];
    expect(log.find((x) => x.action === 'user.list')?.detail).toMatchObject({ q: a.email, count: 1 });
    expect(log.find((x) => x.action === 'user.view')?.targetId).toBe(a.me.id);
    expect(log.find((x) => x.action === 'report.view')?.detail).toMatchObject({ userId: a.me.id, count: 1, dm: [rep.id] });
    // Members cannot reach any of it.
    for (const p of ['/api/admin/users', `/api/admin/users/${a.me.id}`, '/api/admin/reports', '/api/admin/audit']) {
      expect((await a.client.get(p)).status, p).toBeGreaterThanOrEqual(401);
    }
  });
});

describe('daily clean-up (cron)', () => {
  it('deletes rows expired for more than a day and leaves live or recently expired ones', async () => {
    const u = await newUser();
    const now = Date.now();
    const day = 86_400_000;
    const old = now - 3 * day;
    const id = u.me.id;
    await d1(
      `INSERT INTO sessions (id, user_id, token_hash, kind, created_at, last_seen_at, expires_at) VALUES ('hk-s-old-${id}', '${id}', 'hk-s-old-${id}', 'user', ${old}, ${old}, ${old}), ('hk-s-recent-${id}', '${id}', 'hk-s-recent-${id}', 'user', ${now - day}, ${now - day}, ${now - 3_600_000});` +
        `INSERT INTO password_resets (token_hash, user_id, expires_at, created_at) VALUES ('hk-r-old-${id}', '${id}', ${old}, ${old}), ('hk-r-new-${id}', '${id}', ${now + 1_800_000}, ${now});` +
        `INSERT INTO email_verifications (email, code_hash, attempts, expires_at, created_at) VALUES ('hk-old-${id}@test.dev', 'x', 0, ${old}, ${old}), ('hk-new-${id}@test.dev', 'x', 0, ${now + 600_000}, ${now});` +
        `INSERT INTO rate_limits (key, window_start, count) VALUES ('hk-old:${id}', ${old}, 1), ('hk-new:${id}', ${now - 600_000}, 1);`,
    );
    const left = async () =>
      (
        await d1<{ id: string }>(
          `SELECT id FROM sessions WHERE id LIKE 'hk-s-%-${id}' UNION ALL SELECT token_hash FROM password_resets WHERE token_hash LIKE 'hk-r-%-${id}' ` +
            `UNION ALL SELECT email FROM email_verifications WHERE email LIKE 'hk-%-${id}@test.dev' UNION ALL SELECT key FROM rate_limits WHERE key LIKE 'hk-%:${id}'`,
        )
      )
        .map((r) => r.id)
        .sort();
    expect(await left()).toHaveLength(8);

    await runDailyCleanUp();

    expect(await left()).toEqual([`hk-new-${id}@test.dev`, `hk-new:${id}`, `hk-r-new-${id}`, `hk-s-recent-${id}`].sort());
    // The member's own live session is untouched.
    expect((await u.client.get('/api/auth/me')).status).toBe(200);
  });
});
