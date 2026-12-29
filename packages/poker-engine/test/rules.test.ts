import { handLabelKey, type Card } from '@jc/types';
import { SessionManager } from 'poker-engine-ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandEngine, nextButtonSeat } from '../src';
import { checkDown, must, nextIntent, stackedDeck, start } from './helpers';

const c = (s: string) => s.split(' ') as Card[];

describe('hand evaluation through showdown (engine evaluator)', () => {
  // Heads-up, button = seat 0 (p0). Deal order: p1 first, then p0.
  const cases: [string, Card[], Card[], Card[], string][] = [
    ['royal flush', c('As Ks'), c('2c 3d'), c('Qs Js Ts 7h 2h'), 'royal-flush'],
    ['straight flush', c('9h 8h'), c('Ac Ad'), c('7h 6h 5h Kc 2d'), 'straight-flush'],
    ['four of a kind', c('Qc Qd'), c('Ac Kd'), c('Qh Qs 7c 4d 2h'), 'four-of-a-kind'],
    ['full house', c('Jc Jd'), c('Ac Kd'), c('Jh 7s 7c 4d 2h'), 'full-house'],
    ['flush', c('Ac 9c'), c('Kd Kh'), c('Qc 7c 4c 3d 2h'), 'flush'],
    ['straight', c('9d 8s'), c('Ac Ad'), c('7h 6c 5d Kc 2s'), 'straight'],
    ['three of a kind', c('7d 7s'), c('Ac Kd'), c('7h Qc 4d 3s 2h'), 'three-of-a-kind'],
    ['two pair', c('Kc Qd'), c('Ac Jd'), c('Kh Qs 7d 3s 2h'), 'two-pair'],
    ['one pair', c('Ac 9d'), c('Kc Jd'), c('As 7c 5d 3s 2h'), 'pair'],
    ['high card', c('Ac Jd'), c('Kc 9d'), c('8s 6c 4d 3s 2h'), 'high-card'],
  ];
  for (const [name, winnerHole, loserHole, board, label] of cases) {
    it(`${name} wins at showdown`, async () => {
      // p1 receives the first two cards; make p1 the winner.
      const h = start([1000, 1000], { deck: stackedDeck([winnerHole, loserHole], board) });
      await checkDown(h);
      expect(h.isSettled).toBe(true);
      const v = h.handView();
      expect(v.result?.winners).toEqual([{ seatIndex: 1, amount: 20, potIds: expect.any(Array) }]);
      const win = v.result!.showdown.find((s) => s.seatIndex === 1)!;
      expect(handLabelKey(win.rankClass, win.bestFive)).toBe(label);
      expect(h.totalChips()).toBe(2000);
    });
  }
});

