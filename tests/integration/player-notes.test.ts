/**
 * A member's own notes about other players (/api/me/player-notes): saving, conflict between two devices, the list and
 * its filters, that nobody but the writer ever gets one (not the player it is about, not an administrator), that an
 * answer never tells of a block or a suspension, and that a withdrawal takes the notes on both sides.
 */
import { MEMBER_HEADER, type PlayerMarkDto, type PlayerNoteDto, type PlayerNoteListDto } from '@jc/types';
import { beforeAll, describe, expect, it } from 'vitest';
import { Client, newUser, PASSWORD, sharedAdmin, uniq } from '../support/client';
import { d1 } from '../support/d1';

const NOTES = '/api/me/player-notes';
const EMPTY = { color: null, memo: null, rev: 0, updatedAt: null };
type User = Awaited<ReturnType<typeof newUser>>;

/** A member whose client says, like the site, for whom it asks. */
async function newMember(nickname?: string): Promise<User> {
  const u = await newUser(nickname);
  u.client.headers[MEMBER_HEADER] = u.me.id;
  return u;
}

const put = (u: { client: Client }, id: string, body: unknown) => u.client.req('PUT', `${NOTES}/${id}`, body);
const note = async (u: User, id: string) => (await u.client.get<PlayerNoteDto>(`${NOTES}/${id}`)).body;
const list = async (u: User, query = '') => (await u.client.get<PlayerNoteListDto>(`${NOTES}${query}`)).body;
const marks = async (u: User) => (await u.client.get<{ marks: PlayerMarkDto[] }>(`${NOTES}/marks`)).body.marks;

let a: User;
let b: User;
let c: User;
beforeAll(async () => {
  [a, b, c] = await Promise.all([newMember(), newMember(), newMember(`한글${uniq('').slice(-8)}`)]);
});

