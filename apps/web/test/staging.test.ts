import type { ActionType, Card, HandStage, TableCue, TableView } from '@jc/types';
import { describe, expect, it } from 'vitest';
import { FreeSession } from '../src/academy/practice/free';
import { GAP_MS, isTableLayer, LENGTH_MS, Mixer, TABLE_POLICY, type TableSoundId } from '@jc/audio';
import { actionSounds, ALLIN_ROOM, BUDGET, CHECK_VOICE_AFTER, KNOCK, RUNOUT_BUDGET, SHOWDOWN_BUDGET, boundaries, collected, dealDelays, holdSeats, MAX_CUES, plan, quickSounds, sig, stagedAt, type Plan, type PlanSound, type StageCue } from '../src/game/staging';

interface SeatIn {
  bet?: number;
  stack?: number;
  cards?: boolean;
  hole?: Card[];
  /** Who sits there (by default the same player per seat). */
  user?: string;
}

/** Six seats unless `size` says (unlisted ones empty); `seats` by seat index. */
function view(o: { id?: string; seq?: number; stage?: HandStage; board?: Card[]; potTotal?: number; button?: number; size?: number; seats: Record<number, SeatIn>; winners?: { seatIndex: number; amount: number; potIds: string[] }[] }): TableView {
  return {
    version: o.seq ?? 1,
    seats: Array.from({ length: o.size ?? 6 }, (_, i) => {
      const x = o.seats[i];
      return x
        ? { seatIndex: i, state: 'active', userId: x.user ?? `u-${i}`, stack: x.stack ?? 1000, streetBet: x.bet ?? 0, hasCards: x.cards ?? true, holeCards: x.hole ?? null, connected: true }
        : { seatIndex: i, state: 'empty', stack: 0, streetBet: 0, hasCards: false, connected: false };
    }),
    hand: {
      id: o.id ?? 'h-1',
      seq: o.seq ?? 1,
      stage: o.stage ?? 'flop',
      board: o.board ?? [],
      potTotal: o.potTotal ?? 0,
      buttonSeat: o.button ?? 0,
      pots: [],
      result: o.winners ? { winners: o.winners, showdown: [] } : null,
    },
  } as unknown as TableView;
}

let cueId = 0;
const batch = (...cues: TableCue[]): StageCue[] => cues.map((cue) => ({ id: ++cueId, cue }));
const act = (seatIndex: number, type: ActionType, amount = 0): TableCue => ({ kind: 'action', seatIndex, type, amount });

/**
 * The showdown's scene as a page on time draws it: where it stands at the start and at each moment its timers redraw.
 * (A page held up is drawn where the clock stands then, and can pass a short phase by: the E2E holds such a page to the
 * title, the hands and the result, but one it measured held up across them. That a page on time draws every phase is the
 * plan's.)
 */
const onTime = (p: Plan, v: TableView) =>
  [0, ...boundaries(p)].map((t) => stagedAt(p, t, v)?.cine ?? null).filter((c, i, all): c is NonNullable<typeof c> => !!c && c !== all[i - 1]);
const EVERY_PHASE = ['dimming', 'title', 'reveal', 'highlight', 'settlement', 'restore'];
const FLOP: Card[] = ['Ah', 'Kd', '7c'];

/** The chips the table shows at `t` of `p` over `v`, as TableScene draws them: stacks, bets, the pot and chips in the air. */
function shown(p: Plan | null, t: number, v: TableView): number {
  const st = stagedAt(p, t, v);
  const settled = v.hand?.stage === 'settled';
  let sum = st?.pot ?? collected(v);
  for (const x of v.seats) sum += (st?.stacks[x.seatIndex] ?? x.stack) + (st?.bets[x.seatIndex] ?? (settled ? 0 : x.streetBet));
  if (st) for (const f of p!.flights) if (f.at <= t && t < f.at + f.dur) sum += f.amount;
  return sum;
}
const chips = (v: TableView) => shown(null, 0, v);
/** A plan's recordings (the table's own sounds), without the layers under them. */
const recorded = (xs: PlanSound[]) => xs.filter((x) => !isTableLayer(x.id));
/** Its layers: the check's knocks, chips landing. */
const layers = (xs: PlanSound[]) => xs.filter((x) => isTableLayer(x.id));
/** Every moment a plan's scene can change, and either side of it. */
const moments = (p: Plan) => [...new Set([0, ...boundaries(p), ...p.flights.flatMap((f) => [f.at, f.at + f.dur])].flatMap((a) => [a - 1, a, a + 1]))].filter((a) => a >= 0 && a < p.end);