describe('blinds, positions and betting rules', () => {
  it('3-handed: SB completes for 5, BB keeps the option to check (engine bootstrap fix)', async () => {
    const h = start([1000, 1000, 1000], { button: 0 });
    // button p0, SB p1, BB p2; UTG = button in 3-handed.
    expect(h.handView()).toMatchObject({ buttonSeat: 0, sbSeat: 1, bbSeat: 2, potTotal: 15 });
    await must(h, 'p0', 'call');
    expect(h.legalOptions('p1')).toContainEqual({ type: 'call', amount: 5 });
    await must(h, 'p1', 'call');
    expect(h.legalOptions('p2').map((o) => o.type)).toEqual(expect.arrayContaining(['check', 'raise']));
    await must(h, 'p2', 'check');
    expect(h.stage).toBe('flop');
    expect(h.handView().potTotal).toBe(30);
    // Post-flop the first active seat left of the button acts first.
    expect(h.actorId()).toBe('p1');
  });

  it('heads-up: button posts SB and acts first preflop, BB acts first after the flop', async () => {
    const h = start([500, 500], { button: 0 });
    expect(h.handView()).toMatchObject({ sbSeat: 0, bbSeat: 1 });
    expect(h.actorId()).toBe('p0');
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'check');
    expect(h.stage).toBe('flop');
    expect(h.actorId()).toBe('p1');
  });

  it('posts the small blind at the first dealt seat after the button (the button itself heads-up), the big blind next', () => {
    // Play statistics name positions by seat order from the small blind, which relies on this.
    for (let n = 2; n <= 9; n++) {
      const layouts = [Array.from({ length: n }, (_, i) => i), Array.from({ length: n }, (_, i) => 9 - n + i), Array.from({ length: n }, (_, i) => Math.floor((i * 9) / n))];
      for (const dealt of layouts) {
        const after = (s: number) => dealt[(dealt.indexOf(s) + 1) % n]!;
        for (const prev of [null, ...Array.from({ length: 9 }, (_, i) => i)]) {
          const button = nextButtonSeat(prev, dealt, 9);
          const h = HandEngine.start({
            handId: `blinds-${n}-${button}`,
            rules: { maxSeats: 9, smallBlind: 5, bigBlind: 10, turnMs: 20_000 },
            seats: dealt.map((seatIndex, i) => ({ playerId: `p${i}`, seatIndex, stack: 1000, displayName: `P${i}` })),
            buttonSeat: button,
            now: 1_000,
          });
          const sb = n === 2 ? button : after(button);
          expect(h.handView(), `${n} players at ${dealt}, button ${button}`).toMatchObject({ buttonSeat: button, sbSeat: sb, bbSeat: after(sb) });
        }
      }
    }
  });

  it('minimum raise is the last full raise on top of the highest bet, two big blinds to open', async () => {
    const h = start([1000, 1000, 1000], { button: 0 });
    expect(h.legalOptions('p0')).toContainEqual({ type: 'raise', min: 20, max: 1000 });
    expect((await h.act('p0', { type: 'raise', amount: 15 }, nextIntent(), 2000)).ok).toBe(false);
    await must(h, 'p0', 'raise', 30);
    // 30 + the last raise of 20.
    expect(h.legalOptions('p1').find((o) => o.type === 'raise')).toMatchObject({ min: 50 });
    expect((await h.act('p1', { type: 'raise', amount: 49 }, nextIntent(), 2000)).ok).toBe(false);
    await must(h, 'p1', 'raise', 100);
    // 100 + the last raise of 70.
    expect(h.legalOptions('p2').find((o) => o.type === 'raise')).toMatchObject({ min: 170 });
  });

  it('a short all-in does not reopen raising for players who already acted', async () => {
    // p1 has only 140 behind after the blind is posted.
    const h = start([1000, 145, 1000], { button: 0 });
    await must(h, 'p0', 'raise', 100); // UTG/button opens to 100
    await must(h, 'p1', 'allin'); // SB shoves 145 total: raise of 45 < full raise of 90
    await must(h, 'p2', 'call'); // BB calls 145
    const opts = h.legalOptions('p0').map((o) => o.type);
    expect(opts).toContain('call');
    expect(opts).not.toContain('raise');
  });

  it('multi-way all-in with different stacks builds side pots and conserves chips', async () => {
    // Deal order (button 0): p1, p2, p0. Give p1 the best hand, p2 second, p0 worst.
    const deck = stackedDeck([c('Ac Ad'), c('Kc Kd'), c('2c 7d')], c('As 9h 5s 4c Jd'));
    const h = start([1000, 300, 700], { button: 0, deck });
    await must(h, 'p0', 'allin');
    await must(h, 'p1', 'allin');
    await must(h, 'p2', 'allin');
    expect(h.isSettled).toBe(true);
    const winners = Object.fromEntries(h.handView().result!.winners.map((w) => [w.seatIndex, w.amount]));
    // main 900 → p1 (aces), side 800 (p0 vs p2) → p2 (kings), p0 gets its unmatched 300 back.
    expect(winners).toEqual({ 0: 300, 1: 900, 2: 800 });
    expect(h.totalChips()).toBe(2000);
    const stacks = h.finalStacks();
    expect([stacks.get('p0'), stacks.get('p1'), stacks.get('p2')]).toEqual([300, 900, 800]);
  });

  it('split pot on a board play, with an odd chip awarded deterministically', async () => {
    // Board is a broadway straight; everybody plays the board.
    const deck = stackedDeck([c('2c 3d'), c('2d 3c'), c('4h 4s')], c('Ts Jh Qd Kc Ah'));
    const h = start([1000, 1000, 1000], { button: 0, deck });
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'fold'); // SB folds: 5 dead chips → pot 25 between p0 and p2
    await must(h, 'p2', 'check');
    await checkDown(h);
    const res = h.handView().result!;
    const amounts = res.winners.map((w) => w.amount).sort((a, b) => a - b);
    expect(amounts).toEqual([12, 13]);
    expect(amounts[0]! + amounts[1]!).toBe(25);
    expect(h.totalChips()).toBe(3000);
  });

  it('when everyone else folds the last player wins without revealing cards', async () => {
    const h = start([1000, 1000, 1000], { button: 0 });
    await must(h, 'p0', 'raise', 40);
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    expect(h.isSettled).toBe(true);
    const v = h.handView();
    expect(v.result!.winners).toEqual([{ seatIndex: 0, amount: 55, potIds: expect.any(Array) }]);
    expect(v.result!.showdown).toEqual([]);
    const seen = h.seatInfo('p1');
    expect(seen.get(0)!.holeCards).toBeNull();
    // The room can still read a folded player's own cards (to show one on request); the views never carry them.
    expect(h.holeCardsOf('p1')).toHaveLength(2);
    expect(h.holeCardsOf('p1')).toEqual(seen.get(1)!.holeCards);
    expect(h.seatInfo('p0').get(1)!.holeCards).toBeNull();
    expect(h.holeCardsOf('nobody')).toBeNull();
  });

  it('a player who cannot cover the big blind posts all-in and can still win', async () => {
    const deck = stackedDeck([c('Kc Kd'), c('Ac Ad'), c('2c 7d')], c('As 9h 5s 4c Jd'));
    // p2 (BB) has only 6 chips.
    const h = start([1000, 1000, 6], { button: 0, deck });
    expect(h.handView().potTotal).toBe(11);
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'call');
    await checkDown(h);
    expect(h.isSettled).toBe(true);
    expect(h.totalChips()).toBe(2006);
    // p2 holds aces: wins the 18-chip main pot (6×3); side pot between p0/p1 goes to p1? (p1 KK vs p0 27)
    const w = Object.fromEntries(h.handView().result!.winners.map((x) => [x.seatIndex, x.amount]));
    expect(w[2]).toBe(18);
  });

  it("a folded player's stack is final from the fold on: what they put in stays in the pot (also after a restore)", async () => {
    const h = start([1000, 1000, 1000, 1000], { button: 0 });
    await must(h, 'p3', 'raise', 30);
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'fold'); // SB: 5 in the pot
    expect(h.hasFolded('p1')).toBe(true);
    expect(h.hasFolded('p0')).toBe(false);
    expect(h.hasFolded('nobody')).toBe(false);
    expect(h.finalStacks().get('p1')).toBe(995);
    await must(h, 'p2', 'call');
    const restored = HandEngine.restore(JSON.parse(JSON.stringify(h.persist())), 5_000);
    expect(restored.hasFolded('p1')).toBe(true);
    await checkDown(restored);
    expect(restored.isSettled).toBe(true);
    expect(restored.finalStacks().get('p1')).toBe(995);
    expect(restored.totalChips()).toBe(4000);
  });
});

