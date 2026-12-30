import type { PotView, SeatState, TableView } from '@jc/types';
import { describe, expect, it } from 'vitest';
import { potsLine } from '../src/game/pots';

/** The pots as the engine lists them (`handView()`), with the seats as the room shows them at that moment. */
const table = (states: SeatState[], pots: [amount: number, eligible: number[]][]) =>
  ({
    seats: states.map((state, seatIndex) => ({ seatIndex, state })),
    hand: { stage: 'preflop', pots: pots.map(([amount, eligibleSeats], i): PotView => ({ id: `pot-${i}`, amount, eligibleSeats })) },
  }) as unknown as TableView;

const line = (s: TableView, locale: 'ko' | 'en' = 'ko') => potsLine(s, locale, String);

describe('the pots shown under the board', () => {
  it('leaves out an all-in nobody has called yet: it is not a side pot', () => {
    // Heads-up at 5/10: the button is all in for 1,000 and the big blind has 10 in.
    expect(line(table(['allin', 'active'], [[20, [0, 1]], [990, [0]]]))).toBeNull();
    // Three-handed: the engine lists three levels, 15, 10 and 990.
    expect(line(table(['allin', 'active', 'active'], [[15, [0, 1, 2]], [10, [0, 2]], [990, [0]]]))).toBeNull();
  });

  it('leaves out a level a player can still call, though two are in it', () => {
    // Seat 1 is all in for 100 over a raise to 30, seat 2 has called, seat 0 has yet to answer.
    expect(line(table(['active', 'allin', 'active'], [[90, [0, 1, 2]], [140, [1, 2]]]))).toBeNull();
  });

  it('shows a side pot everyone still betting has put chips in, without the part not called yet', () => {
    // Seat 1 is all in and called by both; then seat 2 bets 50 and seat 0 raises to 150.
    expect(line(table(['active', 'allin', 'active'], [[300, [0, 1, 2]], [100, [0, 2]], [100, [0]]]))).toBe('메인: 300 · 사이드 1: 100');
  });

  it('shows the side pots of players who are all in, and never the chips that go back', () => {
    // All in for 100, 500 and 1,000: 500 of the last go back to seat 0.
    expect(line(table(['allin', 'allin', 'allin'], [[300, [0, 1, 2]], [800, [0, 1]], [500, [0]]]))).toBe('메인: 300 · 사이드 1: 800');
  });

  it('numbers the side pots, in the reader\'s language', () => {
    const four = table(['allin', 'allin', 'allin', 'allin'], [[400, [0, 1, 2, 3]], [900, [0, 1, 2]], [500, [0, 1]]]);
    expect(line(four)).toBe('메인: 400 · 사이드 1: 900 · 사이드 2: 500');
    expect(line(four, 'en')).toBe('Main: 400 · Side 1: 900 · Side 2: 500');
  });

  it('counts a folded player as out of the betting', () => {
    expect(line(table(['active', 'allin', 'active', 'folded', 'empty'], [[330, [0, 1, 2]], [200, [0, 2]]]))).toBe('메인: 330 · 사이드 1: 200');
  });

  it('shows no line for one pot, or without a hand', () => {
    expect(line(table(['active', 'active'], [[20, [0, 1]]]))).toBeNull();
    expect(line({ ...table(['waiting', 'waiting'], []), hand: null })).toBeNull();
  });
});