describe('staging: chips', () => {
  it('slides each street bet into the pot with its own amount (never a fixed chip), after the call lands', () => {
    // Flop: seat 1 bet 50 into a pot of 100, seat 2 calls; the turn comes.
    const prev = view({ seq: 5, board: FLOP, potTotal: 150, seats: { 1: { bet: 50 }, 2: {} } });
    const next = view({ seq: 7, stage: 'turn', board: [...FLOP, '2s'], potTotal: 200, seats: { 1: {}, 2: {} } });
    const p = plan(prev, batch(act(2, 'call', 50), { kind: 'street', stage: 'turn', cards: ['2s'] }), next, 2)!;
    expect(p).not.toBeNull();
    expect(p.flights.map((f) => [f.kind, f.seat, f.amount])).toEqual([
      ['bet', 2, 50],
      ['sweep', 1, 50],
      ['sweep', 2, 50],
    ]);
    const call = p.flights[0]!;
    const sweep = p.flights[1]!;
    // The call shows in front of seat 2 only once it lands, and both bets leave before the pot counts them.
    expect(stagedAt(p, 0, next)!).toMatchObject({ bets: { 1: 50, 2: 0 }, pot: 100, board: 3 });
    expect(stagedAt(p, call.at + call.dur, next)!.bets[2]).toBe(50);
    expect(stagedAt(p, sweep.at, next)!).toMatchObject({ bets: { 1: 0, 2: 0 }, pot: 100 });
    expect(stagedAt(p, sweep.at + sweep.dur, next)!.pot).toBe(200);
    expect(p.board!.at[0]).toBeGreaterThanOrEqual(sweep.at + sweep.dur);
    expect(stagedAt(p, p.end, next)).toBeNull();
    // The call, its chips 150 ms on (quieter); the street's switch, then its card's one sound as it turns, 300 ms on.
    expect(recorded(p.sounds).map((x) => x.id)).toEqual(['action_call', 'chip', 'switch', 'card_distribute']);
    const [called, chip, sw, card] = recorded(p.sounds);
    // Under them, chips clink as they land: the call at its spot (a little under), the street's bets in the pot once
    // (not once per seat).
    expect(layers(p.sounds)).toEqual([
      { at: call.at + call.dur, id: 'legacy_chip', scale: 0.8 },
      { at: sweep.at + sweep.dur, id: 'legacy_chip', scale: 1 },
    ]);
    expect(chip).toEqual({ at: called!.at + 150, id: 'chip', scale: 0.5 });
    expect(card!.at).toBe(p.board!.at[0]);
    expect(card!.at - sw!.at).toBe(300);
    expect(sw!.at).toBeGreaterThanOrEqual(call.at + call.dur);
  });

  it('pays each winner once, with what they won, side pots first; the pot empties as they leave', () => {
    // River: seat 3 (short) all in for 100 earlier; seats 1 and 2 bet 300 each this street. Seat 3 wins the main pot,
    // seat 1 the side pot.
    const prev = view({ seq: 9, stage: 'river', board: [...FLOP, '2s', '9d'], potTotal: 900, seats: { 1: { bet: 300 }, 2: {}, 3: { stack: 0 } } });
    const winners = [
      { seatIndex: 3, amount: 300, potIds: ['pot-main-0'] },
      { seatIndex: 1, amount: 900, potIds: ['pot-side-1'] },
    ];
    const next = view({ seq: 11, stage: 'settled', board: prev.hand!.board, potTotal: 1200, seats: { 1: { stack: 1600 }, 2: { stack: 700 }, 3: { stack: 300 } }, winners });
    const cues = batch(act(2, 'call', 300), { kind: 'showdown' }, { kind: 'payout', seatIndex: 3, amount: 300 }, { kind: 'payout', seatIndex: 1, amount: 900 }, { kind: 'handEnd' });
    const p = plan(prev, cues, next, 2)!;
    expect(p).not.toBeNull();
    const pays = p.flights.filter((f) => f.kind === 'payout');
    expect(pays.map((f) => [f.seat, f.amount])).toEqual([
      [1, 900],
      [3, 300],
    ]);
    expect(pays[1]!.at).toBeGreaterThan(pays[0]!.at);
    const lastPay = pays[1]!;
    expect(stagedAt(p, pays[0]!.at, next)!.pot).toBe(300);
    expect(stagedAt(p, lastPay.at, next)!.pot).toBe(0);
    // A winner's stack waits for its chips; the others' never change.
    expect(stagedAt(p, p.result, next)!.stacks).toEqual({ 1: 700, 3: 0 });
    expect(stagedAt(p, lastPay.at + lastPay.dur, next)!.stacks).toEqual({});
    // The hands show before the result, the result before the chips.
    expect(p.reveal).toBeGreaterThan(0);
    expect(p.result).toBeGreaterThan(p.reveal);
    expect(pays[0]!.at).toBeGreaterThan(p.result);
    // The pot sounds once as its first chips leave (not per payout), the win once for the whole table as the pot
    // empties and the result shows (mine or not); the only chip sound is the call's.
    expect(p.sounds.filter((x) => x.id === 'chip_drop')).toEqual([{ at: pays[0]!.at, id: 'chip_drop', once: 'chip_drop' }]);
    expect(p.sounds.filter((x) => x.id === 'win' || x.id === 'win_awesome')).toEqual([{ at: lastPay.at, id: 'win', once: 'win' }]);
    expect(p.sounds.filter((x) => x.id === 'chip')).toHaveLength(1);
    expect(p.sounds.filter((x) => x.id === 'showdown')).toHaveLength(1);
  });

  it('splits a pot one winner after another, each with their share', () => {
    const prev = view({ seq: 3, stage: 'river', board: [...FLOP, '2s', '9d'], potTotal: 200, seats: { 0: {}, 4: {} } });
    const winners = [
      { seatIndex: 0, amount: 100, potIds: ['pot-main-0'] },
      { seatIndex: 4, amount: 100, potIds: ['pot-main-0'] },
    ];
    const next = view({ seq: 6, stage: 'settled', board: prev.hand!.board, potTotal: 200, seats: { 0: { stack: 1100 }, 4: { stack: 1100 } }, winners });
    const p = plan(prev, batch(act(0, 'check'), act(4, 'check'), { kind: 'showdown' }, { kind: 'payout', seatIndex: 0, amount: 100 }, { kind: 'payout', seatIndex: 4, amount: 100 }), next, 0)!;
    expect(p.flights.map((f) => [f.kind, f.seat, f.amount])).toEqual([
      ['payout', 0, 100],
      ['payout', 4, 100],
    ]);
    expect(p.sounds.filter((x) => x.id === 'win')).toHaveLength(1);
  });

  it('a fold ends the hand: the bets go in, then the one payout, with no showdown', () => {
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 15, seats: { 0: { bet: 5 }, 1: { bet: 10 } } });
    const next = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false }, 1: { stack: 1005 } }, winners: [{ seatIndex: 1, amount: 15, potIds: ['pot-main-0'] }] });
    const p = plan(prev, batch(act(0, 'fold'), { kind: 'payout', seatIndex: 1, amount: 15 }, { kind: 'handEnd' }), next, 1)!;
    expect(p.flights.map((f) => [f.kind, f.seat, f.amount])).toEqual([
      ['sweep', 0, 5],
      ['sweep', 1, 10],
      ['payout', 1, 15],
    ]);
    expect(p.reveal).toBe(0);
    expect(recorded(p.sounds).map((x) => x.id)).toEqual(['action_fold', 'chip_drop', 'win']);
    // The blinds clink once into the pot, the payout once at its winner; a fold neither knocks nor clinks.
    const [, , pay] = p.flights;
    expect(layers(p.sounds)).toEqual([
      { at: p.flights[0]!.at + p.flights[0]!.dur, id: 'legacy_chip', scale: 1 },
      { at: pay!.at + pay!.dur, id: 'legacy_chip', scale: 0.8 },
    ]);
  });

  it('shows the server state at once when a batch does not add up to it', () => {
    const prev = view({ seq: 5, board: FLOP, potTotal: 150, seats: { 1: { bet: 50 }, 2: {} } });
    // A state was missed: the pot is bigger than these cues explain.
    const next = view({ seq: 9, stage: 'turn', board: [...FLOP, '2s'], potTotal: 400, seats: { 1: {}, 2: {} } });
    expect(plan(prev, batch(act(2, 'call', 50), { kind: 'street', stage: 'turn', cards: ['2s'] }), next, 2)).toBeNull();
    // Or a street with the wrong number of cards.
    const short = view({ seq: 7, stage: 'turn', board: FLOP, potTotal: 200, seats: { 1: {}, 2: {} } });
    expect(plan(prev, batch(act(2, 'call', 50), { kind: 'street', stage: 'turn', cards: ['2s'] }), short, 2)).toBeNull();
  });

  it('stages nothing for a hand already over, another hand, too many cues or a first sight', () => {
    const settled = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 1015 }, 1: {} }, winners: [{ seatIndex: 0, amount: 15, potIds: ['pot-main-0'] }] });
    expect(plan(settled, batch({ kind: 'payout', seatIndex: 0, amount: 15 }), settled, 0)).toBeNull();
    const other = view({ id: 'h-2', seq: 7, potTotal: 0, seats: { 0: {}, 1: {} } });
    expect(plan(settled, batch(act(0, 'check')), other, 0)).toBeNull();
    const prev = view({ seq: 5, seats: { 0: {}, 1: {} } });
    expect(plan(prev, batch(...Array.from({ length: MAX_CUES + 1 }, () => act(0, 'check'))), prev, 0)).toBeNull();
    expect(plan(null, batch(act(0, 'check')), prev, 0)).toBeNull();
    // Seats taken or left are not the scene's to stage.
    expect(plan(prev, batch({ kind: 'seat', seatIndex: 3, nickname: 'x' }), prev, 0)).toBeNull();
  });

  it('a stack held for its payout shows at once once something else changed it (a top-up)', () => {
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 15, seats: { 0: { bet: 5 }, 1: { bet: 10 } } });
    const next = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false }, 1: { stack: 1005 } }, winners: [{ seatIndex: 1, amount: 15, potIds: ['pot-main-0'] }] });
    const p = plan(prev, batch(act(0, 'fold'), { kind: 'payout', seatIndex: 1, amount: 15 }), next, 1)!;
    expect(stagedAt(p, p.result, next)!.stacks).toEqual({ 1: 990 });
    const toppedUp = view({ seq: 6, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995 }, 1: { stack: 2000 } } });
    expect(stagedAt(p, p.result, toppedUp)!.stacks).toEqual({});
  });

  it('never shows a chip twice: a settled batch whose payouts are held back (an Academy question) is not staged beside stacks that already hold them', () => {
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 15, seats: { 0: { bet: 5, stack: 995 }, 1: { bet: 10, stack: 990 } } });
    const next = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false }, 1: { stack: 1005 } }, winners: [{ seatIndex: 1, amount: 15, potIds: ['pot-main-0'] }] });
    const p = plan(prev, batch(act(0, 'fold'), { kind: 'handEnd' }), next, 1);
    // The stacks already hold the pot: the scene shows the state at once, with the pot gone.
    expect(p).toBeNull();
    expect(shown(p, 0, next)).toBe(chips(next));
  });

  it('ends what it stages at a seat its winner left or someone else took, but not for a seat taken elsewhere', () => {
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 15, seats: { 0: { bet: 5, stack: 995 }, 1: { bet: 10, stack: 990 } } });
    const winners = [{ seatIndex: 1, amount: 15, potIds: ['pot-main-0'] }];
    const next = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false }, 1: { stack: 1005 } }, winners });
    const p = plan(prev, batch(act(0, 'fold'), { kind: 'payout', seatIndex: 1, amount: 15 }, { kind: 'handEnd' }), next, 0)!;
    const t = p.flights.find((f) => f.kind === 'payout')!.at + 1;
    expect(stagedAt(p, t, next)).not.toBeNull();
    // The same hand, the same step (no cue explains it): the winner stood up while the chips were on their way...
    const left = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false } }, winners });
    expect(stagedAt(p, t, left)).toBeNull();
    // ...or someone else sat down there, with as many chips.
    const taken = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false }, 1: { stack: 1005, user: 'u-new' } }, winners });
    expect(stagedAt(p, t, taken)).toBeNull();
    const elsewhere = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false }, 1: { stack: 1005 }, 4: { stack: 500, cards: false } }, winners });
    expect(stagedAt(p, t, elsewhere)).not.toBeNull();
  });

  it('a player the room stood up after the result (out of chips) stays in the scene of that hand, and only there', () => {
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 200, seats: { 0: { bet: 100, stack: 0 }, 1: { bet: 100, stack: 900 } } });
    const winners = [{ seatIndex: 1, amount: 200, potIds: ['pot-main-0'] }];
    const next = view({ seq: 5, stage: 'settled', potTotal: 200, seats: { 0: { stack: 0 }, 1: { stack: 1100 } }, winners });
    const p = plan(prev, batch({ kind: 'showdown' }, { kind: 'payout', seatIndex: 1, amount: 200 }, { kind: 'handEnd' }), next, 1)!;
    expect(p.cine).not.toBeNull();
    expect(onTime(p, next), 'a page on time draws every phase of the scene, once each, in order').toEqual(EVERY_PHASE);
    const t = p.cine!.title + 1;
    // The loser stood up: the state alone ends the plan, the state with the seat held does not.
    const left = view({ seq: 5, stage: 'settled', potTotal: 200, seats: { 1: { stack: 1100 } }, winners });
    expect(stagedAt(p, t, left)).toBeNull();
    const held = holdSeats(next, left);
    expect(held.seats[0]).toBe(next.seats[0]);
    expect(held.seats[1]).toBe(left.seats[1]);
    expect(stagedAt(p, t, held)?.cine).toBe('title');
    // Nobody left: the state itself. A seat someone else took is theirs; another hand holds nothing.
    expect(holdSeats(next, next)).toBe(next);
    const taken = view({ seq: 5, stage: 'settled', potTotal: 200, seats: { 0: { stack: 500, user: 'u-new' }, 1: { stack: 1100 } }, winners });
    expect(holdSeats(next, taken)).toBe(taken);
    expect(stagedAt(p, t, holdSeats(next, taken))).toBeNull();
    const after = view({ id: 'h-2', seq: 1, stage: 'preflop', seats: { 1: { stack: 1100 } } });
    expect(holdSeats(next, after)).toBe(after);
  });

  it('stages nothing at a seat whose player changed within the batch itself: the chips are not for whoever sits there now', () => {
    // The winner stood up and someone else sat down there before the batch reached the table.
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 15, seats: { 0: { bet: 5, stack: 995 }, 1: { bet: 10, stack: 990 } } });
    const winners = [{ seatIndex: 1, amount: 15, potIds: ['pot-main-0'] }];
    const cues = batch(act(0, 'fold'), { kind: 'payout', seatIndex: 1, amount: 15 }, { kind: 'handEnd' });
    const taken = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false }, 1: { stack: 1005, user: 'u-new' } }, winners });
    expect(plan(prev, cues, taken, 0)).toBeNull();
    expect(shown(plan(prev, cues, taken, 0), 0, taken)).toBe(chips(taken));
    // A seat taken elsewhere still lets it play out.
    const elsewhere = view({ seq: 5, stage: 'settled', potTotal: 15, seats: { 0: { stack: 995, cards: false }, 1: { stack: 1005 }, 4: { stack: 500, cards: false } }, winners });
    expect(plan(prev, cues, elsewhere, 0)).not.toBeNull();
  });

  it('a run-out squeezed into its budget still lands every chip exactly when it counts: never in two places, never missing', () => {
    // Preflop all in and two calls, the board run out, a three-way split: longer than the budget, so the plan is scaled.
    const prev = view({ seq: 3, stage: 'preflop', potTotal: 15, seats: { 1: { bet: 5, stack: 995 }, 2: { bet: 10, stack: 990 }, 3: {} } });
    const winners = [1, 2, 3].map((seatIndex) => ({ seatIndex, amount: 1000, potIds: ['pot-main-0'] }));
    const next = view({ seq: 12, stage: 'settled', board: [...FLOP, '2s', '9d'], potTotal: 3000, seats: { 1: {}, 2: {}, 3: {} }, winners });
    const cues = batch(
      act(3, 'allin', 1000),
      act(1, 'call', 995),
      act(2, 'call', 990),
      { kind: 'street', stage: 'flop', cards: FLOP },
      { kind: 'street', stage: 'turn', cards: ['2s'] },
      { kind: 'street', stage: 'river', cards: ['9d'] },
      { kind: 'showdown' },
      ...winners.map((w): TableCue => ({ kind: 'payout', seatIndex: w.seatIndex, amount: w.amount })),
      { kind: 'handEnd' },
    );
    const p = plan(prev, cues, next, 1)!;
    // (A run-out's plan: its own budget.)
    expect(p.end).toBe(RUNOUT_BUDGET);
    // Until the last bet lands a stack may already show it gone; from then on every chip is somewhere, once.
    const lastBet = Math.max(...p.flights.filter((f) => f.kind === 'bet').map((f) => f.at + f.dur));
    for (const t of moments(p)) {
      if (t >= lastBet) expect(shown(p, t, next), `t=${t}`).toBe(chips(next));
      else expect(shown(p, t, next), `t=${t}`).toBeLessThanOrEqual(chips(next));
    }
  });

  it('a winner of two pots gets one payout with both, and the stack waits for all of it', () => {
    // As in the side-pot hand above, but seat 1 wins both pots (were the engine to pay them one by one).
    const prev = view({ seq: 9, stage: 'river', board: [...FLOP, '2s', '9d'], potTotal: 900, seats: { 1: { bet: 300, stack: 700 }, 2: {}, 3: { stack: 0 } } });
    const winners = [{ seatIndex: 1, amount: 1200, potIds: ['pot-main-0', 'pot-side-1'] }];
    const next = view({ seq: 11, stage: 'settled', board: prev.hand!.board, potTotal: 1200, seats: { 1: { stack: 1900 }, 2: { stack: 700 }, 3: { stack: 0 } }, winners });
    const cues = batch(act(2, 'call', 300), { kind: 'showdown' }, { kind: 'payout', seatIndex: 1, amount: 300 }, { kind: 'payout', seatIndex: 1, amount: 900 }, { kind: 'handEnd' });
    const p = plan(prev, cues, next, 1)!;
    expect(p.flights.filter((f) => f.kind === 'payout').map((f) => [f.seat, f.amount])).toEqual([[1, 1200]]);
    expect(stagedAt(p, p.result, next)!.stacks).toEqual({ 1: 700 });
    expect(p.sounds.filter((x) => x.id === 'win')).toHaveLength(1);
    for (const t of moments(p)) if (t >= p.result) expect(shown(p, t, next), `t=${t}`).toBe(chips(next));
  });
});