describe('notes about players', () => {
  it('need a signed-in member', async () => {
    const out = new Client();
    for (const r of [await out.get(NOTES), await out.get(`${NOTES}/marks`), await out.get(`${NOTES}/${b.me.id}`), await put({ client: out }, b.me.id, { color: 'red' }), await out.req('DELETE', `${NOTES}/${b.me.id}`)]) {
      expect(r.status).toBe(401);
    }
    // From another site: refused like every change.
    const cross = new Client('https://evil.example');
    cross.cookies = a.client.cookies;
    expect((await put({ client: cross }, b.me.id, { color: 'red' })).status).toBe(403);
  });

  it('save a colour and a memo, are the same on another device, and go when cleared', async () => {
    expect(await note(a, b.me.id)).toEqual(EMPTY);
    const color = await put(a, b.me.id, { color: 'orange' });
    expect(color).toMatchObject({ status: 200, body: { color: 'orange', memo: null, rev: 0 } });
    const memo = await put(a, b.me.id, { memo: '블라인드를 자주 지킴\n"3벳" <b>', rev: 0 });
    expect(memo).toMatchObject({ status: 200, body: { color: 'orange', memo: '블라인드를 자주 지킴\n"3벳" <b>' } });

    const phone = { client: new Client() };
    phone.client.headers[MEMBER_HEADER] = a.me.id;
    expect((await phone.client.post('/api/auth/login', { email: a.email, password: PASSWORD })).status).toBe(200);
    expect((await phone.client.get(`${NOTES}/${b.me.id}`)).body).toEqual(memo.body);

    // The phone changes the memo; the first device, still on the old one, is told and gets the saved note.
    const phoneMemo = await put(phone, b.me.id, { memo: 'from the phone', rev: memo.body.rev });
    expect(phoneMemo.status).toBe(200);
    const late = await put(a, b.me.id, { memo: 'late', rev: memo.body.rev });
    expect(late).toMatchObject({ status: 409, body: { error: { code: 'note_conflict', details: { note: phoneMemo.body } } } });

    expect(await marks(a)).toEqual([{ id: b.me.id, color: 'orange' }]);
    expect(await put(a, b.me.id, { color: null, memo: '', rev: phoneMemo.body.rev })).toEqual({ status: 200, body: EMPTY });
    expect(await marks(a)).toEqual([]);
    expect(await d1(`SELECT 1 FROM player_notes WHERE user_id = '${a.me.id}'`)).toEqual([]);

    await put(a, b.me.id, { color: 'red', memo: 'x', rev: 0 });
    expect((await a.client.req('DELETE', `${NOTES}/${b.me.id}`)).status).toBe(200);
    expect(await note(a, b.me.id)).toEqual(EMPTY);
  });

  it('refuse what is not a note', async () => {
    for (const body of [{}, { color: 'pink' }, { memo: 'x' }, { memo: 'x'.repeat(501), rev: 0 }, { color: 'red', extra: 1 }, { memo: 1, rev: 0 }, { memo: 'x', rev: -1 }, [], null]) {
      expect((await put(a, b.me.id, body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    for (const q of ['?color=pink', '?limit=0', '?limit=1000', '?before=x', '?limit=2.5']) expect((await a.client.get(NOTES + q)).status, q).toBe(400);
    expect(await marks(a)).toEqual([]);
  });

  it('are about another member: not myself, a table bot or nobody', async () => {
    const [bot] = await d1<{ id: string }>(`SELECT id FROM users WHERE is_bot = 1 LIMIT 1`);
    const botId = bot?.id ?? uniq('bot');
    if (!bot) await d1(`INSERT INTO users (id, email, nickname, password_hash, is_bot) VALUES ('${botId}', '${botId}@bot.invalid', '${botId.slice(0, 16)}', 'x', 1)`);
    for (const id of [a.me.id, botId, 'nobody', '%25', 'x'.repeat(300)]) {
      expect(await put(a, id, { color: 'red' }), id.slice(0, 20)).toMatchObject({ status: 404, body: { error: { code: 'player_not_found' } } });
    }
  });

  it('are listed newest change first, with filters and pages', async () => {
    const me = await newMember();
    await put(me, a.me.id, { color: 'red', memo: '리버에서 100% 블러프', rev: 0 });
    await put(me, b.me.id, { memo: 'Tight, folds_to 3bets', rev: 0 });
    await put(me, c.me.id, { color: 'green' });
    const ids = async (query = '') => (await list(me, query)).notes.map((n) => n.user.id);
    expect(await ids()).toEqual([c.me.id, b.me.id, a.me.id]);
    const first = (await list(me)).notes[0]!;
    expect(first).toEqual({ user: { id: c.me.id, nickname: c.me.nickname, avatarUrl: null }, note: { color: 'green', memo: null, rev: 0, updatedAt: expect.any(Number) } });
    expect(await ids(`?q=${encodeURIComponent(c.me.nickname.slice(0, 6))}`)).toEqual([c.me.id]);
    expect(await ids(`?q=${encodeURIComponent('100% 블')}`)).toEqual([a.me.id]);
    expect(await ids('?q=TIGHT')).toEqual([b.me.id]);
    expect(await ids(`?q=${encodeURIComponent('가'.repeat(50))}`)).toEqual([]);
    expect(await ids('?color=red')).toEqual([a.me.id]);

    const one = await list(me, '?limit=2');
    expect(one.more).toBe(true);
    const last = one.notes.at(-1)!;
    const two = await list(me, `?limit=2&before=${last.note.updatedAt}&beforeId=${last.user.id}`);
    expect([...one.notes, ...two.notes].map((n) => n.user.id)).toEqual([c.me.id, b.me.id, a.me.id]);
    expect(two.more).toBe(false);
  });
});

describe('who sees a note', () => {
  it('only its writer: not the player it is about, another member or an administrator', async () => {
    const word = uniq('secret');
    const me = await newMember();
    await put(me, b.me.id, { color: 'purple', memo: `${word} memo`, rev: 0 });

    expect(await note(b, b.me.id)).toEqual(EMPTY);
    expect(await note(c, b.me.id)).toEqual(EMPTY);
    expect(await marks(b)).toEqual([]);
    expect((await list(b, `?q=${word}`)).notes).toEqual([]);
    expect((await c.client.req('DELETE', `${NOTES}/${b.me.id}`)).status).toBe(200);
    expect(await note(me, b.me.id)).toMatchObject({ color: 'purple', memo: `${word} memo` });

    const admin = sharedAdmin();
    const until = (await admin.get('/api/admin/auth/me')).body?.reauthValidUntil;
    if (!until || until - Date.now() < 60_000) expect((await admin.post('/api/admin/auth/reauth', { password: PASSWORD })).status).toBe(200);
    const answers = [
      await b.client.get(`/api/players/${b.me.id}/card`),
      await me.client.get(`/api/players/${b.me.id}/card`),
      await admin.get(`/api/admin/users/${me.me.id}`),
      await admin.get(`/api/admin/users/${b.me.id}`),
      // Before the search below, which the audit log keeps with its words.
      await admin.get('/api/admin/audit?limit=50'),
      await admin.get(`/api/admin/users?q=${word}`),
    ];
    for (const r of answers) {
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.body)).not.toContain(word);
    }
    // The console's sign-in opens nobody's notes.
    expect((await admin.get(NOTES)).status).toBe(401);
  });

  it('nobody signed in since: a page still showing the member before reads and changes no notes of the next', async () => {
    const [before, next] = await Promise.all([newMember(), newMember()]);
    await put(next, b.me.id, { color: 'green', memo: 'of the next', rev: 0 });
    // The page of the member before, after somebody else signed in with the same browser: their cookie, the old page.
    const page = new Client();
    page.cookies = next.client.cookies;
    for (const named of [before.me.id, null]) {
      page.headers = named ? { [MEMBER_HEADER]: named } : {};
      for (const r of [
        await page.get(NOTES),
        await page.get(`${NOTES}/marks`),
        await page.get(`${NOTES}/${b.me.id}`),
        await put({ client: page }, c.me.id, { color: 'red', memo: 'of the member before', rev: 0 }),
        await page.req('DELETE', `${NOTES}/${b.me.id}`),
      ]) {
        expect(r).toMatchObject({ status: 409, body: { error: { code: 'account_changed' } } });
        expect(JSON.stringify(r.body)).not.toContain('of the next');
      }
    }
    expect((await list(next)).notes.map((n) => [n.user.id, n.note.memo])).toEqual([[b.me.id, 'of the next']]);
  });

  it('answers alike for a blocked, blocking or suspended player as for any other', async () => {
    const [me, blocked, blocker, suspended] = await Promise.all([newMember(), newMember(), newMember(), newMember()]);
    expect((await me.client.req('PUT', `/api/blocks/${blocked.me.id}`)).status).toBe(200);
    expect((await blocker.client.req('PUT', `/api/blocks/${me.me.id}`)).status).toBe(200);
    await d1(`UPDATE users SET status = 'suspended' WHERE id = '${suspended.me.id}'`);
    for (const u of [blocked, blocker, suspended]) {
      expect(await put(me, u.me.id, { color: 'blue', memo: 'same', rev: 0 })).toMatchObject({ status: 200, body: { color: 'blue', memo: 'same' } });
    }
    const rows = (await list(me)).notes;
    expect(new Set(rows.map((r) => r.user.id))).toEqual(new Set([blocked, blocker, suspended].map((u) => u.me.id)));
    for (const r of rows) expect(Object.keys(r.user).sort()).toEqual(['avatarUrl', 'id', 'nickname']);
  });
});

describe('withdrawal', () => {
  it('takes the notes the member wrote and the notes about them, and no others', async () => {
    const [gone, x, y] = await Promise.all([newMember(), newMember(), newMember()]);
    await put(gone, x.me.id, { color: 'red', memo: 'by the member', rev: 0 });
    await put(x, gone.me.id, { color: 'blue', memo: 'about the member', rev: 0 });
    await put(x, y.me.id, { color: 'green', memo: 'stays', rev: 0 });
    // A refused withdrawal takes nothing.
    expect((await gone.client.post('/api/auth/me/delete', { password: 'wrong-password-1' })).status).toBe(400);
    expect(await marks(x)).toHaveLength(2);

    expect((await gone.client.post('/api/auth/me/delete', { password: PASSWORD })).status).toBe(200);
    expect(await d1(`SELECT user_id, subject_id FROM player_notes WHERE user_id IN ('${gone.me.id}', '${x.me.id}') OR subject_id = '${gone.me.id}'`)).toEqual([{ user_id: x.me.id, subject_id: y.me.id }]);
    expect((await list(x)).notes.map((n) => n.note.memo)).toEqual(['stays']);
    expect((await put(x, gone.me.id, { color: 'red' })).status).toBe(404);
  });
});
