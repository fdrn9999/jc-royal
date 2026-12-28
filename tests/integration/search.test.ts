// Searching by a text, on every list that has a search box: the members' board and the operators' lists. D1 refuses a
// LIKE pattern over 50 bytes, which is 16 Korean characters between the two `%`, and in a pattern `%` and `_` stand for
// other characters; a search finds the text as it was typed, whatever is in it.
import { beforeAll, describe, expect, it } from 'vitest';
import { newUser, sharedAdmin, uniq } from '../support/client';
import { d1 } from '../support/d1';

/** The bootstrapped super admin. */
const admin = sharedAdmin();
const tag = uniq('sq');
/** 26 Korean characters and spaces before the tag: over 50 bytes, under the 50 characters the board takes. */
const text = `주말 저녁 딥스택 핸드 리뷰를 함께 하는 방 ${tag}`;
/** Two of everything that is searched: `%_a` read as a pattern would find the second as well. */
const marked = `${text}%_a`;
const other = `${text}xya`;
/** The same for email addresses. */
const address = `${tag}.a.member.with.a.rather.long.address.here`;
const markedEmail = `${address}_a@test.dev`;
const otherEmail = `${address}xa@test.dev`;

let member: Awaited<ReturnType<typeof newUser>>;

beforeAll(async () => {
  member = await newUser(uniq('p').slice(0, 14), { email: markedEmail });
  await newUser(uniq('p').slice(0, 14), { email: otherEmail });
  for (const title of [marked, other]) expect((await member.client.post('/api/board/posts', { title, body: 'IT' })).status).toBe(201);
  const levels = '[{"sb":10,"bb":20}]';
  await d1(
    [marked, other]
      .flatMap((name, i) => [
        `INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status) VALUES ('${tag}-${i}', '${name}', 6, 10, 20, 400, 2000, 'closed')`,
        `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start)
         VALUES ('${tag}-${i}', '${name}', 'cancelled', 6, 2, 1500, '${levels}', 60000, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
        `INSERT INTO admin_audit_log (id, actor_id, action, target_type, target_id, detail) VALUES ('${tag}-${i}', '${member.me.id}', 'user.suspend', 'user', '${tag}', '${JSON.stringify({ reason: name })}')`,
      ])
      .join(';\n'),
  );
});

/** The names a search answers with. */
async function found(client: typeof admin, path: string, names: (body: any) => string[]) {
  const r = await client.get(path);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return names(r.body).sort();
}

const lists: [string, (q: string) => Promise<string[]>][] = [
  ['the board', (q) => found(member.client, `/api/board/posts?q=${q}`, (b) => b.posts.map((p: { title: string }) => p.title))],
  ['the console: board posts', (q) => found(admin, `/api/admin/board/posts?paged=1&q=${q}`, (b) => b.items.map((p: { title: string }) => p.title))],
  ['the console: tables', (q) => found(admin, `/api/admin/tables?paged=1&q=${q}`, (b) => b.items.map((t: { name: string }) => t.name))],
  ['the control centre', (q) => found(admin, `/api/admin/monitor/tables?scope=closed&q=${q}`, (b) => b.items.map((t: { name: string }) => t.name))],
  ['the console: tournaments', (q) => found(admin, `/api/admin/tournaments?q=${q}`, (b) => b.tournaments.map((t: { name: string }) => t.name))],
  ['the audit log', (q) => found(admin, `/api/admin/audit?paged=1&q=${q}`, (b) => b.items.map((a: { detail: { reason: string } }) => a.detail.reason))],
];

describe('searching by a text', () => {
  it.each(lists)('%s: a text of more than 50 bytes', async (_name, search) => {
    expect(await search(encodeURIComponent(text))).toEqual([marked, other].sort());
  });

  it.each(lists)('%s: % and _ as they were typed, letters without regard to case', async (_name, search) => {
    expect(await search(encodeURIComponent(`${tag}%_a`))).toEqual([marked]);
    expect(await search(encodeURIComponent(tag.toUpperCase()))).toEqual([marked, other].sort());
  });

  it('the board also looks into the text of a post', async () => {
    const title = uniq('IT');
    expect((await member.client.post('/api/board/posts', { title, body: `안녕하세요. ${text}! 100%_확실` })).status).toBe(201);
    const search = lists[0]![1];
    expect(await search(encodeURIComponent(`${text}!`))).toEqual([title]);
    expect(await search(encodeURIComponent(`${tag}! 100%_확실`))).toEqual([title]);
  });

  describe('members, by email address', () => {
    const search = (q: string) => found(admin, `/api/admin/users?paged=1&q=${encodeURIComponent(q)}`, (b) => b.items.map((u: { email: string }) => u.email));
    it('a text of more than 50 bytes', async () => expect(await search(address)).toEqual([markedEmail, otherEmail].sort()));
    it('_ as it was typed', async () => expect(await search('here_a@test.dev')).toEqual([markedEmail]));
  });

  it('administrators: a text longer than any nickname finds nobody', async () => {
    const r = await admin.get(`/api/admin/security/admins?q=${encodeURIComponent(text)}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ total: 0, items: [] });
  });
});