describe('staging: chips nobody called', () => {
  it('a raise everyone folds to: the raise above the call goes straight back from its spot, only the blinds go through the pot', () => {
    // Seat 0 raised to 40 over the blinds (5, 10); seat 1 folded, seat 2 folds now.
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 55, seats: { 0: { bet: 40, stack: 960 }, 1: { bet: 5, stack: 995, cards: false }, 2: { bet: 10, stack: 990 } } });
    const next = view({ seq: 5, stage: 'settled', potTotal: 55, seats: { 0: { stack: 1015 }, 1: { stack: 995, cards: false }, 2: { stack: 990, cards: false } }, winners: [{ seatIndex: 0, amount: 55, potIds: ['pot-main-0'] }] });
    const p = plan(prev, batch(act(2, 'fold'), { kind: 'returned', seatIndex: 0, amount: 30 }, { kind: 'payout', seatIndex: 0, amount: 25 }, { kind: 'handEnd' }), next, 0)!;
    expect(p).not.toBeNull();
    expect(p.flights.map((f) => [f.kind, f.seat, f.amount])).toEqual([
      ['return', 0, 30],
      ['sweep', 0, 10],
      ['sweep', 1, 5],
      ['sweep', 2, 10],
      ['payout', 0, 25],
    ]);
    const back = p.flights[0]!;
    const pay = p.flights.at(-1)!;
    // Back before anything goes to the pot; the bet in front of the seat shrinks to the call as it leaves.
    expect(back.at + back.dur).toBeLessThanOrEqual(p.flights[1]!.at);
    expect(stagedAt(p, back.at, next)!.bets[0]).toBe(10);
    // The stack shows what it had, then the chips back, then the pot won.
    expect(stagedAt(p, 0, next)!.stacks[0]).toBe(960);
    expect(stagedAt(p, back.at + back.dur, next)!.stacks[0]).toBe(990);
    expect(stagedAt(p, pay.at + pay.dur, next)!.stacks[0]).toBeUndefined();
    expect(recorded(p.sounds).map((x) => x.id)).toEqual(['action_fold', 'chip', 'chip_drop', 'win']);
    expect(recorded(p.sounds)[1]).toEqual({ at: back.at + back.dur, id: 'chip', scale: 0.5 });
    // The chips back clink as they reach the seat (with the chip recording), the blinds once in the pot, the pot once
    // at its winner.
    expect(layers(p.sounds)).toEqual([
      { at: back.at + back.dur, id: 'legacy_chip', scale: 0.8 },
      { at: p.flights[1]!.at + p.flights[1]!.dur, id: 'legacy_chip', scale: 1 },
      { at: pay.at + pay.dur, id: 'legacy_chip', scale: 0.8 },
    ]);
    const total = chips(next);
    for (const t of moments(p)) expect(shown(p, t, next), `t=${t}`).toBe(total);
  });

  it('a covering all-in that loses: its excess goes back before the run-out, the winner alone is paid (its chips back are no win)', () => {
    // Heads-up preflop: seat 0 all in for 1000, seat 1 calls all in for 500 and wins.
    const prev = view({ seq: 3, stage: 'preflop', potTotal: 1010, seats: { 0: { bet: 1000, stack: 0 }, 1: { bet: 10, stack: 490 } } });
    const board: Card[] = [...FLOP, '2s', '9d'];
    const winners = [
      { seatIndex: 1, amount: 1000, potIds: ['pot-main-0'] },
      { seatIndex: 0, amount: 500, potIds: ['pot-side-1'] },
    ];
    const next = view({ seq: 9, stage: 'settled', board, potTotal: 1500, seats: { 0: { stack: 500 }, 1: { stack: 1000 } }, winners });
    const cues = batch(
      act(1, 'allin', 490),
      { kind: 'returned', seatIndex: 0, amount: 500 },
      { kind: 'street', stage: 'flop', cards: FLOP },
      { kind: 'street', stage: 'turn', cards: ['2s'] },
      { kind: 'street', stage: 'river', cards: ['9d'] },
      { kind: 'showdown' },
      { kind: 'payout', seatIndex: 1, amount: 1000 },
      { kind: 'handEnd' },
    );
    const p = plan(prev, cues, next, 0)!;
    expect(p).not.toBeNull();
    expect(p.end).toBeLessThanOrEqual(RUNOUT_BUDGET);
    expect(p.flights.map((f) => [f.kind, f.seat, f.amount])).toEqual([
      ['bet', 1, 490],
      ['return', 0, 500],
      ['sweep', 0, 500],
      ['sweep', 1, 500],
      ['payout', 1, 1000],
    ]);
    const back = p.flights[1]!;
    expect(back.at + back.dur).toBeLessThanOrEqual(p.board!.at[0]!);
    expect(stagedAt(p, 0, next)!.stacks).toEqual({ 0: 0, 1: 0 });
    expect(stagedAt(p, back.at + back.dur, next)!.stacks).toEqual({ 1: 0 });
    expect(boundaries(p)).toContain(back.at + back.dur);
    // The chips back sound as chips as they land; the one win is the winner's pot, once for the table.
    expect(p.sounds.filter((x) => x.id === 'chip' && x.at === back.at + back.dur)).toHaveLength(1);
    expect(p.sounds.filter((x) => x.id === 'win' || x.id === 'win_awesome')).toHaveLength(1);
    const lastBet = p.flights[0]!.at + p.flights[0]!.dur;
    for (const t of moments(p)) {
      if (t >= lastBet) expect(shown(p, t, next), `t=${t}`).toBe(chips(next));
      else expect(shown(p, t, next), `t=${t}`).toBeLessThanOrEqual(chips(next));
    }
  });

  it('chips handed back that are not in front of the seat do not add up: the state shows at once', () => {
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 55, seats: { 0: { bet: 40, stack: 960 }, 1: { bet: 5, stack: 995, cards: false }, 2: { bet: 10, stack: 990 } } });
    const next = view({ seq: 5, stage: 'settled', potTotal: 55, seats: { 0: { stack: 1015 }, 1: { stack: 995, cards: false }, 2: { stack: 990, cards: false } }, winners: [{ seatIndex: 0, amount: 55, potIds: ['pot-main-0'] }] });
    expect(plan(prev, batch(act(2, 'fold'), { kind: 'returned', seatIndex: 0, amount: 45 }, { kind: 'payout', seatIndex: 0, amount: 10 }), next, 0)).toBeNull();
    expect(plan(prev, batch(act(2, 'fold'), { kind: 'returned', seatIndex: 2, amount: 30 }, { kind: 'payout', seatIndex: 0, amount: 25 }), next, 0)).toBeNull();
    // An older room without the cue: the payout is the whole pot, as before.
    expect(plan(prev, batch(act(2, 'fold'), { kind: 'payout', seatIndex: 0, amount: 55 }), next, 0)!.flights.map((f) => f.kind)).toEqual(['sweep', 'sweep', 'sweep', 'payout']);
  });

  it('without a plan, chips handed back sound as a chip, not a win', () => {
    const v = view({ stage: 'preflop', seats: { 0: {}, 1: {} } });
    expect(quickSounds(batch({ kind: 'returned', seatIndex: 0, amount: 30 }), v)).toEqual([{ at: 0, id: 'chip', scale: 0.5 }]);
  });
});

