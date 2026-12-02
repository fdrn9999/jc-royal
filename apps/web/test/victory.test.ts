import type { ActionType, HandStage, TableCue, TableView } from '@jc/types';
import { formatBB, formatChips } from '@jc/ui';
import { beforeEach, describe, expect, it } from 'vitest';
import { BIG_COUNT, countAt, countShapes } from '../src/game/ResultBanner';
import { firstTime, resetHeard, sfxScope } from '../src/game/sfx';
import { plan, quickSounds, winSound, type StageCue } from '../src/game/staging';
import { BIG_POT_THRESHOLD_BB, bigBlindOf, victoryOf, victoryTier, wonTotal } from '../src/game/victory';
import { confettiPieces, VICTORY_MS, victoryPace } from '../src/game/VictoryBurst';
import { en } from '../src/lib/i18n-en';

type Winner = { seatIndex: number; amount: number; potIds: string[] };

/** Two seats at a table of big blind `bb` (a tournament's level `tbb` over it), its hand at `stage`. */
function view(o: { bb?: number; tbb?: number; stage?: HandStage; seq?: number; winners?: Winner[]; returned?: { seatIndex: number; amount: number }; bets?: [number, number]; stacks?: [number, number]; pot?: number }): TableView {
  return {
    version: o.seq ?? 1,
    table: { id: 't-1', bigBlind: o.bb ?? 10 },
    tournament: o.tbb === undefined ? null : { bigBlind: o.tbb },
    seats: [0, 1].map((i) => ({ seatIndex: i, state: 'active', userId: `u-${i}`, stack: o.stacks?.[i] ?? 1000, streetBet: o.bets?.[i] ?? 0, hasCards: true, holeCards: null, connected: true })),
    hand: {
      id: 'h-1',
      seq: o.seq ?? 1,
      stage: o.stage ?? 'settled',
      board: [],
      potTotal: o.pot ?? 0,
      buttonSeat: 0,
      pots: [],
      result: o.winners ? { winners: o.winners, showdown: [], ...(o.returned && { returned: o.returned }) } : null,
    },
  } as unknown as TableView;
}
const main = (seatIndex: number, amount: number): Winner => ({ seatIndex, amount, potIds: ['pot-main-0'] });
const side = (seatIndex: number, amount: number): Winner => ({ seatIndex, amount, potIds: ['pot-side-1'] });
let cueId = 0;
const batch = (...cues: TableCue[]): StageCue[] => cues.map((cue) => ({ id: ++cueId, cue }));
const act = (seatIndex: number, type: ActionType, amount = 0): TableCue => ({ kind: 'action', seatIndex, type, amount });

describe('the victory tier', () => {
  it('is big from 100 big blinds won: 99 BB normal, 100 and 101 BB big', () => {
    expect(BIG_POT_THRESHOLD_BB).toBe(100);
    expect(victoryTier(990, 10)).toBe('normal');
    expect(victoryTier(999, 10)).toBe('normal');
    expect(victoryTier(1000, 10)).toBe('big');
    expect(victoryTier(1010, 10)).toBe('big');
    // The same in a table's own blinds, whatever they are.
    expect(victoryTier(99 * 50, 50)).toBe('normal');
    expect(victoryTier(100 * 50, 50)).toBe('big');
  });

  it('a big blind that is not a positive number (or a total that is not a number) gives normal', () => {
    for (const bb of [0, -10, NaN, Infinity]) expect(victoryTier(1_000_000, bb)).toBe('normal');
    expect(victoryTier(NaN, 10)).toBe('normal');
    expect(victoryOf(view({ bb: 0, winners: [main(0, 5000)] }))).toBe('normal');
  });

  it("counts against a tournament's current level when there is one", () => {
    expect(bigBlindOf(view({ bb: 10 }))).toBe(10);
    expect(bigBlindOf(view({ bb: 10, tbb: 400 }))).toBe(400);
    expect(victoryOf(view({ bb: 10, tbb: 400, winners: [main(0, 20_000)] }))).toBe('normal');
    expect(victoryOf(view({ bb: 10, tbb: 400, winners: [main(0, 40_000)] }))).toBe('big');
  });

  it('adds every pot once (main and side, each winner, a split), without the chips nobody called', () => {
    // A split main pot and a side pot: 400 + 400 + 300.
    const split = view({ winners: [main(0, 400), main(1, 400), side(1, 300)] });
    expect(wonTotal(split)).toBe(1100);
    expect(victoryOf(split)).toBe('big');
    // 1050 paid to seat 0, 100 of it its own uncalled chips handed back: 950 won, under 100 BB.
    const back = view({ winners: [main(0, 1050)], returned: { seatIndex: 0, amount: 100 } });
    expect(wonTotal(back)).toBe(950);
    expect(victoryOf(back)).toBe('normal');
    // Paid only its own chips back: no winner, no tier.
    expect(victoryOf(view({ winners: [main(0, 100)], returned: { seatIndex: 0, amount: 100 } }))).toBeNull();
  });

  it('is only for a settled hand with someone paid', () => {
    expect(victoryOf(view({ stage: 'river', winners: [main(0, 5000)] }))).toBeNull();
    expect(victoryOf(view({ stage: 'showdown', winners: [main(0, 5000)] }))).toBeNull();
    expect(victoryOf(view({}))).toBeNull();
  });
});