describe('showdown muck', () => {
  const shown = (h: HandEngine, muck: string[]) => h.handView(new Set(muck)).result!.showdown.map((s) => s.seatIndex).sort();

  it('a loser asking to muck keeps the cards face down for others, in the record too; the owner still sees them', async () => {
    // Heads-up, button p0: p1 is dealt first and wins with aces.
    const h = start([1000, 1000], { deck: stackedDeck([c('Ac Ad'), c('2c 7d')], c('Kh 9s 5d 4c 3h')) });
    await checkDown(h);
    expect(shown(h, [])).toEqual([0, 1]);
    expect(shown(h, ['p0'])).toEqual([1]);
    const muck = new Set(['p0']);
    expect(h.seatInfo('p1', muck).get(0)!.holeCards).toBeNull();
    expect(h.seatInfo(null, muck).get(0)!.holeCards).toBeNull();
    expect(h.seatInfo('p0', muck).get(0)!.holeCards).toEqual(c('2c 7d'));
    expect(h.seatInfo('p0', muck).get(1)!.holeCards).toEqual(c('Ac Ad'));
    const rec = h.record(5_000, muck);
    const p0 = rec.players.find((p) => p.playerId === 'p0')!;
    expect(p0).toMatchObject({ wentToShowdown: true, shown: false, holeCards: c('2c 7d') });
    expect(p0.rankClass).not.toBeNull();
    expect(rec.players.find((p) => p.playerId === 'p1')).toMatchObject({ wentToShowdown: true, shown: true });
    expect(h.record(5_000).players.every((p) => p.shown)).toBe(true);
    expect(h.totalChips()).toBe(2000);
  });

  it('a winning hand and a split pot are always shown', async () => {
    const h = start([1000, 1000], { deck: stackedDeck([c('Ac Ad'), c('2c 7d')], c('Kh 9s 5d 4c 3h')) });
    await checkDown(h);
    expect(shown(h, ['p1'])).toEqual([0, 1]);
    const split = start([1000, 1000], { deck: stackedDeck([c('2c 3d'), c('4c 5d')], c('As Ks Qs Js Ts')) });
    await checkDown(split);
    expect(shown(split, ['p0', 'p1'])).toEqual([0, 1]);
    expect(split.record(5_000, new Set(['p0', 'p1'])).players.every((p) => p.shown)).toBe(true);
  });

  it('all-in: when the betting ended on an all-in every hand is shown, muck or not', async () => {
    // p0 (button, small blind) moves all in for 500 and p1 calls with chips left; p1 loses.
    const h = start([500, 1000], { deck: stackedDeck([c('2c 7d'), c('Ac Ad')], c('Kh 9s 5d 4c 3h')) });
    await must(h, 'p0', 'allin');
    await must(h, 'p1', 'call');
    await checkDown(h);
    expect(h.isSettled).toBe(true);
    expect(shown(h, ['p1'])).toEqual([0, 1]);
    expect(h.record(5_000, new Set(['p1'])).players.every((p) => p.shown)).toBe(true);
    expect(h.totalChips()).toBe(1500);
  });

  it('all-in with a side pot played on: the all-in hand is shown, a losing covered hand may muck', async () => {
    // Button p0, deal order p1, p2, p0. p0 is all in preflop for 100; p1 and p2 check it down. p1 wins both pots.
    const h = start([100, 1000, 1000], { button: 0, deck: stackedDeck([c('Ac Ad'), c('Kc Kd'), c('2c 3d')], c('Qh 9s 7d 4c 2h')) });
    await must(h, 'p0', 'allin');
    await must(h, 'p1', 'call');
    await must(h, 'p2', 'call');
    await checkDown(h);
    expect(shown(h, [])).toEqual([0, 1, 2]);
    expect(shown(h, ['p0', 'p2'])).toEqual([0, 1]);
    const rec = h.record(5_000, new Set(['p0', 'p2']));
    expect(Object.fromEntries(rec.players.map((p) => [p.playerId, p.shown]))).toEqual({ p0: true, p1: true, p2: false });
    expect(h.totalChips()).toBe(2100);
  });

  it('a blind posted all in counts as all in', async () => {
    const h = start([1000, 1000, 6], { button: 0, deck: stackedDeck([c('Kc Kd'), c('2c 7d'), c('Ac Ad')], c('As 9h 5s 4c Jd')) });
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'call');
    await checkDown(h);
    // Deal order p1, p2, p0: p0's aces win. p2 (6 chips, all in on the big blind) loses and is shown; p0 and p1
    // played on, so the losing p1 may muck.
    expect(shown(h, ['p1', 'p2'])).toEqual([0, 2]);
  });

  it('folded hands and hands won without a showdown are never shown', async () => {
    const h = start([1000, 1000, 1000], { button: 0 });
    await must(h, 'p0', 'raise', 40);
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    expect(h.record(5_000).players.some((p) => p.shown)).toBe(false);
  });
});

