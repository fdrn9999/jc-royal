import { describe, expect, it } from 'vitest';
import { timerGone, timerPhase } from '../src/game/Seat';

/**
 * The turn bar's colour (Seat TimerBar): gold for the first half of the turn, amber from half time, red for the last
 * quarter, by share of the turn, so a bar drawn mid-turn (a reload, a reconnect) starts in the colour the turn is in.
 */
describe('the turn bar’s colour', () => {
  it('gold up to half the turn, amber from half, red from three quarters', () => {
    expect(timerPhase(0, 20_000)).toBe(0);
    expect(timerPhase(9_999, 20_000)).toBe(0);
    expect(timerPhase(10_000, 20_000)).toBe(1);
    expect(timerPhase(14_999, 20_000)).toBe(1);
    expect(timerPhase(15_000, 20_000)).toBe(2);
    expect(timerPhase(20_000, 20_000)).toBe(2);
  });

  it('goes by share, whatever the room gives a turn', () => {
    expect(timerPhase(45_000, 60_000)).toBe(2);
    expect(timerPhase(5_000, 60_000)).toBe(0);
    expect(timerPhase(4_000, 8_000)).toBe(1);
  });
});

/** Where the bar starts (Seat TimerBar): as far into the turn as the server's clock says, and never ending early. */
describe('the turn bar’s start', () => {
  it('starts as far into the turn as it is, and full when the deadline is past', () => {
    expect(timerGone(100_000, 20_000, 80_000)).toBe(0);
    expect(timerGone(100_000, 20_000, 85_000)).toBe(5_000);
    expect(timerGone(100_000, 20_000, 130_000)).toBe(20_000);
  });

  it('waits full while the deadline is more than a turn away, so it runs out on the deadline', () => {
    // A device clock 5 s behind the server's, not measured yet: the deadline looks 25 s away in a 20 s turn.
    expect(timerGone(100_000, 20_000, 75_000)).toBe(-5_000);
    expect(timerPhase(-5_000, 20_000)).toBe(0);
  });
});