describe('the sound and the picture read the same tier', () => {
  const big = view({ seq: 5, winners: [main(1, 1000)], stacks: [500, 1500], pot: 1000 });
  const normal = view({ seq: 5, winners: [main(1, 990)], stacks: [505, 1495], pot: 990 });

  it('win_awesome for a big pot, win for any other, never both, once per hand', () => {
    expect(winSound(big, 0).id).toBe('win_awesome');
    expect(winSound(normal, 0).id).toBe('win');
    expect(winSound(big, 0).once).toBe(winSound(normal, 0).once);
    for (const [v, tier, id] of [[big, 'big', 'win_awesome'], [normal, 'normal', 'win']] as const) {
      expect(victoryOf(v)).toBe(tier);
      expect(winSound(v, 0).id).toBe(id);
    }
  });

  it('a fold that wins a big pot: the fanfare once as the pot is paid, the pot chips kept, no win with it', () => {
    const prev = view({ seq: 4, stage: 'preflop', bets: [500, 500], stacks: [500, 500], pot: 1000 });
    const prev99 = view({ seq: 4, stage: 'preflop', bets: [495, 495], stacks: [505, 505], pot: 990 });
    const p = plan(prev, batch(act(0, 'fold'), { kind: 'payout', seatIndex: 1, amount: 1000 }, { kind: 'handEnd' }), big, 1)!;
    const wins = p.sounds.filter((x) => x.id === 'win' || x.id === 'win_awesome');
    expect(wins).toEqual([{ at: expect.any(Number), id: 'win_awesome', once: 'win' }]);
    expect(p.sounds.filter((x) => x.id === 'chip_drop')).toHaveLength(1);
    // The same pot at 99 BB: the plain win.
    const q = plan(prev99, batch(act(0, 'fold'), { kind: 'payout', seatIndex: 1, amount: 990 }, { kind: 'handEnd' }), normal, 1)!;
    expect(q.sounds.filter((x) => x.id === 'win' || x.id === 'win_awesome').map((x) => x.id)).toEqual(['win']);
  });

  it('without a plan (reduced motion, the instant result), the same', () => {
    const cues = batch({ kind: 'payout', seatIndex: 1, amount: 1000 }, { kind: 'handEnd' });
    expect(quickSounds(cues, big).filter((x) => x.once === 'win').map((x) => x.id)).toEqual(['win_awesome']);
    expect(quickSounds(cues, normal).filter((x) => x.once === 'win').map((x) => x.id)).toEqual(['win']);
  });
});

describe('a hand heard once', () => {
  beforeEach(() => resetHeard());

  it('a once sound or a batch plays the first time it is met in its table and hand, never again', () => {
    const scope = sfxScope('t-1', 'h-1');
    expect(scope).toBe('t-1:h-1');
    expect(firstTime(`${scope}:win`)).toBe(true);
    expect(firstTime(`${scope}:win`)).toBe(false);
    // Another hand, or another table, is its own.
    expect(firstTime(`${sfxScope('t-1', 'h-2')}:win`)).toBe(true);
    expect(firstTime(`${sfxScope('t-2', 'h-1')}:win`)).toBe(true);
    expect(sfxScope('t-1', null)).toBe('t-1:-');
  });

  it('keeps the last 500, forgetting the oldest first', () => {
    for (let i = 0; i < 501; i++) expect(firstTime(`k${i}`)).toBe(true);
    // k0 was let go; k1…k500 are still known.
    expect(firstTime('k500')).toBe(false);
    expect(firstTime('k1')).toBe(false);
    expect(firstTime('k0')).toBe(true);
  });
});