describe('pot breakdown in the hand record (replays)', () => {
  it('main and side pot: who could win each and who was paid', async () => {
    // p0 is all in for 100; p1 raises to 300 and p2 calls; on the flop p1 bets 100 and p2 calls. p1's aces win both.
    const h = start([100, 1000, 1000], { button: 0, deck: stackedDeck([c('Ac Ad'), c('Kc Kd'), c('Qc Qd')], c('2h 9s 7d 4c 3h')) });
    await must(h, 'p0', 'allin');
    await must(h, 'p1', 'raise', 300);
    await must(h, 'p2', 'call');
    await must(h, 'p1', 'bet', 100);
    await must(h, 'p2', 'call');
    await checkDown(h);
    const rec = h.record(5_000);
    expect(rec.buttonSeat).toBe(0);
    expect(rec.pots).toEqual([
      { amount: 300, eligibleSeats: [0, 1, 2], winners: [{ seatIndex: 1, amount: 300 }], uncalled: false },
      { amount: 600, eligibleSeats: [1, 2], winners: [{ seatIndex: 1, amount: 600 }], uncalled: false },
    ]);
  });

  it('the all-in hand wins the main pot, the side pot goes to the last bettor, an uncalled bet is handed back', async () => {
    // As above, but p2 folds to the flop bet: p0's aces win the main pot against p1.
    const h = start([100, 1000, 1000], { button: 0, deck: stackedDeck([c('Kc Kd'), c('2c 3d'), c('Ac Ad')], c('2h 9s 7d 4c 3h')) });
    await must(h, 'p0', 'allin');
    await must(h, 'p1', 'raise', 300);
    await must(h, 'p2', 'call');
    await must(h, 'p1', 'bet', 100);
    await must(h, 'p2', 'fold');
    expect(h.isSettled).toBe(true);
    const rec = h.record(5_000);
    expect(rec.pots).toEqual([
      { amount: 300, eligibleSeats: [0, 1], winners: [{ seatIndex: 0, amount: 300 }], uncalled: false },
      { amount: 400, eligibleSeats: [1], winners: [{ seatIndex: 1, amount: 400 }], uncalled: false },
      { amount: 100, eligibleSeats: [1], winners: [{ seatIndex: 1, amount: 100 }], uncalled: true },
    ]);
    expect(rec.players.map((p) => p.won)).toEqual([300, 500, 0]);
  });

  it('a covering all-in: the excess over the call comes back as an uncalled bet', async () => {
    // Heads-up, button p0: p1 is dealt first (2c 7d), p0 holds the aces.
    const h = start([1000, 500], { deck: stackedDeck([c('2c 7d'), c('Ac Ad')], c('Kh 9s 5d 4c 3h')) });
    await must(h, 'p0', 'allin');
    await must(h, 'p1', 'allin');
    await checkDown(h);
    expect(h.record(5_000).pots).toEqual([
      { amount: 1000, eligibleSeats: [0, 1], winners: [{ seatIndex: 0, amount: 1000 }], uncalled: false },
      { amount: 500, eligibleSeats: [0], winners: [{ seatIndex: 0, amount: 500 }], uncalled: true },
    ]);
  });

  it('everyone folds: one pot to the last player; a split pot pays each winner', async () => {
    const h = start([1000, 1000, 1000], { button: 0 });
    await must(h, 'p0', 'raise', 40);
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    expect(h.record(5_000).pots).toEqual([{ amount: 55, eligibleSeats: [0], winners: [{ seatIndex: 0, amount: 55 }], uncalled: false }]);
    const split = start([1000, 1000], { deck: stackedDeck([c('2c 3d'), c('4c 5d')], c('As Ks Qs Js Ts')) });
    await checkDown(split);
    expect(split.record(5_000).pots).toEqual([{ amount: 20, eligibleSeats: [0, 1], winners: [{ seatIndex: 0, amount: 10 }, { seatIndex: 1, amount: 10 }], uncalled: false }]);
  });
});