describe('staging: cards', () => {
  it('an all-in run-out shows the hands first, then each street in turn, then the result, within the budget', () => {
    const prev = view({ seq: 3, stage: 'preflop', potTotal: 1010, seats: { 0: { bet: 1000, stack: 0 }, 1: { bet: 10, stack: 990 } } });
    const board: Card[] = [...FLOP, '2s', '9d'];
    const next = view({ seq: 9, stage: 'settled', board, potTotal: 2000, seats: { 0: { stack: 2000 }, 1: { stack: 0 } }, winners: [{ seatIndex: 0, amount: 2000, potIds: ['pot-main-0'] }] });
    const cues = batch(
      act(1, 'call', 990),
      { kind: 'street', stage: 'flop', cards: FLOP },
      { kind: 'street', stage: 'turn', cards: ['2s'] },
      { kind: 'street', stage: 'river', cards: ['9d'] },
      { kind: 'showdown' },
      { kind: 'payout', seatIndex: 0, amount: 2000 },
      { kind: 'handEnd' },
    );
    const p = plan(prev, cues, next, 1)!;
    expect(p).not.toBeNull();
    expect(p.end).toBeLessThanOrEqual(RUNOUT_BUDGET);
    const [f1, f2, f3, turn, river] = p.board!.at;
    // Sounds: the showdown once, as the run-out starts (before any card); each street its switch, then one card sound
    // as its first card turns, the river's louder; the river ticks (its own voice) from its switch until its card.
    const at = (id: string) => p.sounds.filter((x) => x.id === id && !x.stop).map((x) => x.at);
    expect(p.sounds.filter((x) => x.id === 'showdown')).toEqual([{ at: p.cine!.title, id: 'showdown', once: 'showdown' }]);
    expect(p.cine!.title).toBeLessThan(f1!);
    expect(at('card_distribute')).toEqual([f1, turn, river]);
    expect(p.sounds.find((x) => x.id === 'card_distribute' && x.at === river)!.scale).toBe(1.2);
    const sws = at('switch');
    expect(sws).toHaveLength(3);
    expect(sws.every((a, i) => a < [f1!, turn!, river!][i]!)).toBe(true);
    const ticks = p.sounds.filter((x) => x.id === 'ticker');
    expect(ticks).toEqual([
      { at: sws[2], id: 'ticker', scale: 0.6, owner: 'runout' },
      { at: river, id: 'ticker', owner: 'runout', stop: true },
    ]);
    // The win after the river, never before: as the pot empties.
    expect(at('win')[0]).toBeGreaterThan(river!);
    expect(p.board!.from).toBe(0);
    expect(p.reveal).toBeLessThan(f1!);
    expect(f1! < f2! && f2! < f3! && f3! < turn! && turn! < river!).toBe(true);
    // Streets of a run-out come well apart, the cards of one street close together.
    expect(turn! - f3!).toBeGreaterThan(f2! - f1!);
    expect(p.result).toBeGreaterThan(river!);
    expect(stagedAt(p, p.reveal - 1, next)!).toMatchObject({ board: 0, reveal: false, result: false });
    expect(stagedAt(p, turn!, next)!).toMatchObject({ board: 4, reveal: true, result: false });
    expect(stagedAt(p, p.result, next)!).toMatchObject({ board: 5, result: true });
    // The next state for the hand (a seat left) does not change where it ends; the timers redraw at each step.
    expect(sig(next)).toBe(p.final);
    expect(boundaries(p)).toContain(p.result);
    expect(boundaries(p).at(-1)).toBe(p.end);
    expect(onTime(p, next), 'a page on time draws every phase of the run-out scene, once each, in order').toEqual(EVERY_PHASE);
  });

  it('deals clockwise from the seat after the button, a round of first cards then the second, within a second', () => {
    const v = view({ stage: 'preflop', button: 3, seats: { 0: {}, 1: { cards: false }, 3: {}, 4: {}, 5: {} } });
    const d = dealDelays(v);
    expect(Object.keys(d).map(Number)).toEqual(expect.arrayContaining([0, 3, 4, 5]));
    expect(d[1]).toBeUndefined();
    const order = Object.entries(d).sort((a, b) => a[1][0] - b[1][0]).map(([k]) => Number(k));
    expect(order).toEqual([4, 5, 0, 3]);
    const last = Math.max(...Object.values(d).map((x) => x[1]));
    expect(last).toBeLessThan(1000);
    expect(Math.min(...Object.values(d).map((x) => x[1]))).toBeGreaterThan(Math.max(...Object.values(d).map((x) => x[0])));
    const p = plan(null, batch({ kind: 'handStart', handNumber: 2 }, { kind: 'deal' }), v, 0)!;
    expect(p.flights).toEqual([]);
    // The hand's start and the shuffle at once, the cards' one sound (not per card or round) 800 ms after the shuffle.
    expect(p.sounds).toEqual([
      { at: 0, id: 'game_start', once: 'start' },
      { at: 0, id: 'card_shuffle' },
      { at: 800, id: 'card_distribute' },
    ]);
    expect(stagedAt(p, 0, v)!).toMatchObject({ bets: {}, pot: null, board: null, reveal: true, result: true });
  });
});

