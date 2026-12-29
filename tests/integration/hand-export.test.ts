/**
 * The member's own hands as a file (GET /api/me/hands/export): who may ask, both formats, the hand list's filters, going
 * on in the next file, and the refusals. What each column holds is in apps/api/src/lib/handExport.test.ts.
 */
import type { ExportedHand, HandExportDto } from '@jc/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, newUser, uniq } from '../support/client';
import { d1 } from '../support/d1';

const tag = uniq('hx');
const hid = (h: string) => `${tag}-${h}`;
const T0 = Date.now() - 86_400_000;

type User = Awaited<ReturnType<typeof newUser>>;
let a: User;
let b: User;

beforeAll(async () => {
  [a, b] = await Promise.all([newUser(), newUser()]);
  const hands = [
    { h: 'h1', net: 50 },
    { h: 'h2', net: -20 },
    { h: 'h3', net: 0 },
  ].map((x, i) => ({ ...x, n: i + 1, at: T0 + i * 60_000 }));
  const player = (h: { h: string; at: number }, u: User, seat: number, cards: string, net: number) =>
    `('${hid(h.h)}', '${u.me.id}', ${seat}, '${cards}', 1000, ${1000 + net}, ${net}, ${Math.max(0, net)}, 0, ${h.at})`;
  await d1(
    `INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status) VALUES ('${hid('t')}', '${hid('t')}', 6, 5, 10, 200, 2000, 'closed');` +
      `INSERT INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log) VALUES ` +
      hands.map((x) => `('${hid(x.h)}', '${hid('t')}', ${x.n}, ${x.at - 60_000}, ${x.at}, '["2c","3d","4h"]', 100, 'test', '{"actions":[],"blinds":{"sb":5,"bb":10}}')`).join(', ') +
      ';' +
      `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, went_to_showdown, ended_at) VALUES ` +
      [...hands.map((x) => player(x, a, 0, '["As","Kd"]', x.net)), player(hands[0]!, b, 1, '["Qc","Qh"]', -50)].join(', ') +
      ';',
  );
});

afterAll(async () => {
  await d1(
    `DELETE FROM hand_notes WHERE hand_id LIKE '${tag}-%'; DELETE FROM hand_players WHERE hand_id LIKE '${tag}-%'; DELETE FROM hands WHERE id LIKE '${tag}-%'; DELETE FROM tables WHERE id = '${hid('t')}'; ` +
      `DELETE FROM rate_limits WHERE key IN ('hand-export:${a.me.id}', 'hand-export:${b.me.id}');`,
  );
});

async function file(u: User, q: string): Promise<HandExportDto> {
  const r = await u.client.get(`/api/me/hands/export?${q}`);
  expect(r.status, `${q} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
}
const handsOf = (f: HandExportDto) => (JSON.parse(f.text) as { hands: ExportedHand[] }).hands;
const names = (f: HandExportDto) => handsOf(f).map((h) => h.handId.slice(tag.length + 1));

describe('GET /api/me/hands/export', () => {
  it('gives each member their own hands only, with their own cards and memo', async () => {
    expect((await a.client.req('PUT', `/api/me/hands/${hid('h1')}/note`, { memo: 'only mine', rev: 0 })).status).toBe(200);
    const mine = await file(a, 'format=json');
    expect(mine).toMatchObject({ count: 3, next: null, filename: expect.stringMatching(/^jc-royal-hands-\d{8}-\d{6}\.json$/) });
    expect(names(mine)).toEqual(['h3', 'h2', 'h1']);
    expect(handsOf(mine)[2]).toMatchObject({ holeCards: ['As', 'Kd'], net: 50, netBb: 5, memo: 'only mine' });
    expect(mine.text).not.toContain('Qc');

    const theirs = await file(b, 'format=json');
    expect(names(theirs)).toEqual(['h1']);
    expect(handsOf(theirs)[0]).toMatchObject({ holeCards: ['Qc', 'Qh'], net: -50, memo: null });
    expect(theirs.text).not.toMatch(/As|only mine/);
  });

  it('writes CSV with the filters of the hand list', async () => {
    const f = await file(a, 'format=csv&result=down');
    expect(f).toMatchObject({ count: 1, next: null, filename: expect.stringMatching(/\.csv$/) });
    const [head, row, end] = f.text.split('\r\n');
    expect(head).toMatch(/^hand_id,ended_at_utc,/);
    expect(row).toMatch(new RegExp(`^${hid('h2')},`));
    expect(end).toBe('');
  });

  it('goes on after the hand a file ended with', async () => {
    expect(names(await file(a, `format=json&before=${T0 + 2 * 60_000}&beforeId=${hid('h3')}`))).toEqual(['h2', 'h1']);
  });

  it('refuses a visitor, a format it does not write and a filter outside its list', async () => {
    expect((await new Client().get('/api/me/hands/export?format=csv')).status).toBe(401);
    for (const q of ['', 'format=xlsx', 'format=csv&result=sideways', 'format=csv&before=soon'])
      expect((await b.client.get(`/api/me/hands/export?${q}`)).status, q).toBe(400);
  });

  it('writes ten files a minute for one member', async () => {
    const u = await newUser();
    // The count is per clock minute: away from the minute's end, so that all eleven fall in one.
    const left = 60_000 - (Date.now() % 60_000);
    if (left < 10_000) await new Promise((r) => setTimeout(r, left + 100));
    const all: number[] = [];
    for (let i = 0; i < 11; i++) all.push((await u.client.get('/api/me/hands/export?format=csv')).status);
    expect(all).toEqual([...Array(10).fill(200), 429]);
    await d1(`DELETE FROM rate_limits WHERE key = 'hand-export:${u.me.id}';`);
  });
});