describe('chips nobody called (views only: the payouts stay as the engine made them)', () => {
  it('a raise everyone folds to: the raise above the big blind goes back on its own, only the blinds are won', async () => {
    const h = start([1000, 1000, 1000], { button: 0 });
    await must(h, 'p0', 'raise', 40);
    await must(h, 'p1', 'fold');
    const r = await must(h, 'p2', 'fold');
    expect(r.cues).toEqual([
      { kind: 'action', seatIndex: 2, type: 'fold', amount: 0 },
      { kind: 'returned', seatIndex: 0, amount: 30 },
      { kind: 'payout', seatIndex: 0, amount: 25 },
      { kind: 'handEnd' },
    ]);
    const v = h.handView();
    expect(v.result!.winners).toEqual([{ seatIndex: 0, amount: 55, potIds: expect.any(Array) }]);
    expect(v.result!.returned).toEqual({ seatIndex: 0, amount: 30 });
  });

  it('a covering all-in that loses: the excess goes back before the run-out, and the payout is only the winner\'s', async () => {
    // Heads-up, button p0: p1 is dealt first and holds the aces; p0 covers.
    const h = start([1000, 500], { deck: stackedDeck([c('Ac Ad'), c('2c 7d')], c('Kh 9s 5d 4c 3h')) });
    await must(h, 'p0', 'allin');
    const r = await must(h, 'p1', 'allin');
    expect(r.cues.map((x) => x.kind)).toEqual(['action', 'returned', 'street', 'street', 'street', 'showdown', 'payout', 'handEnd']);
    expect(r.cues[1]).toEqual({ kind: 'returned', seatIndex: 0, amount: 500 });
    expect(r.cues[6]).toEqual({ kind: 'payout', seatIndex: 1, amount: 1000 });
    const v = h.handView();
    expect(v.result!.winners.map((w) => [w.seatIndex, w.amount]).sort()).toEqual([
      [0, 500],
      [1, 1000],
    ]);
    expect(v.result!.returned).toEqual({ seatIndex: 0, amount: 500 });
  });

  it('a called bet hands nothing back', async () => {
    const h = start([1000, 1000]);
    const r = await must(h, 'p0', 'call');
    await checkDown(h);
    expect(r.cues.some((x) => x.kind === 'returned')).toBe(false);
    expect(h.handView().result!.returned).toBeUndefined();
  });
});