describe('staging: sounds without a plan', () => {
  it('keeps the two that matter most, once each', () => {
    const cues = batch(act(1, 'call', 10), act(2, 'call', 10), act(3, 'raise', 40), { kind: 'street', stage: 'flop', cards: FLOP }, { kind: 'payout', seatIndex: 0, amount: 10 });
    const settled = view({ stage: 'settled', board: FLOP, seats: { 0: {}, 1: {} }, winners: [{ seatIndex: 0, amount: 70, potIds: ['pot-main-0'] }] });
    const ids = (v: TableView, c: StageCue[]) => quickSounds(c, v).map((x) => x.id);
    expect(ids(settled, cues)).toEqual(['win', 'action_raise']);
    expect(quickSounds(cues, settled)[0]).toEqual({ at: 0, id: 'win', once: 'win' });
    // A hand not settled has no win yet.
    expect(ids(view({ seats: { 0: {} } }), cues)).toEqual(['action_raise', 'action_call']);
    // Two checks: the check once, its knocks with it (one moment, not two of the two kept).
    expect(ids(view({ seats: { 0: {} } }), batch(act(1, 'check'), act(2, 'check')))).toEqual(['action_check', 'legacy_check']);
    expect(ids(view({ seats: { 0: {} } }), batch({ kind: 'seat', seatIndex: 1, nickname: 'x' }))).toEqual([]);
    // A type outside the six sounds nothing.
    expect(ids(view({ seats: { 0: {} } }), batch(act(1, 'post' as ActionType, 10)))).toEqual([]);
  });
});

/** Where `p`'s chips clink (legacy_chip), and where each of its flights of `kind` lands. */
const clinks = (p: Plan) => p.sounds.filter((x) => x.id === 'legacy_chip');
const lands = (p: Plan, kind: string) => p.flights.filter((f) => f.kind === kind).map((f) => f.at + f.dur);

