import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertValidDeck, HandEngine, secureShuffledDeck, standardDeck } from '../src';

// The deck every real hand is dealt from (room.ts starts each hand with no deck of its own: hand.ts shuffles one here).
// What /trust says of it: a Fisher–Yates shuffle on the platform's CSPRNG (crypto.getRandomValues), every index drawn
// without modulo bias, never Math.random.
describe('the shuffled deck', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is always the 52 cards, each once', () => {
    const all = new Set(standardDeck());
    expect(all.size).toBe(52);
    for (let k = 0; k < 500; k++) {
      const d = secureShuffledDeck();
      expect(() => assertValidDeck(d)).not.toThrow();
      expect(new Set(d)).toEqual(all);
    }
  });

  it('draws from crypto.getRandomValues (one index per card but the last), never Math.random', () => {
    const rv = vi.spyOn(crypto, 'getRandomValues');
    const mr = vi.spyOn(Math, 'random');
    secureShuffledDeck();
    // At least 51 draws (more only when a draw is rejected, below).
    expect(rv.mock.calls.length).toBeGreaterThanOrEqual(51);
    expect(mr).not.toHaveBeenCalled();
  });

  it('draws again rather than fold a value past the last whole multiple of n (no modulo bias)', () => {
    // 2^32 is not a multiple of 52: 0xFFFFFFFF lies past floor(2^32 / 52) * 52, and would favour the low indices.
    let first = true;
    const rv = vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(a: T): T => {
      (a as unknown as Uint32Array)[0] = first ? 0xffffffff : 0;
      first = false;
      return a;
    });
    const d = secureShuffledDeck();
    expect(rv).toHaveBeenCalledTimes(52);
    expect(() => assertValidDeck(d)).not.toThrow();
  });

  it('puts every card first and last about as often (chi-square over 6,000 shuffles)', () => {
    const N = 6_000;
    const deck = standardDeck();
    const first = new Map(deck.map((c) => [c, 0]));
    const last = new Map(deck.map((c) => [c, 0]));
    for (let k = 0; k < N; k++) {
      const d = secureShuffledDeck();
      first.set(d[0]!, first.get(d[0]!)! + 1);
      last.set(d[51]!, last.get(d[51]!)! + 1);
    }
    const chi = (m: Map<string, number>) => [...m.values()].reduce((s, o) => s + (o - N / 52) ** 2 / (N / 52), 0);
    // 51 degrees of freedom: a fair shuffle scores about 51, past 120 once in ~6 million (each end; 1.7e-7). The textbook
    // mistakes land well past it: swapping each card with any of the 52 (about 230 first), or never leaving a card where
    // it was (about 160 both ends).
    expect(chi(first)).toBeLessThan(120);
    expect(chi(last)).toBeLessThan(120);
    // (Half a second alone; far longer while the whole repository's tests share the machine.)
  }, 60_000);

  it('a real hand is dealt from it unless a test hands it a deck', () => {
    const rv = vi.spyOn(crypto, 'getRandomValues');
    HandEngine.start({
      handId: 'h',
      rules: { maxSeats: 2, smallBlind: 5, bigBlind: 10, turnMs: 20_000 },
      seats: [
        { playerId: 'a', seatIndex: 0, stack: 1000, displayName: 'a' },
        { playerId: 'b', seatIndex: 1, stack: 1000, displayName: 'b' },
      ],
      buttonSeat: 0,
      now: 1,
    });
    expect(rv.mock.calls.length).toBeGreaterThanOrEqual(51);
  });
});
