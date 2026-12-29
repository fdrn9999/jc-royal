/**
 * A pot is what the same players can win: it is split once and hands out one odd chip at most, however many levels of
 * folded chips are in it. (patches/poker-engine-ts@0.1.3.patch, docs/ENGINE_NOTES.md)
 */
import type { Card } from '@jc/types';
import { describe, expect, it } from 'vitest';
import { HandEngine } from '../src';
import { must, stackedDeck, start } from './helpers';

const c = (s: string) => s.split(' ') as Card[];
/** Broadway on the board: everybody left at the showdown ties. */
const TIE = c('As Ks Qd Jh Td');
const LOW = [c('2c 3d'), c('4c 5d'), c('6c 7d'), c('2h 3s'), c('4h 5s'), c('6h 7s')];
const tie = (stacks: number[], button = 0) => start(stacks, { button, deck: stackedDeck(LOW.slice(0, stacks.length), TIE) });
const stacks = (h: HandEngine) => [...h.finalStacks().values()];
const shown = (h: HandEngine) => h.handView().pots.map((p) => [p.amount, [...p.eligibleSeats].sort()]);

/** Blinds 5/10, button p0. p3 raises to 25, p4 is all in for 100, p0 calls (or moves in) and the blinds fold: p3 is next. */
async function threeLevels(p0: 'call' | 'allin' = 'call') {
  const h = tie([1000, 1000, 1000, 1000, 100]);
  await must(h, 'p3', 'raise', 25);
  await must(h, 'p4', 'allin');
  await must(h, 'p0', p0);
  await must(h, 'p1', 'fold');
  await must(h, 'p2', 'fold');
  return h;
}

describe('a tied pot with folded chips at several levels', () => {
  it('two players split 240 into 120 and 120', async () => {
    const h = await threeLevels();
    await must(h, 'p3', 'fold');
    expect(stacks(h)).toEqual([1020, 995, 990, 975, 120]);
    expect(h.record(5_000).pots).toEqual([
      { amount: 240, eligibleSeats: [0, 4], winners: [{ seatIndex: 0, amount: 120 }, { seatIndex: 4, amount: 120 }], uncalled: false },
    ]);
    expect(h.handView().result!.winners.map((w) => [w.seatIndex, w.amount, w.potIds.length])).toEqual([[0, 120, 1], [4, 120, 1]]);
  });

  it('while the hand is played the table shows one pot for each set of players who can win it', async () => {
    const h = await threeLevels();
    expect(shown(h)).toEqual([[90, [0, 3, 4]], [150, [0, 4]]]);
    expect(h.handView().potTotal).toBe(240);
  });

  it('an uncalled bet stays apart from the pot and goes back whole', async () => {
    const h = await threeLevels('allin');
    await must(h, 'p3', 'fold');
    expect(stacks(h)).toEqual([1020, 995, 990, 975, 120]);
    expect(h.record(5_000).pots).toEqual([
      { amount: 240, eligibleSeats: [0, 4], winners: [{ seatIndex: 0, amount: 120 }, { seatIndex: 4, amount: 120 }], uncalled: false },
      { amount: 900, eligibleSeats: [0], winners: [{ seatIndex: 0, amount: 900 }], uncalled: true },
    ]);
    expect(h.handView().result!.returned).toEqual({ seatIndex: 0, amount: 900 });
  });

  it('three players: the two chips left over go to the first two left of the button, the side pot is split apart', async () => {
    // p4 is all in for 100, p5 for 250 and p0 (the button) calls; 5, 10 and 35 are folded into the main pot.
    const h = tie([1000, 1000, 1000, 1000, 100, 250]);
    await must(h, 'p3', 'raise', 35);
    await must(h, 'p4', 'allin');
    await must(h, 'p5', 'allin');
    await must(h, 'p0', 'call');
    for (const id of ['p1', 'p2', 'p3']) await must(h, id, 'fold');
    // 350 = 117 + 117 + 116 and 300 = 150 + 150.
    expect(stacks(h)).toEqual([1016, 995, 990, 965, 117, 267]);
    expect(h.record(5_000).pots!.map((p) => [p.amount, p.eligibleSeats])).toEqual([[350, [0, 4, 5]], [300, [0, 5]]]);
  });

  it('a blind all in for less, chips folded above it and an uncalled bet: three pots, each with its own players', async () => {
    // p2 has 4 chips for the big blind. p3 raises to 21, p4 is all in for 100, p5 calls it, p0 moves in for 300.
    const h = tie([300, 1000, 4, 1000, 100, 1000]);
    await must(h, 'p3', 'raise', 21);
    await must(h, 'p4', 'allin');
    await must(h, 'p5', 'call');
    await must(h, 'p0', 'allin');
    for (const id of ['p1', 'p3', 'p5']) await must(h, id, 'fold');
    expect(h.record(5_000).pots).toEqual([
      { amount: 24, eligibleSeats: [0, 2, 4], winners: [0, 2, 4].map((seatIndex) => ({ seatIndex, amount: 8 })), uncalled: false },
      { amount: 306, eligibleSeats: [0, 4], winners: [0, 4].map((seatIndex) => ({ seatIndex, amount: 153 })), uncalled: false },
      { amount: 200, eligibleSeats: [0], winners: [{ seatIndex: 0, amount: 200 }], uncalled: true },
    ]);
    expect(stacks(h)).toEqual([361, 995, 8, 979, 161, 900]);
  });

  it('a hand restored while it runs is paid the same way: what is stored holds actions, not pots', async () => {
    const h = await threeLevels();
    const kept = JSON.stringify(h.persist());
    expect(kept).not.toContain('pot-side');
    const back = HandEngine.restore(JSON.parse(kept), 9_000);
    expect(shown(back)).toEqual(shown(h));
    await must(back, 'p3', 'fold');
    expect(stacks(back)).toEqual([1020, 995, 990, 975, 120]);
  });
});

describe('a true odd chip goes to the first winner left of the button', () => {
  it('the button ties with the player before it: that player gets it', async () => {
    const h = tie([1000, 1000, 1000, 1000, 100]);
    await must(h, 'p3', 'fold');
    await must(h, 'p4', 'allin');
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    expect(stacks(h)).toEqual([1007, 995, 990, 1000, 108]);
  });

  it('the small blind ties with the button: the small blind gets it', async () => {
    const h = tie([1000, 1000, 1000, 1000, 100], 4);
    await must(h, 'p2', 'raise', 25);
    await must(h, 'p3', 'fold');
    await must(h, 'p4', 'allin');
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    expect(stacks(h)).toEqual([1018, 990, 975, 1000, 117]);
  });
});
