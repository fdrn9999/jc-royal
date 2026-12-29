// A table connection belongs to the sign-in it was opened with: when that sign-in ends, so does the connection. The seat
// and the hand are left alone, as when a connection drops.
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { PASSWORD, signupBody, uniq, Client, WEB_ORIGIN } from '../support/client';
import { d1 as d1At } from '../support/d1';
import { prepareState, root, startWorker, TABLES, type RunningWorker } from '../support/worker';
import { isMyTurn, nextState, TableSocket } from '../support/ws';

let own: RunningWorker | undefined;
let where: { base: string; state: string };

beforeAll(async () => {
  const state = resolve(root, 'tests/.state/table-signout');
  await prepareState(state, TABLES.filter((t) => t.id === 'it-emg-0' || t.id === 'it-emg-1' || t.id === 'it-emg-2' || t.id === 'it-emg-3'));
  // Table rooms read their connections' sign-ins again every 2 s here (5 min in production).
  own = await startWorker(8829, state, { REALTIME_SWEEP_MS: '2000' });
  where = { base: own.url, state };
}, 240_000);

afterAll(async () => {
  await own?.stop();
});

const open: TableSocket[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

const d1 = <T = Record<string, unknown>>(sql: string) => d1At<T>(sql, where.state);
const device = () => new Client(WEB_ORIGIN, where.base);

async function newUser() {
  const client = device();
  const email = `${uniq('e')}@test.dev`;
  const r = await client.post('/api/auth/register', await signupBody(client, { email, nickname: uniq('p').slice(0, 14) }));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { client, me: r.body as { id: string; nickname: string }, email };
}

async function login(email: string) {
  const c = device();
  expect((await c.post('/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  return c;
}

async function table(client: Client, id: string) {
  const s = await TableSocket.open(client, id, { base: where.base });
  open.push(s);
  return s;
}

/** The connection is the room's to close; this one must stay open. */
async function stays(s: TableSocket) {
  expect((await s.request({ t: 'sit', seatIndex: 5, buyIn: 1 })).t).toBe('error');
  expect(s.closed).toBeNull();
}

it('logging out ends the connections of that sign-in at every table, and the other device keeps its own', async () => {
  const u = await newUser();
  const phone = await login(u.email);
  const [seat, watching] = await Promise.all([table(u.client, 'it-emg-0'), table(u.client, 'it-emg-1')]);
  expect((await seat.request({ t: 'sit', seatIndex: 0, buyIn: 500 })).t).toBe('ack');
  const onPhone = await table(phone, 'it-emg-2');

  expect((await u.client.post('/api/auth/logout')).status).toBe(200);
  expect(await Promise.all([seat.waitClose(), watching.waitClose()])).toEqual([4005, 4005]);
  await stays(onPhone);

  // The seat is the member's still: they come back to it on the phone.
  const back = await table(phone, 'it-emg-0');
  expect(back.state!.you.seatIndex).toBe(0);
  expect(back.state!.seats[0]!.stack).toBe(500);
});

it('a password change ends the connections of the other devices only, and a hand there goes on', async () => {
  const [a, b] = [await newUser(), await newUser()];
  const phone = await login(a.email);
  const sa = await table(a.client, 'it-emg-3');
  const sb = await table(b.client, 'it-emg-3');
  expect((await sa.request({ t: 'sit', seatIndex: 0, buyIn: 500 })).t).toBe('ack');
  expect((await sb.request({ t: 'sit', seatIndex: 1, buyIn: 500 })).t).toBe('ack');
  while (!isMyTurn(sa.state!) && !isMyTurn(sb.state!)) await nextState([sa, sb]);
  // The turn may have reached only one of the two so far.
  await Promise.all([sa, sb].map((s) => s.waitState((v) => v.hand !== null, 15_000, 'the hand')));
  const hand = sb.state!.hand!.id;
  const onPhone = await table(phone, 'it-emg-2');

  expect((await phone.post('/api/auth/me/password', { currentPassword: PASSWORD, newPassword: `${PASSWORD}x` })).status).toBe(200);
  expect(await sa.waitClose()).toBe(4005);
  await stays(onPhone);
  await stays(sb);
  expect(sb.state!.hand!.id).toBe(hand);

  // Back on the phone in the middle of that hand, with the same cards to play.
  const again = await table(phone, 'it-emg-3');
  expect(again.state!.you.seatIndex).toBe(0);
  expect(again.state!.hand!.id).toBe(hand);
  expect(again.state!.seats[0]!.holeCards).toEqual(sa.state!.seats[0]!.holeCards);
});

it('a sign-out the room never heard of: no chips move on it, and the connection ends', async () => {
  const u = await newUser();
  const s = await table(u.client, 'it-emg-1');
  const other = await newUser();
  const so = await table(other.client, 'it-emg-1');
  await d1(`DELETE FROM sessions WHERE user_id = '${u.me.id}'`);
  // At once: not left to the next look at the connections.
  s.send({ t: 'sit', seatIndex: 2, buyIn: 500, reqId: 'r-gone-1' });
  expect(await s.waitClose()).toBe(4005);
  expect(await d1(`SELECT id FROM table_sessions WHERE user_id = '${u.me.id}'`)).toEqual([]);
  expect(await d1(`SELECT balance FROM users WHERE id = '${u.me.id}'`)).toEqual([{ balance: 10_000 }]);
  // The check ended that one only; the other's sign-in is fine and takes a seat.
  expect((await so.request({ t: 'sit', seatIndex: 2, buyIn: 500 })).t).toBe('ack');
});

it('a connection that only looks on is found by the next look at the connections', async () => {
  const [u, other] = [await newUser(), await newUser()];
  const s = await table(u.client, 'it-emg-1');
  const so = await table(other.client, 'it-emg-1');
  await d1(`DELETE FROM sessions WHERE user_id = '${u.me.id}'`);
  await new Promise((r) => setTimeout(r, 2_500));
  // (Any message to the room starts the look, here another member's.)
  so.send({ t: 'sync' });
  expect(await s.waitClose()).toBe(4005);
  await stays(so);
});