describe('staging: the legacy layers (the check knock, chips landing)', () => {
  it('a check knocks once, at its moment, its word just after; two checks knock twice, never more', () => {
    const prev = view({ seq: 5, board: FLOP, potTotal: 100, seats: { 1: {}, 2: {} } });
    const next = view({ seq: 7, board: FLOP, potTotal: 100, seats: { 1: {}, 2: {} } });
    const p = plan(prev, batch(act(1, 'check'), act(2, 'check')), next, 0)!;
    expect(p).not.toBeNull();
    const checks = p.sounds.filter((x) => x.id === 'action_check');
    const knocks = p.sounds.filter((x) => x.id === 'legacy_check');
    expect(checks).toHaveLength(2);
    expect(knocks).toEqual(checks.map((c) => ({ at: c.at - CHECK_VOICE_AFTER, id: 'legacy_check', scale: KNOCK })));
    // Each check's knocks are their own: the second check's come after the first's are over (the mixer's gap for them).
    expect(knocks[1]!.at - knocks[0]!.at).toBeGreaterThanOrEqual(GAP_MS.check);
    // A check puts no chips in: nothing lands, nothing clinks.
    expect(p.flights).toEqual([]);
    expect(clinks(p)).toEqual([]);
  });

  it('only a check knocks: a fold, call, bet, raise or all-in has its own sound and chips, no knock', () => {
    expect(actionSounds('check', 0, 120)).toEqual([
      { at: 120 + CHECK_VOICE_AFTER, id: 'action_check', lag: CHECK_VOICE_AFTER },
      { at: 120, id: 'legacy_check', scale: KNOCK },
    ]);
    for (const type of ['fold', 'call', 'bet', 'raise', 'allin'] as const) {
      const xs = actionSounds(type, type === 'fold' ? 0 : 50, 0);
      expect(xs.map((x) => x.id), type).not.toContain('legacy_check');
      // The chips landing are the flight's (plan), never the action's.
      expect(xs.map((x) => x.id), type).not.toContain('legacy_chip');
    }
    expect(actionSounds('post', 10, 0)).toEqual([]);
  });

  it("the knocks are over before the check's word is heard, and stay so in a plan squeezed into its budget", () => {
    // action_check.mp3 is silent for its first ~75 ms (ffmpeg, 10 ms RMS: -54 dBFS at 70 ms, -35 at 80, -13 by 120);
    // the engine's two knocks last LENGTH_MS.check from their start.
    const WORD_ONSET = 70;
    expect(CHECK_VOICE_AFTER + WORD_ONSET).toBeGreaterThanOrEqual(LENGTH_MS.check);
    // And short of the next action (a check's step in a plan is 160 ms), so a run of checks keeps its order.
    expect(CHECK_VOICE_AFTER).toBeLessThan(160);
    // A batch too long for its budget: everything moves closer, never a word onto its knocks.
    const seats = { 1: {}, 2: {}, 3: {}, 4: {}, 5: {}, 6: {} };
    const checks = Array.from({ length: 30 }, (_, i) => act((i % 6) + 1, 'check'));
    const p = plan(view({ seq: 5, board: FLOP, potTotal: 100, seats }), batch(...checks), view({ seq: 5 + checks.length, board: FLOP, potTotal: 100, seats }), 0)!;
    expect(p).not.toBeNull();
    expect(p.end).toBeLessThanOrEqual(BUDGET);
    const words = p.sounds.filter((x) => x.id === 'action_check').map((x) => x.at);
    const knocks = p.sounds.filter((x) => x.id === 'legacy_check').map((x) => x.at);
    expect(words).toHaveLength(30);
    expect(words).toEqual(knocks.map((at) => at + CHECK_VOICE_AFTER));
  });

  it('a bet, raise, all-in or call clinks once as its chips land at its spot, a little under', () => {
    const prev = view({ seq: 5, board: FLOP, potTotal: 100, seats: { 1: {}, 2: {}, 3: {}, 4: {} } });
    const next = view({ seq: 9, board: FLOP, potTotal: 2300, seats: { 1: { bet: 50, stack: 950 }, 2: { bet: 150, stack: 850 }, 3: { bet: 1000, stack: 0 }, 4: { bet: 1000, stack: 0 } } });
    const p = plan(prev, batch(act(1, 'bet', 50), act(2, 'raise', 150), act(3, 'allin', 1000), act(4, 'call', 1000)), next, 0)!;
    expect(p).not.toBeNull();
    expect(p.flights.map((f) => f.kind)).toEqual(['bet', 'bet', 'bet', 'bet']);
    expect(clinks(p)).toEqual(lands(p, 'bet').map((at) => ({ at, id: 'legacy_chip', scale: 0.8 })));
    expect(p.sounds.filter((x) => x.id === 'legacy_check')).toEqual([]);
    // The recordings are as they were: each action's own, then its chips (the all-in's own).
    expect(recorded(p.sounds).map((x) => x.id)).toEqual(['action_bet', 'chip', 'action_raise', 'chip', 'action_allin', 'chip_allin', 'action_call', 'chip']);
  });

  it("a street's bets clink once into the pot, however many seats they came from", () => {
    const prev = view({ seq: 5, board: FLOP, potTotal: 600, seats: { 0: { bet: 100 }, 1: { bet: 100 }, 2: { bet: 100 }, 3: { bet: 100 }, 4: {} } });
    const next = view({ seq: 7, stage: 'turn', board: [...FLOP, '2s'], potTotal: 700, seats: { 0: {}, 1: {}, 2: {}, 3: {}, 4: {} } });
    const p = plan(prev, batch(act(4, 'call', 100), { kind: 'street', stage: 'turn', cards: ['2s'] }), next, 0)!;
    expect(p).not.toBeNull();
    expect(p.flights.filter((f) => f.kind === 'sweep')).toHaveLength(5);
    expect(clinks(p)).toEqual([
      { at: lands(p, 'bet')[0]!, id: 'legacy_chip', scale: 0.8 },
      { at: Math.max(...lands(p, 'sweep')), id: 'legacy_chip', scale: 1 },
    ]);
  });

  it('each winner clinks once as the payout lands (side pots, a winner of two pots), a pot split six ways no more than four times', () => {
    // Side pots: one clink per winner, not per pot.
    const prev = view({ seq: 9, stage: 'river', board: [...FLOP, '2s', '9d'], potTotal: 900, seats: { 1: { bet: 300, stack: 700 }, 2: {}, 3: { stack: 0 } } });
    const side = (winners: { seatIndex: number; amount: number; potIds: string[] }[], stacks: Record<number, number>) =>
      plan(
        prev,
        batch(act(2, 'call', 300), { kind: 'showdown' }, ...winners.flatMap((w) => w.potIds.map((id): TableCue => ({ kind: 'payout', seatIndex: w.seatIndex, amount: id === 'pot-main-0' ? 300 : 900 }))), { kind: 'handEnd' }),
        view({ seq: 11, stage: 'settled', board: prev.hand!.board, potTotal: 1200, seats: { 1: { stack: stacks[1] }, 2: { stack: 700 }, 3: { stack: stacks[3] } }, winners }),
        1,
      )!;
    const two = side(
      [
        { seatIndex: 3, amount: 300, potIds: ['pot-main-0'] },
        { seatIndex: 1, amount: 900, potIds: ['pot-side-1'] },
      ],
      { 1: 1600, 3: 300 },
    );
    expect(two).not.toBeNull();
    const pays = (p: Plan) => clinks(p).filter((x) => lands(p, 'payout').includes(x.at));
    expect(pays(two)).toEqual(lands(two, 'payout').map((at) => ({ at, id: 'legacy_chip', scale: 0.8 })));
    expect(pays(two)).toHaveLength(2);
    const both = side([{ seatIndex: 1, amount: 1200, potIds: ['pot-main-0', 'pot-side-1'] }], { 1: 1900, 3: 0 });
    expect(both).not.toBeNull();
    expect(pays(both)).toHaveLength(1);
    // The win and the pot's sound are as they were: once each.
    for (const p of [two, both]) {
      expect(p.sounds.filter((x) => x.id === 'win' || x.id === 'win_awesome')).toHaveLength(1);
      expect(p.sounds.filter((x) => x.id === 'chip_drop')).toHaveLength(1);
    }

    // Six ways: the first four clink, 130 ms apart (wider than the engine's 50 ms between chips).
    const seats = [0, 1, 2, 3, 4, 5];
    const winners = seats.map((seatIndex) => ({ seatIndex, amount: 100, potIds: ['pot-main-0'] }));
    const p = plan(
      view({ seq: 3, stage: 'river', board: [...FLOP, '2s', '9d'], potTotal: 600, seats: Object.fromEntries(seats.map((i) => [i, {}])) }),
      batch(act(0, 'check'), { kind: 'showdown' }, ...winners.map((w): TableCue => ({ kind: 'payout', seatIndex: w.seatIndex, amount: 100 })), { kind: 'handEnd' }),
      view({ seq: 6, stage: 'settled', board: [...FLOP, '2s', '9d'], potTotal: 600, seats: Object.fromEntries(seats.map((i) => [i, { stack: 1100 }])), winners }),
      0,
    )!;
    expect(p).not.toBeNull();
    expect(p.flights.filter((f) => f.kind === 'payout')).toHaveLength(6);
    const six = clinks(p);
    expect(six).toEqual(lands(p, 'payout').slice(0, 4).map((at) => ({ at, id: 'legacy_chip', scale: 0.8 })));
    for (let i = 1; i < six.length; i++) expect(six[i]!.at - six[i - 1]!.at).toBeGreaterThanOrEqual(130);
    expect(p.sounds.filter((x) => x.id === 'win' || x.id === 'win_awesome')).toHaveLength(1);
  });

  it('chips handed back clink at their seat as they land, with the chip recording there', () => {
    const prev = view({ seq: 4, stage: 'preflop', potTotal: 55, seats: { 0: { bet: 40, stack: 960 }, 1: { bet: 5, stack: 995, cards: false }, 2: { bet: 10, stack: 990 } } });
    const next = view({ seq: 5, stage: 'settled', potTotal: 55, seats: { 0: { stack: 1015 }, 1: { stack: 995, cards: false }, 2: { stack: 990, cards: false } }, winners: [{ seatIndex: 0, amount: 55, potIds: ['pot-main-0'] }] });
    const p = plan(prev, batch(act(2, 'fold'), { kind: 'returned', seatIndex: 0, amount: 30 }, { kind: 'payout', seatIndex: 0, amount: 25 }, { kind: 'handEnd' }), next, 0)!;
    const [back] = lands(p, 'return');
    const there = p.sounds.filter((x) => x.at === back);
    expect(there).toHaveLength(2);
    expect(there).toEqual(
      expect.arrayContaining([
        { at: back, id: 'chip', scale: 0.5 },
        { at: back, id: 'legacy_chip', scale: 0.8 },
      ]),
    );
  });

  it('a plan squeezed into its budget keeps every clink on its landing', () => {
    const prev = view({ seq: 3, stage: 'preflop', potTotal: 15, seats: { 1: { bet: 5, stack: 995 }, 2: { bet: 10, stack: 990 }, 3: {} } });
    const winners = [1, 2, 3].map((seatIndex) => ({ seatIndex, amount: 1000, potIds: ['pot-main-0'] }));
    const next = view({ seq: 12, stage: 'settled', board: [...FLOP, '2s', '9d'], potTotal: 3000, seats: { 1: {}, 2: {}, 3: {} }, winners });
    const cues = batch(
      act(3, 'allin', 1000),
      act(1, 'call', 995),
      act(2, 'call', 990),
      { kind: 'street', stage: 'flop', cards: FLOP },
      { kind: 'street', stage: 'turn', cards: ['2s'] },
      { kind: 'street', stage: 'river', cards: ['9d'] },
      { kind: 'showdown' },
      ...winners.map((w): TableCue => ({ kind: 'payout', seatIndex: w.seatIndex, amount: w.amount })),
      { kind: 'handEnd' },
    );
    const p = plan(prev, cues, next, 1)!;
    expect(p.end).toBe(RUNOUT_BUDGET);
    // 3 bets, the one sweep, 3 payouts: each clink exactly where its flight lands, scaled with it.
    expect(clinks(p).map((x) => x.at)).toEqual([...lands(p, 'bet'), Math.max(...lands(p, 'sweep')), ...lands(p, 'payout')]);
    for (const x of clinks(p)) expect(x.at).toBeLessThanOrEqual(p.end);
  });

  it('without a plan, a check is one moment: its knocks and its word just after, as one of the two kept', () => {
    const v = view({ seats: { 0: {} } });
    const quick = (c: StageCue[]) => quickSounds(c, v);
    expect(quick(batch(act(1, 'check')))).toEqual([
      { at: CHECK_VOICE_AFTER, id: 'action_check', lag: CHECK_VOICE_AFTER },
      { at: 0, id: 'legacy_check', scale: KNOCK },
    ]);
    expect(quick(batch(act(1, 'raise', 40), act(2, 'check'))).map((x) => x.id)).toEqual(['action_raise', 'action_check', 'legacy_check']);
    expect(quick(batch(act(1, 'check'), act(2, 'fold'))).map((x) => x.id)).toEqual(['action_check', 'legacy_check', 'action_fold']);
    // Below the two kept, the check goes, its knock with it.
    expect(quick(batch(act(1, 'raise', 40), act(2, 'call', 40), act(3, 'check'))).map((x) => x.id)).toEqual(['action_raise', 'action_call']);
    // Nothing lands without a plan: no chips clink.
    expect(quick(batch(act(1, 'bet', 40), { kind: 'returned', seatIndex: 0, amount: 30 })).map((x) => x.id)).not.toContain('legacy_chip');
  });
});

