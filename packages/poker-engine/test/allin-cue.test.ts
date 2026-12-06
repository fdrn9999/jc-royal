import type { TableCue } from '@jc/types';
import { describe, expect, it } from 'vitest';
import { must, start } from './helpers';

// The table hears an all-in (its voice and chips, apps/web staging.ts) from the `action` cue's type. The library takes
// every all-in as the bet, raise or call it amounts to, so a move that put a seat's last chips in has to be said as
// `allin` by the engine, whichever way it was asked for (RULES: blinds 5/10; heads-up the button posts the small blind).
const acted = (cues: TableCue[]) => cues.filter((c) => c.kind === 'action');

describe('action cues of an all-in', () => {
  it('a raise of the whole stack is an all-in', async () => {
    const h = start([100, 1000]);
    const r = await must(h, 'p0', 'raise', 100);
    expect(acted(r.cues)).toEqual([{ kind: 'action', seatIndex: 0, type: 'allin', amount: 95 }]);
  });

  it('a bet of the whole stack is an all-in', async () => {
    const h = start([100, 1000]);
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'check');
    await must(h, 'p1', 'check');
    const r = await must(h, 'p0', 'bet', 90);
    expect(acted(r.cues)).toEqual([{ kind: 'action', seatIndex: 0, type: 'allin', amount: 90 }]);
  });

  it('a call of exactly what is left is an all-in', async () => {
    const h = start([100, 1000]);
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'check');
    await must(h, 'p1', 'bet', 90);
    const r = await must(h, 'p0', 'call');
    expect(acted(r.cues)).toEqual([{ kind: 'action', seatIndex: 0, type: 'allin', amount: 90 }]);
  });

  it('an all-in asked for, short of the bet it faces, is an all-in (not the call it is taken as)', async () => {
    const h = start([100, 1000]);
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'check');
    await must(h, 'p1', 'bet', 500);
    const r = await must(h, 'p0', 'allin');
    expect(acted(r.cues)).toEqual([{ kind: 'action', seatIndex: 0, type: 'allin', amount: 90 }]);
  });

  it('the big blind raising its last chips is an all-in', async () => {
    const h = start([1000, 100]);
    await must(h, 'p0', 'call');
    const r = await must(h, 'p1', 'raise', 100);
    expect(acted(r.cues)).toEqual([{ kind: 'action', seatIndex: 1, type: 'allin', amount: 90 }]);
  });

  it('moves that leave chips behind keep their own names', async () => {
    const h = start([1000, 1000]);
    expect(acted((await must(h, 'p0', 'raise', 30)).cues)).toEqual([{ kind: 'action', seatIndex: 0, type: 'raise', amount: 25 }]);
    expect(acted((await must(h, 'p1', 'call')).cues)).toEqual([{ kind: 'action', seatIndex: 1, type: 'call', amount: 20 }]);
    expect(acted((await must(h, 'p1', 'bet', 40)).cues)).toEqual([{ kind: 'action', seatIndex: 1, type: 'bet', amount: 40 }]);
    expect(acted((await must(h, 'p0', 'call')).cues)).toEqual([{ kind: 'action', seatIndex: 0, type: 'call', amount: 40 }]);
    expect(acted((await must(h, 'p1', 'check')).cues)).toEqual([{ kind: 'action', seatIndex: 1, type: 'check', amount: 0 }]);
  });

  it('all-ins one after another each have their own cue, the last one before the run-out it starts', async () => {
    // Three-handed, button p0: p1 posts 5, p2 posts 10, p0 acts first.
    const h = start([200, 300, 300]);
    expect(acted((await must(h, 'p0', 'raise', 200)).cues)).toEqual([{ kind: 'action', seatIndex: 0, type: 'allin', amount: 200 }]);
    expect(acted((await must(h, 'p1', 'raise', 300)).cues)).toEqual([{ kind: 'action', seatIndex: 1, type: 'allin', amount: 295 }]);
    const last = await must(h, 'p2', 'call');
    expect(last.cues[0]).toEqual({ kind: 'action', seatIndex: 2, type: 'allin', amount: 290 });
    expect(last.cues.filter((c) => c.kind === 'street').map((c) => (c.kind === 'street' ? c.stage : null))).toEqual(['flop', 'turn', 'river']);
    expect(last.cues.some((c) => c.kind === 'showdown')).toBe(true);
    expect(h.isSettled).toBe(true);
  });

  it("the hand's record keeps the library's word for the move", async () => {
    // (Bots read who was aggressive from it, and finished hands are stored with it: only the table's cue says all-in.)
    const h = start([100, 1000]);
    await must(h, 'p0', 'raise', 100);
    expect(h.seatInfo(null).get(0)?.lastAction?.type).toBe('raise');
    expect(h.publicActions().at(-1)).toMatchObject({ seatIndex: 0, type: 'raise' });
  });
});
