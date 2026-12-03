import { afterEach, describe, expect, it } from 'vitest';
import { atBoundary } from '../src/game/CueLayer';

/**
 * A scene's redraw reads the clock to know its phase, so the timer that asks for it at a boundary must not go off short
 * of it. setTimeout drops a delay's fraction of a millisecond, and a browser may run one a little early (on a CI runner,
 * a flop all-in's title was never drawn so: each redraw read the clock a moment before its boundary and drew the phase
 * before it, the dimming over the title's time). Here every timer goes off well short of what it was given, more than a
 * browser's would, so that a busy machine running it late does not hide it.
 */
describe('a scene boundary’s timer', () => {
  const real = globalThis.setTimeout;
  afterEach(() => {
    globalThis.setTimeout = real;
  });
  const EARLY = 20;
  const early = () => {
    globalThis.setTimeout = ((fn: () => void, ms = 0) => real(fn, Math.max(0, Math.floor(ms) - EARLY))) as typeof setTimeout;
  };
  const BS = [25, 40, 60, 90];
  const after = (ms: number) => new Promise((done) => real(done, ms));
  /** How long after its boundary each one's `fn` ran (negative: before it), armed by `arm` for a plan begun a fraction of a ms ago. */
  async function ran(arm: (start: number, b: number, fn: () => void) => void): Promise<number[]> {
    const start = performance.now() - 0.37;
    const at: number[] = [];
    for (const b of BS) arm(start, b, () => at.push(performance.now() - start - b));
    await after(BS.at(-1)! + 50);
    return at;
  }

  it('never goes off before its boundary, when the browser runs it early', async () => {
    early();
    // (The timers as they were set: the rest of the time, as setTimeout takes it. They go off short.)
    const plain = await ran((start, b, fn) => setTimeout(fn, b - (performance.now() - start)));
    expect(plain).toHaveLength(BS.length);
    expect(Math.min(...plain)).toBeLessThan(0);
    const keep = { current: [] as ReturnType<typeof setTimeout>[] };
    const on = await ran((start, b, fn) => atBoundary(start, b, fn, keep));
    expect(on).toHaveLength(BS.length);
    expect(Math.min(...on)).toBeGreaterThanOrEqual(0);
    // Each wait for the rest is kept with the first, so clearing them all ends it.
    expect(keep.current.length).toBeGreaterThan(BS.length);
  });

  it('goes off once each, at its boundary, when the browser is on time', async () => {
    const keep = { current: [] as ReturnType<typeof setTimeout>[] };
    const on = await ran((start, b, fn) => atBoundary(start, b, fn, keep));
    expect(on).toHaveLength(BS.length);
    expect(Math.min(...on)).toBeGreaterThanOrEqual(0);
  });

  it('cleared before its boundary, never goes off', async () => {
    early();
    const keep = { current: [] as ReturnType<typeof setTimeout>[] };
    let fired = 0;
    atBoundary(performance.now(), 200, () => fired++, keep);
    await after(100);
    for (const h of keep.current) clearTimeout(h);
    await after(250);
    expect(fired).toBe(0);
  });
});