describe('a raise nobody left could answer', () => {
  const types = (h: HandEngine, id: string) => h.legalOptions(id).map((o) => o.type).sort();
  const opt = (h: HandEngine, id: string, type: string) => h.legalOptions(id).find((o) => o.type === type);

  it('heads-up against an all-in: fold or call, whatever is left behind', async () => {
    const h = start([100, 1000]);
    await must(h, 'p0', 'allin');
    expect(h.legalOptions('p1')).toEqual([{ type: 'fold' }, { type: 'call', amount: 90 }]);
    await must(h, 'p1', 'call');
    expect(h.isSettled).toBe(true);
    expect(h.totalChips()).toBe(1100);
  });

  it('an older client that still sends one is refused, and its turn stays open', async () => {
    const h = start([100, 1000]);
    await must(h, 'p0', 'allin');
    for (const req of [{ type: 'raise', amount: 200 }, { type: 'raise', amount: 1000 }, { type: 'allin' }] as const) {
      expect(await h.act('p1', req, nextIntent(), 4_000)).toMatchObject({ ok: false, code: 'illegal_action' });
    }
    expect([h.actorId(), h.version, h.deadline()]).toEqual(['p1', 1, 23_000]);
    await must(h, 'p1', 'call');
    // Nobody raised: neither a raise nor an all-in of the caller is on record.
    expect(h.record(5_000).actions.filter((a) => a.playerId === 'p1').map((a) => a.type)).toEqual(['post-bb', 'call']);
  });

  it('a caller with exactly the price may call or go all in; one with less only all in', async () => {
    const even = start([300, 300]);
    await must(even, 'p0', 'allin');
    expect(types(even, 'p1')).toEqual(['allin', 'call', 'fold']);
    expect(opt(even, 'p1', 'allin')).toEqual({ type: 'allin', amount: 300 });
    const short = start([1000, 300]);
    await must(short, 'p0', 'allin');
    expect(types(short, 'p1')).toEqual(['allin', 'fold']);
    await must(short, 'p1', 'allin');
    expect(short.isSettled).toBe(true);
    expect(short.totalChips()).toBe(1300);
  });

  it('three players: raising stays while anyone still in has chips behind, and ends with the last of them', async () => {
    const h = start([100, 1000, 1000]);
    await must(h, 'p0', 'allin');
    expect(types(h, 'p1')).toEqual(['allin', 'call', 'fold', 'raise']); // p2 can still answer
    await must(h, 'p1', 'raise', 300);
    expect(types(h, 'p2')).toEqual(['allin', 'call', 'fold', 'raise']); // p1 has 700 behind
    await must(h, 'p2', 'allin');
    // p2 has nothing behind any more, p1 exactly the price: the side pot is played for, not raised.
    expect(types(h, 'p1')).toEqual(['allin', 'call', 'fold']);

    const f = start([100, 1000, 1000]);
    await must(f, 'p0', 'allin');
    await must(f, 'p1', 'fold');
    expect(types(f, 'p2')).toEqual(['call', 'fold']); // p1's chips are out of the hand

    const g = start([100, 400, 1000]);
    await must(g, 'p0', 'allin');
    await must(g, 'p1', 'allin');
    expect(g.legalOptions('p2')).toEqual([{ type: 'fold' }, { type: 'call', amount: 390 }]);
    await must(g, 'p2', 'call');
    expect(g.totalChips()).toBe(1500);
    expect(g.isSettled).toBe(true);
  });

  it('against a big blind all in for less than the blind', async () => {
    // The button folded; the small blind (5) faces 8 of the 10: only the 3 more count.
    const h = start([1000, 1000, 8]);
    await must(h, 'p0', 'fold');
    expect(h.legalOptions('p1')).toEqual([{ type: 'fold' }, { type: 'call', amount: 3 }]);
    await must(h, 'p1', 'call');
    expect([...h.finalStacks().values()].reduce((a, b) => a + b)).toBe(2008);
  });

  it('a hand stored with such a raise in it still opens, and one stored on such a turn goes on', async () => {
    // As an older server stored it: p1 raised p0's all-in of 100 to 200 (and got the 100 back).
    const h = start([100, 1000]);
    await must(h, 'p0', 'allin');
    const open = HandEngine.restore(JSON.parse(JSON.stringify(h.persist())), 4_000);
    expect(types(open, 'p1')).toEqual(['call', 'fold']);
    await must(open, 'p1', 'call');
    expect(open.isSettled).toBe(true);

    const engine = (h as unknown as { manager: SessionManager }).manager;
    const r = await engine.applyIntent({ id: 'old', actor: 'p1', requested: { type: 'raise', amount: 190, to: 200 }, issuedAt: 4_000, origin: 'ui', expectedSnapshotVersion: h.version });
    expect(r.validation.kind).toBe('accepted');
    const ended = HandEngine.restore(JSON.parse(JSON.stringify(h.persist())), 5_000);
    expect(ended.isSettled).toBe(true);
    expect(ended.totalChips()).toBe(1100);
    expect(ended.record(5_000).actions.at(-1)).toMatchObject({ playerId: 'p1', type: 'raise' });
  });
});