describe('staging: real hands', () => {
  /** Every batch of real hands (engine, bots, all-ins, side pots) adds up: staged from where it starts to where it ends. */
  it('plans every batch of 80 six-handed hands and lands on the server state', async () => {
    let seed = 7;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const s = new FreeSession({ bots: 5, style: 'mixed' }, 'Hero', rand);
    let prev = s.view();
    let seen = 0;
    const kinds = new Set<string>();
    const check = (p: Plan | null, before: TableView, cues: StageCue[], after: TableView) => {
      const staged = cues.filter((c) => !['seat', 'leave'].includes(c.cue.kind));
      if (!staged.length) return;
      expect(p, JSON.stringify(cues.map((c) => c.cue))).not.toBeNull();
      if (staged.some((c) => c.cue.kind === 'handStart')) return;
      seen++;
      // A showdown takes its own budget; only the server's showdown cue makes a plan one.
      expect(!!p!.cine).toBe(staged.some((c) => c.cue.kind === 'showdown'));
      // (An all-in run-out, its streets dealt inside the scene, has the longest.)
      expect(p!.end).toBeLessThanOrEqual(!p!.cine ? BUDGET : staged.some((c) => c.cue.kind === 'street') ? RUNOUT_BUDGET : SHOWDOWN_BUDGET);
      const first = stagedAt(p!, 0, after)!;
      for (const x of before.seats) expect(first.bets[x.seatIndex] ?? (after.hand!.stage === 'settled' ? 0 : x.streetBet)).toBe(x.streetBet);
      expect(first.pot ?? collected(after)).toBe(collected(before));
      const lastT = p!.end - 1;
      const end = stagedAt(p!, lastT, after)!;
      // As TableScene draws them: no bets once the hand is settled.
      const settled = after.hand!.stage === 'settled';
      for (const x of after.seats) expect(end.bets[x.seatIndex] ?? (settled ? 0 : x.streetBet), `bet ${x.seatIndex}`).toBe(settled ? 0 : x.streetBet);
      expect(end.pot ?? collected(after)).toBe(collected(after));
      expect(end.stacks).toEqual({});
      const pays = cues.filter((c) => c.cue.kind === 'payout').map((c) => c.cue as { seatIndex: number; amount: number });
      // Each winner's payout flies once, with all of it.
      const flown = p!.flights.filter((f) => f.kind === 'payout');
      const perSeat = (xs: [number, number][]) => xs.reduce<Record<number, number>>((a, [seat, v]) => ((a[seat] = (a[seat] ?? 0) + v), a), {});
      expect(flown.map((f) => f.seat)).toEqual([...new Set(flown.map((f) => f.seat))]);
      expect(perSeat(flown.map((f) => [f.seat, f.amount]))).toEqual(perSeat(pays.map((x) => [x.seatIndex, x.amount])));
      // Chips nobody called fly back from their spot, as they were handed back, never through the pot.
      const backs = cues.filter((c) => c.cue.kind === 'returned').map((c) => c.cue as { seatIndex: number; amount: number });
      expect(p!.flights.filter((f) => f.kind === 'return').map((f) => [f.seat, f.amount])).toEqual(backs.map((x) => [x.seatIndex, x.amount]));
      if (backs.length) kinds.add('returned');
      for (const f of p!.flights) expect(f.amount).toBeGreaterThan(0);
      // The layers: a knock per check, with its sound; a clink per bet landing, per street swept, per return and per
      // payout (the first four), each where its chips land.
      const checks = p!.sounds.filter((x) => x.id === 'action_check');
      expect(checks).toHaveLength(cues.filter((c) => c.cue.kind === 'action' && c.cue.type === 'check').length);
      // (However the plan was squeezed into its budget, each word just after its knocks: they never squeeze.)
      expect(p!.sounds.filter((x) => x.id === 'legacy_check').map((x) => x.at)).toEqual(checks.map((x) => x.at - CHECK_VOICE_AFTER));
      const landing = (kind: string) => p!.flights.filter((f) => f.kind === kind);
      const sweeps = new Set(landing('sweep').map((f) => f.at)).size;
      expect(clinks(p!)).toHaveLength(landing('bet').length + sweeps + landing('return').length + Math.min(4, landing('payout').length));
      for (const x of clinks(p!)) expect(p!.flights.some((f) => f.at + f.dur === x.at), `clink at ${x.at}`).toBe(true);
      if (p!.sounds.some((x) => x.id === 'legacy_check')) kinds.add('knock');
      // Never more chips on the table than there are (a bet leaves its stack before it lands, so fewer while bets fly);
      // from the result on, every chip is in a stack, the pot or the air.
      const total = chips(after);
      for (const t of moments(p!)) {
        expect(shown(p!, t, after), `t=${t} of ${JSON.stringify(cues.map((c) => c.cue))}`).toBeLessThanOrEqual(total);
        if (settled && t >= p!.result) expect(shown(p!, t, after), `t=${t} of ${JSON.stringify(cues.map((c) => c.cue))}`).toBe(total);
      }
      for (const c of cues) kinds.add(c.cue.kind === 'action' ? `action:${c.cue.type}` : c.cue.kind);
      if (pays.length > 1) kinds.add('multi-payout');
      if (after.seats.some((x) => x.state === 'allin')) kinds.add('allin');
      if (cues.some((c) => c.cue.kind === 'showdown') && cues.some((c) => c.cue.kind === 'street')) kinds.add('runout');
    };
    // The decks are the engine's own, so chance decides what a hand brings: past the 80, on until each kind was seen.
    const every = ['action:fold', 'action:call', 'action:raise', 'street', 'showdown', 'payout', 'multi-payout', 'allin', 'runout', 'returned', 'knock'];
    for (let hand = 0; hand < 80 || (hand < 400 && !every.every((k) => kinds.has(k))); hand++) {
      for (let guard = 0; guard < 200 && !s.settled; guard++) {
        const from = s.cues.length ? s.cues[s.cues.length - 1]!.id : 0;
        if (s.isHeroTurn()) {
          const legal = s.heroLegal();
          const has = (t: ActionType) => legal.find((o) => o.type === t);
          const r = rand();
          // Now and then all in (a raise to the most, when the engine offers no separate all-in), to get side pots.
          const shove = has('allin') ?? has('raise') ?? has('bet');
          if (r < 0.15 && shove) await s.heroAct(shove.type, shove.type === 'allin' ? undefined : (shove as { max: number }).max);
          else await s.heroAct(has('check') ? 'check' : r < 0.6 && has('call') ? 'call' : 'fold');
        } else if (!(await s.step())) break;
        const next = s.view();
        const cues = s.cues.filter((c) => c.id > from);
        check(plan(prev, cues, next, 0), prev, cues, next);
        prev = next;
      }
      const from = s.cues.length ? s.cues[s.cues.length - 1]!.id : 0;
      s.newHand();
      const next = s.view();
      const cues = s.cues.filter((c) => c.id > from);
      check(plan(prev, cues, next, 0), prev, cues, next);
      prev = next;
      s.consumeCues(Number.MAX_SAFE_INTEGER);
    }
    expect(seen).toBeGreaterThan(200);
    expect([...kinds]).toEqual(expect.arrayContaining(every));
  });
});