describe("a big pot's moment", () => {
  it('takes 2 s, pressed into the time left before the next deal (never under half), never holding it', () => {
    expect(VICTORY_MS).toBe(2000);
    expect(victoryPace(null)).toBe(1);
    expect(victoryPace(NaN)).toBe(1);
    expect(victoryPace(5000)).toBe(1);
    expect(victoryPace(2000)).toBe(1);
    expect(victoryPace(1500)).toBe(0.75);
    expect(victoryPace(300)).toBe(0.5);
    expect(victoryPace(-100)).toBe(0.5);
  });

  it('its confetti: from T+100 ms, all of it faded by T+1500 ms, gold first, smaller on a phone', () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const wide = confettiPieces(36, 1280, 720, rand);
    expect(wide).toHaveLength(36);
    for (const p of wide) {
      expect(p.delay).toBeGreaterThanOrEqual(100);
      expect(p.delay + p.dur).toBeLessThanOrEqual(1500);
      expect(p.up).toBeLessThan(0);
      expect(p.down).toBeGreaterThan(0);
      expect(Math.abs(p.dx)).toBeLessThanOrEqual(1280 / 2);
    }
    const gold = wide.filter((p) => ['#e6c56b', '#f3d98b', '#c9a14a'].includes(p.color)).length;
    expect(gold / wide.length).toBeGreaterThan(0.5);
    // Both ways from the banner.
    expect(wide.some((p) => p.dx < 0) && wide.some((p) => p.dx > 0)).toBe(true);
    const phone = confettiPieces(18, 390, 640, rand);
    expect(Math.max(...phone.map((p) => p.w))).toBeLessThan(Math.max(...wide.map((p) => p.w)) + 1);
    expect(Math.max(...phone.map((p) => p.h))).toBeLessThanOrEqual(10);
  });

  it('counts its amount up from T+150 ms to T+800 ms, eased out, ending on the exact amount', () => {
    expect(BIG_COUNT.delay).toBe(150);
    expect(BIG_COUNT.delay + BIG_COUNT.ms).toBe(800);
    for (const to of [1000, 12_345, 987_654_321]) {
      expect(countAt(to, 0)).toBe(0);
      expect(countAt(to, 1)).toBe(to);
      expect(countAt(to, 1.7)).toBe(to);
      expect(countAt(to, -0.3)).toBe(0);
      // Eased out: most of it in the first half.
      expect(countAt(to, 0.5)).toBeGreaterThan(to * 0.8);
      const steps = Array.from({ length: 11 }, (_, i) => countAt(to, i / 10));
      expect(steps.every((x, i) => i === 0 || x >= steps[i - 1]!)).toBe(true);
    }
  });

  it('holds the room of every number it shows on the way, not only its end (a compact or big-blind amount can end narrower)', () => {
    // Its digits as 0s: with tabular digits, the width a number takes.
    const shape = (s: string) => s.replace(/\d/g, '0');
    const chips = (n: number) => formatChips(n, true);
    // 12,500 ends "+12.5K", but passes "+9,999" on the way: the end alone is not the widest.
    expect(shape(`+${chips(12_500)}`)).toBe('+00.0K');
    expect(countShapes(12_500, chips)).toEqual(expect.arrayContaining(['+0,000', '+00.0K']));
    const cases: [number, (n: number) => string][] = [
      [2_000, chips],
      [12_500, chips],
      [1_234_567, chips],
      [987_654_321, chips],
      [1_000, (n) => formatBB(n, 10, true)],
      [12_345, (n) => formatBB(n, 20, true)],
      [3_333, (n) => formatBB(n, 7, true)],
      [250_000_000, (n) => formatBB(n, 2, true)],
    ];
    for (const [to, fmt] of cases) {
      const room = new Set(countShapes(to, fmt));
      const missed = new Set<string>();
      // Wherever a frame falls in the count.
      for (let i = 0; i <= 20_000; i++) {
        const s = shape(`+${fmt(countAt(to, i / 20_000))}`);
        if (!room.has(s)) missed.add(s);
      }
      expect([...missed], `${to} as ${fmt(to)}`).toEqual([]);
      expect(room.has(shape(`+${fmt(to)}`))).toBe(true);
    }
  });

  it('is called BIG POT WIN, never "you win" (a spectator sees the same)', () => {
    expect(en['table.bigPotWin']).toBe('BIG POT WIN');
    expect(en['table.bigPotWin'].toLowerCase()).not.toContain('you');
  });
});