describe('server-side guards', () => {
  it('rejects out-of-turn actions, illegal amounts and duplicate intent ids', async () => {
    const h = start([1000, 1000, 1000]);
    expect((await h.act('p1', { type: 'call' }, nextIntent(), 2000)).ok).toBe(false);
    expect((await h.act('p0', { type: 'check' }, nextIntent(), 2000)).ok).toBe(false); // facing the BB
    expect((await h.act('p0', { type: 'raise', amount: 5000 }, nextIntent(), 2000)).ok).toBe(false);
    const id = nextIntent();
    expect((await h.act('p0', { type: 'call' }, id, 2000)).ok).toBe(true);
    const dup = await h.act('p0', { type: 'call' }, id, 2001);
    expect(dup).toMatchObject({ ok: false, code: 'duplicate' });
    // same intent id resubmitted by the next actor is still a duplicate
    expect((await h.act('p1', { type: 'call' }, id, 2002)).ok).toBe(false);
    expect(h.totalChips()).toBe(3000);
  });

  it('turn timeout checks when free and folds when facing a bet', async () => {
    const h = start([1000, 1000, 1000]);
    const r = await h.timeout('p0', 30_000);
    expect(r.ok).toBe(true);
    expect(h.seatInfo(null).get(0)!.folded).toBe(true);
    await must(h, 'p1', 'call');
    const r2 = await h.timeout('p2', 60_000); // BB with the option: checks
    expect(r2.ok).toBe(true);
    expect(h.stage).toBe('flop');
    expect(h.seatInfo(null).get(2)!.folded).toBe(false);
  });

  it('a timeout never folds a player who has nothing to decide: that hand runs out', async () => {
    // Heads-up, the big blind all in for 3: the button's 5 already cover it, 2 of them come back.
    const deck = stackedDeck([c('Ac Ad'), c('2c 7d')], c('Kh Qs 9h 5s 4c')); // p1's cards first
    const h = start([500, 3], { deck });
    expect(h.isStalled()).toBe(true);
    const r = await h.timeout('p0', 30_000);
    expect(r.ok && r.cues.map((cue) => cue.kind)).toEqual(['returned', 'street', 'street', 'street', 'showdown', 'payout', 'handEnd']);
    expect(h.seatInfo(null).get(0)!.folded).toBe(false);
    expect([...h.finalStacks()]).toEqual([['p0', 497], ['p1', 6]]);
  });

  it('never exposes other players hole cards before showdown', async () => {
    const h = start([1000, 1000, 1000]);
    const view = h.seatInfo('p1');
    expect(view.get(1)!.holeCards).toHaveLength(2);
    expect(view.get(0)!.holeCards).toBeNull();
    expect(view.get(2)!.holeCards).toBeNull();
    const spectator = h.seatInfo(null);
    for (const s of spectator.values()) expect(s.holeCards).toBeNull();
    expect(JSON.stringify(h.handView())).not.toMatch(/remainingDeck|holeCards/);
  });

  it('restores from a JSON-serialised log mid-hand and continues identically', async () => {
    const deck = stackedDeck([c('Kc Kd'), c('2c 7d'), c('Ac Ad')], c('As 9h 5s 4c Jd'));
    const a = start([1000, 1000, 1000], { deck });
    const b = start([1000, 1000, 1000], { deck });
    for (const h of [a, b]) {
      await must(h, 'p0', 'raise', 30);
      await must(h, 'p1', 'call');
    }
    const restored = HandEngine.restore(JSON.parse(JSON.stringify(a.persist())), 5_000);
    expect(restored.snapshot).toEqual(a.snapshot);
    for (const h of [restored, b]) {
      await must(h, 'p2', 'call');
      await checkDown(h);
    }
    expect(restored.handView().result).toEqual(b.handView().result);
    // Intents applied before the restart are still recognised as duplicates.
    const persisted = a.persist();
    const again = HandEngine.restore(JSON.parse(JSON.stringify(persisted)), 5_000);
    const actor = again.actorId()!;
    expect(await again.act(actor, { type: 'call' }, persisted.appliedIntents[0]!, 6_000)).toMatchObject({ ok: false, code: 'duplicate' });
  });

  it('rotates the dealer button to the next dealt seat', () => {
    expect(nextButtonSeat(null, [2, 4, 5], 6)).toBe(2);
    expect(nextButtonSeat(2, [2, 4, 5], 6)).toBe(4);
    expect(nextButtonSeat(5, [2, 4, 5], 6)).toBe(2);
    expect(nextButtonSeat(3, [0, 8], 9)).toBe(8);
  });

  it('produces a hand record with public actions and per-player net results', async () => {
    const h = start([1000, 1000, 1000]);
    await must(h, 'p0', 'raise', 40);
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    const rec = h.record(9_000);
    expect(rec.potTotal).toBe(55);
    expect(rec.players.map((p) => p.net)).toEqual([15, -5, -10]);
    expect(rec.actions.map((a) => a.type)).toEqual(['post-sb', 'post-bb', 'raise', 'fold', 'fold']);
    expect(rec.players.reduce((a, p) => a + p.net, 0)).toBe(0);
  });
});