describe('staging: all-ins', () => {
  // Three-handed, everybody all-in preflop, the last call starting the run-out: one batch, as the room sends it.
  const prev = view({ seq: 3, stage: 'preflop', potTotal: 15, seats: { 1: { bet: 5, stack: 995 }, 2: { bet: 10, stack: 990 }, 3: {} } });
  const winners = [{ seatIndex: 3, amount: 3000, potIds: ['pot-main-0'] }];
  const next = view({ seq: 12, stage: 'settled', board: [...FLOP, '2s', '9d'], potTotal: 3000, seats: { 1: { stack: 0 }, 2: { stack: 0 }, 3: { stack: 3000 } }, winners });
  const tail: TableCue[] = [
    { kind: 'street', stage: 'flop', cards: FLOP },
    { kind: 'street', stage: 'turn', cards: ['2s'] },
    { kind: 'street', stage: 'river', cards: ['9d'] },
    { kind: 'showdown' },
    { kind: 'payout', seatIndex: 3, amount: 3000 },
    { kind: 'handEnd' },
  ];
  const allIns = () => batch(act(3, 'allin', 1000), act(1, 'allin', 995), act(2, 'allin', 990), ...tail);

  it('each all-in of a batch is voiced, with its chips, before the run-out and the showdown', () => {
    const p = plan(prev, allIns(), next, 0)!;
    expect(p).not.toBeNull();
    const voices = p.sounds.filter((x) => x.id === 'action_allin');
    expect(voices).toHaveLength(3);
    expect(p.sounds.filter((x) => x.id === 'chip_allin')).toHaveLength(3);
    // No call or raise voice besides: one move, one voice.
    expect(p.sounds.filter((x) => x.id === 'action_call' || x.id === 'action_raise')).toEqual([]);
    const showdown = p.sounds.find((x) => x.id === 'showdown')!;
    for (const v of voices) expect(v.at).toBeLessThan(showdown.at);
  });

  /** Each recording's own length (ms; ffprobe of packages/audio/src/sfx/table): TableSfx counts a voice that long. */
  const LENGTH: Record<TableSoundId, number> = {
    action_allin: 740, action_bet: 780, action_call: 780, action_check: 580, action_fold: 1040, action_raise: 840, alert: 1776, card_distribute: 319,
    card_shuffle: 2642, chip: 392, chip_allin: 967, chip_drop: 758, game_start: 5852, showdown: 784, switch: 111, ticker: 12597, win: 3291, win_awesome: 5016,
  };
  /** `xs` through the table's mixer as TableSfx plays them (each its whole recording): which it stops early or drops. */
  function mix(xs: PlanSound[]) {
    const m = new Mixer<TableSoundId>(TABLE_POLICY);
    const cut: string[] = [];
    const dropped: string[] = [];
    // (A `stop` ends a voice its owner started, the run-out's ticker: not one more voice.)
    for (const x of recorded(xs).filter((x) => !x.stop).sort((a, b) => a.at - b.at)) {
      const id = x.id as TableSoundId;
      if (!m.admit(id, x.at, LENGTH[id], () => cut.push(`${id}@${x.at}`))) dropped.push(`${id}@${x.at}`);
    }
    return { cut, dropped };
  }
  const BOARD: Card[] = [...FLOP, '2s', '9d'];
  /** The board cards out when the betting is on that street. */
  const SHOWN = { preflop: 0, flop: 3, turn: 4, river: 5 } as const;
  /**
   * `n` seats of a nine-seat table all in on `street`, one batch as the room sends it with pre-actions (a shove, the
   * calls at once): the rest of the board (a run-out) if any, its showdown.
   */
  function allInBatch(n: number, mode: 'cinematic' | 'standard', street: keyof typeof SHOWN = 'preflop') {
    const seats = [...Array(n).keys()];
    const winner = n - 1;
    const pre = street === 'preflop';
    const shown = SHOWN[street];
    const before = view({ seq: 3, stage: street, board: BOARD.slice(0, shown), size: 9, potTotal: pre ? 15 : 10 * n, seats: Object.fromEntries(seats.map((s) => [s, !pre ? { stack: 990 } : s === 0 ? { bet: 5, stack: 995 } : s === 1 ? { bet: 10, stack: 990 } : {}])) });
    const after = view({ seq: 12, stage: 'settled', board: BOARD, size: 9, potTotal: 1000 * n, seats: Object.fromEntries(seats.map((s) => [s, { stack: s === winner ? 1000 * n : 0 }])), winners: [{ seatIndex: winner, amount: 1000 * n, potIds: ['pot-main-0'] }] });
    const shoves = (pre ? [...seats.slice(2), 0, 1] : seats).map((s) => act(s, 'allin', !pre ? 990 : s === 0 ? 995 : s === 1 ? 990 : 1000));
    const streets = tail.slice(0, 3).filter((c) => c.kind === 'street' && SHOWN[c.stage as keyof typeof SHOWN] > shown);
    const rest: TableCue[] = [...streets, { kind: 'showdown' }, { kind: 'payout', seatIndex: winner, amount: 1000 * n }, { kind: 'handEnd' }];
    return plan(before, batch(...shoves, ...rest), after, 0, mode)!;
  }

  // Up to every seat of a nine-seat table, on every street: the river's (no run-out) has the shortest budget.
  it.each((['preflop', 'flop', 'turn', 'river'] as const).flatMap((street) => [2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, street] as const)))('%i all-ins in one batch on the %s: each ALL-IN and its chips play whole through the table mixer, with their chips flying, in both scenes and within the scene’s budget', (n, street) => {
    for (const mode of ['cinematic', 'standard'] as const) {
      const p = allInBatch(n, mode, street);
      expect(p, mode).not.toBeNull();
      expect(p.end).toBeLessThanOrEqual(street === 'river' ? SHOWDOWN_BUDGET : RUNOUT_BUDGET);
      const voices = p.sounds.filter((x) => x.id === 'action_allin');
      const chips = p.sounds.filter((x) => x.id === 'chip_allin');
      expect(voices).toHaveLength(n);
      expect(chips).toHaveLength(n);
      voices.slice(1).forEach((v, i) => expect(v.at - voices[i]!.at, `${mode}: all-in ${i + 2} after the one before`).toBeGreaterThanOrEqual(ALLIN_ROOM));
      // Each one's chips leave its seat with its voice (the scene and the sound kept together, squeezed or not).
      expect(p.flights.filter((f) => f.kind === 'bet').map((f) => f.at)).toEqual(voices.map((v) => v.at));
      const { cut, dropped } = mix(p.sounds);
      expect(cut, `${mode}: stopped early`).toEqual([]);
      expect(dropped, `${mode}: not played`).toEqual([]);
    }
  });

  it('without a plan, every all-in is heard with its chips and the win, ahead of the showdown, none cut short', () => {
    const q = quickSounds(allIns(), next);
    expect(q.map((x) => x.id)).toEqual(['win', 'action_allin', 'chip_allin', 'action_allin', 'chip_allin', 'action_allin', 'chip_allin']);
    expect(q.filter((x) => x.id === 'action_allin').map((x) => x.at)).toEqual([0, ALLIN_ROOM, 2 * ALLIN_ROOM]);
    expect(mix(q)).toEqual({ cut: [], dropped: [] });
    // Before the result: the all-in first, with its chips, then the call (whose chips are the table's background).
    expect(quickSounds(batch(act(1, 'call', 10), act(3, 'allin', 1000)), view({ seats: { 0: {} } })).map((x) => x.id)).toEqual(['action_allin', 'chip_allin', 'action_call']);
  });
});
