// GET /api/me/play-sessions over real play: a member who folds and stands up while the others play the hand on finds
// that hand in the stay they left, and the money of the stay is the money that went to and from their wallet.
import type { PlaySessionListDto, PlaySessionReportDto } from '@jc/types';
import { afterEach, expect, it } from 'vitest';
import { Client, newUser } from '../support/client';
import { isMyTurn, TableSocket } from '../support/ws';

const TABLE = 'it-play-sessions';
const BUY_IN = 500;

const open: TableSocket[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

async function seat(seatIndex: number) {
  const u = await newUser();
  const ws = await TableSocket.open(u.client, TABLE);
  open.push(ws);
  return { ...u, ws, seatIndex };
}
type Player = Awaited<ReturnType<typeof seat>>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const running = (p: Player, id: string) => p.ws.state!.hand?.id === id && p.ws.state!.hand.stage !== 'settled';
const list = async (p: Player) => (await p.client.get<PlaySessionListDto>('/api/me/play-sessions')).body;

it('a member’s stay has the hand they left early, the money of their wallet, and is nobody else’s', async () => {
  const ps = await Promise.all([0, 1, 2].map(seat));
  await Promise.all(
    ps.map(async (p) => {
      const r = await p.ws.request({ t: 'sit', seatIndex: p.seatIndex, buyIn: BUY_IN });
      expect(r, JSON.stringify(r)).toMatchObject({ t: 'ack' });
    }),
  );
  /** Plays `id` to its end, checking or calling; `leaver` leaves on their first turn after the blinds are called. */
  const playOut = async (id: string, leaver?: Player) => {
    for (const end = Date.now() + 60_000; ps.some((p) => running(p, id)); await sleep(50)) {
      if (Date.now() > end) throw new Error('the hand did not end');
      const p = ps.find((x) => running(x, id) && isMyTurn(x.ws.state!));
      if (!p) continue;
      if (p === leaver && p.ws.state!.hand!.stage !== 'preflop') {
        expect(await p.ws.request({ t: 'leave' })).toMatchObject({ t: 'ack' });
        await p.ws.waitState((s) => s.you.seatIndex === null, 15_000, 'stood up');
        expect(running(ps.find((x) => x !== leaver)!, id)).toBe(true);
        leaver = undefined;
        continue;
      }
      await p.ws.act(p.ws.state!.you.legal.some((o) => o.type === 'check') ? 'check' : 'call');
    }
  };
  // The first hand may be dealt before the third player sits.
  let id = '';
  for (let tries = 0; ; tries++) {
    id = (await ps[0]!.ws.waitState((s) => !!s.hand && s.hand.stage !== 'settled' && s.hand.id !== id, 30_000, 'a hand')).hand!.id;
    for (const p of ps) await p.ws.waitState((s) => s.hand?.id === id);
    if (ps.every((p) => p.ws.state!.seats[p.seatIndex]!.hasCards)) break;
    if (tries >= 2) throw new Error('not everybody was dealt in');
    await playOut(id);
  }
  const [stays, leaver, other] = ps as [Player, Player, Player];
  await playOut(id, leaver);
  const wallet = (await leaver.client.get('/api/auth/me')).body.balance as number;

  // The room records a hand a moment after it settles.
  let mine = await list(leaver);
  const had = async () => (await leaver.client.get(`/api/me/hands/${id}`)).status === 200;
  for (const end = Date.now() + 20_000; !(await had()) && Date.now() < end; ) await sleep(300);
  mine = await list(leaver);
  const s = mine.sessions[0]!;
  expect(mine).toMatchObject({ more: false, sessions: [{ tableId: TABLE, buyIn: BUY_IN, minBigBlind: 10, maxBigBlind: 10 }] });
  expect(s.net).toBe(wallet - leaver.me.balance);
  expect(s.cashOut).toBe(BUY_IN + s.net!);
  expect(s.endedAt).toBeGreaterThan(s.startedAt);

  const report = (await leaver.client.get<PlaySessionReportDto>(`/api/me/play-sessions/${s.id}`)).body;
  expect(report).toMatchObject({ ...s, handsNet: s.net });
  expect(report.curve.at(-1)).toMatchObject({ hand: s.hands, net: s.net });
  expect(report.swings.map((h) => h.id)).toContain(id);

  // Still seated: nothing is said of a result.
  expect((await list(stays)).sessions[0]).toMatchObject({ endedAt: null, cashOut: null, net: null });
  // Nobody else's.
  expect((await other.client.get(`/api/me/play-sessions/${s.id}`)).status).toBe(404);
  expect((await list(other)).sessions.map((x) => x.id)).not.toContain(s.id);
  expect((await new Client().get('/api/me/play-sessions')).status).toBe(401);
});