describe('time added to a turn (time bank)', () => {
  it('moves only the current actor deadline, survives a restart and ends with the turn', async () => {
    const h = start([1000, 1000, 1000]); // dealt at 1_000, turn 20s
    expect(h.actorId()).toBe('p0');
    expect(h.deadline()).toBe(21_000);
    expect(h.handView().extraMs).toBeUndefined();
    const seq = h.version;

    expect(h.extendTurn('p0', 10_000)).toEqual({ ok: true, cues: [] });
    expect(h.extendTurn('p0', 5_000).ok).toBe(true);
    expect(h.deadline()).toBe(36_000);
    expect(h.turnExtraMs).toBe(15_000);
    expect(h.handView()).toMatchObject({ deadline: 36_000, extraMs: 15_000, seq });
    expect(h.version).toBe(seq); // not an event: the hand's history is unchanged

    const restored = HandEngine.restore(JSON.parse(JSON.stringify(h.persist())), 5_000);
    expect(restored.deadline()).toBe(36_000);
    expect(restored.turnExtraMs).toBe(15_000);

    await must(restored, 'p0', 'call'); // at 3_000
    expect(restored.actorId()).toBe('p1');
    expect(restored.turnExtraMs).toBe(0);
    expect(restored.deadline()).toBe(23_000);
    expect(restored.handView().extraMs).toBeUndefined();
    expect(restored.persist().turnExtraMs).toBeUndefined();
  });

  it('refuses anyone but the actor, a bad amount and a settled hand', async () => {
    const h = start([1000, 1000, 1000]);
    expect(h.extendTurn('p1', 10_000)).toMatchObject({ ok: false, code: 'not_your_turn' });
    expect(h.extendTurn('nobody', 10_000)).toMatchObject({ ok: false, code: 'not_your_turn' });
    for (const ms of [0, -1_000, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(h.extendTurn('p0', ms)).toMatchObject({ ok: false, code: 'illegal_action' });
    }
    expect(h.deadline()).toBe(21_000);
    await must(h, 'p0', 'fold');
    await must(h, 'p1', 'fold');
    expect(h.isSettled).toBe(true);
    expect(h.extendTurn('p2', 10_000)).toMatchObject({ ok: false, code: 'hand_over' });
  });

  it('a turn timeout after the added time still checks or folds as before', async () => {
    const h = start([1000, 1000, 1000]);
    h.extendTurn('p0', 10_000);
    expect((await h.timeout('p0', 31_000)).ok).toBe(true);
    expect(h.seatInfo(null).get(0)!.folded).toBe(true);
    expect(h.actorId()).toBe('p1');
    expect(h.deadline()).toBe(51_000);
  });
});

describe('an event that breaks the chip count (the engine never made one so far)', () => {
  afterEach(() => void vi.restoreAllMocks());

  /** The next event the engine applies puts 100 chips out of nowhere on the first stack. */
  function leakOnce() {
    const real = SessionManager.prototype.applyIntent;
    vi.spyOn(SessionManager.prototype, 'applyIntent').mockImplementationOnce(async function (this: SessionManager, ...args) {
      const r = await real.apply(this, args);
      const engine = this as unknown as { state: { session: SessionManager['session'] } };
      const { session } = engine.state;
      const { seating } = session.activeSnapshot;
      const seats = seating.seats.map((s, i) => (i === 0 ? { ...s, stack: s.stack + 100 } : s));
      engine.state = { ...engine.state, session: { ...session, activeSnapshot: { ...session.activeSnapshot, seating: { ...seating, seats } } } };
      return r;
    });
  }

  it('throws, and leaves the hand as it was: same turn, same time, same log', async () => {
    const h = start([1000, 1000, 1000]);
    await must(h, 'p0', 'raise', 30);
    h.extendTurn('p1', 10_000);
    const before = { log: h.persist(), view: h.handView(), snapshot: h.snapshot, legal: h.legalOptions('p1'), deadline: h.deadline() };
    leakOnce();
    await expect(h.act('p1', { type: 'call' }, 'call-1', 9_000)).rejects.toThrow('chip conservation violated');
    expect({ log: h.persist(), view: h.handView(), snapshot: h.snapshot, legal: h.legalOptions('p1'), deadline: h.deadline() }).toEqual(before);
    expect(h.totalChips()).toBe(3000);
    expect(h.hasApplied('call-1')).toBe(false);
  });

  it('the same action sent again counts, and the hand goes on as if nothing had been', async () => {
    const h = start([1000, 1000, 1000]);
    await must(h, 'p0', 'raise', 30);
    const twin = HandEngine.restore(JSON.parse(JSON.stringify(h.persist())), 4_000);
    leakOnce();
    await expect(h.act('p1', { type: 'call' }, 'call-1', 9_000)).rejects.toThrow('chip conservation violated');
    for (const x of [h, twin]) {
      expect(await x.act('p1', { type: 'call' }, 'call-1', 10_000)).toMatchObject({ ok: true });
      expect(await x.act('p2', { type: 'call' }, 'call-2', 15_000)).toMatchObject({ ok: true });
    }
    // The clock of the new street too, and what a restart would read.
    expect(h.snapshot).toEqual(twin.snapshot);
    expect(h.persist()).toEqual(twin.persist());
    for (const x of [h, twin]) await checkDown(x);
    expect(h.handView().result).toEqual(twin.handView().result);
  });

  it('a timeout and a run-out that fail leave the hand open too', async () => {
    const h = start([1000, 1000, 1000]);
    leakOnce();
    await expect(h.timeout('p0', 30_000)).rejects.toThrow('chip conservation violated');
    expect([h.version, h.actorId(), h.totalChips()]).toEqual([0, 'p0', 3000]);
    expect(await h.timeout('p0', 45_000)).toMatchObject({ ok: true });
    expect(h.actorId()).toBe('p1');

    const short = start([500, 3]);
    leakOnce();
    await expect(short.resolveStall(2_000)).rejects.toThrow('chip conservation violated');
    expect([short.version, short.isStalled(), short.totalChips()]).toEqual([0, true, 503]);
    await short.resolveStall(17_000);
    expect(short.isSettled).toBe(true);
    expect([...short.finalStacks().values()].reduce((a, b) => a + b)).toBe(503);
  });
});
