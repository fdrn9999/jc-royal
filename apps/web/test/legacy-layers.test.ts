import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The table's legacy layers (the check's knocks, chips landing) on the shared engine, against a recording stand-in for
 * Web Audio: they are the engine's own voices (no second context, engine or mixer), through its mixer and effects
 * fader once, at their scale, and they stop with the table (mute, effects off, a hidden tab, the table's stop).
 */
class Param {
  calls: [string, ...number[]][] = [];
  private v = 1;
  get value() {
    return this.v;
  }
  set value(v: number) {
    this.calls.push(['value', v]);
    this.v = v;
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push(['setValueAtTime', v, t]);
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push(['linearRampToValueAtTime', v, t]);
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.calls.push(['exponentialRampToValueAtTime', v, t]);
  }
  setTargetAtTime(v: number, t: number, c: number) {
    this.calls.push(['setTargetAtTime', v, t, c]);
  }
  cancelScheduledValues(t: number) {
    this.calls.push(['cancelScheduledValues', t]);
  }
}

class Node {
  out: Node | null = null;
  connect(to: Node) {
    this.out = to;
    return to;
  }
  disconnect() {}
}

class Gain extends Node {
  gain = new Param();
}

class Source extends Node {
  starts: number[] = [];
  stops: number[] = [];
  frequency = new Param();
  playbackRate = new Param();
  type = '';
  buffer: unknown = null;
  onended: (() => void) | null = null;
  start(t = 0) {
    this.starts.push(t);
  }
  stop(t = 0) {
    this.stops.push(t);
  }
}

/** Which recordings the network has: none (every MP3 fails), or all of them. */
let recordings = false;

class Ctx {
  static all: Ctx[] = [];
  static get last() {
    return Ctx.all.at(-1)!;
  }
  currentTime = 10;
  state = 'running';
  sampleRate = 48000;
  destination = new Node();
  gains: Gain[] = [];
  sources: Source[] = [];
  constructor() {
    Ctx.all.push(this);
  }
  createGain() {
    const g = new Gain();
    this.gains.push(g);
    return g;
  }
  createOscillator() {
    const s = new Source();
    this.sources.push(s);
    return s;
  }
  createBufferSource() {
    const s = new Source();
    this.sources.push(s);
    return s;
  }
  createBuffer(_ch: number, size: number) {
    const data = new Float32Array(size);
    return { getChannelData: () => data };
  }
  createBiquadFilter() {
    return Object.assign(new Node(), { type: '', frequency: { value: 0 }, Q: { value: 0 } });
  }
  createDynamicsCompressor() {
    return Object.assign(new Node(), { threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() });
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    this.state = 'closed';
    return Promise.resolve();
  }
  addEventListener() {}
  decodeAudioData(buf: ArrayBuffer) {
    return recordings ? Promise.resolve({ duration: 0.3, length: buf.byteLength, recorded: true }) : Promise.reject(new Error('no recordings here'));
  }
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

let now = 0;
const doc = { hidden: false };

/** A fresh engine (the module's singleton), unlocked, with or without the recordings. */
async function engine(withRecordings: boolean) {
  recordings = withRecordings;
  vi.resetModules();
  const audio = await import('@jc/audio');
  const sfx = await import('../src/game/sfx');
  audio.sound.update({ muted: false, effects: 1, master: 1 });
  audio.sound.unlock();
  audio.sound.table.preload();
  await flush();
  now += 10_000;
  return { ...audio, ...sfx, ctx: Ctx.last };
}

/** The nodes one call made. */
function made(ctx: Ctx, f: () => unknown) {
  const [g, s] = [ctx.gains.length, ctx.sources.length];
  const ok = f();
  return { ok, gains: ctx.gains.slice(g), sources: ctx.sources.slice(s) };
}

beforeAll(() => {
  vi.stubGlobal('window', { AudioContext: Ctx, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('fetch', () => Promise.resolve(recordings ? { ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(1000)) } : { ok: false }));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
beforeEach(() => {
  doc.hidden = false;
});

describe('the legacy layers when every MP3 fails (the synthesized voices)', () => {
  it('the check knocks (two bursts 110 ms apart) through its own fader into the effects fader, at its own volumes', async () => {
    const { sound, ctx } = await engine(false);
    // No recordings at all: the table's own sounds cannot play, the layers still do.
    expect(sound.table.play('action_check')).toBe(false);
    const { ok, gains, sources } = made(ctx, () => sound.table.layer('legacy_check', 1));
    expect(ok).toBe(true);
    const [master, fx] = ctx.gains;
    const [bus, ...parts] = gains;
    expect(bus!.out).toBe(fx);
    expect(fx!.out).toBe(master);
    // At scale 1 its fader is never set: the voice's own volumes (0.18, 0.14), the effects and master faders once.
    expect(bus!.gain.calls).toEqual([]);
    expect(parts.map((p) => p.gain.calls[0])).toEqual([
      ['value', 0.18],
      ['value', 0.14],
    ]);
    for (const p of parts) expect(p.out).toBe(bus);
    expect(sources.map((s) => s.starts[0]! - ctx.currentTime).map((t) => Math.round(t * 1000))).toEqual([0, 110]);
  });

  it('the knocks at the table’s level (staging KNOCK, above 1): the voice’s own volumes under a fader that is never clamped to 1', async () => {
    const { sound, ctx } = await engine(false);
    const { ok, gains, sources } = made(ctx, () => sound.table.layer('legacy_check', 10));
    expect(ok).toBe(true);
    const [bus, ...parts] = gains;
    expect(bus!.gain.calls).toEqual([['value', 10]]);
    expect(bus!.out).toBe(ctx.gains[1]);
    expect(parts.map((p) => p.gain.calls[0])).toEqual([
      ['value', 0.18],
      ['value', 0.14],
    ]);
    expect(sources).toHaveLength(2);
    // Muted or with the effects off, nothing sounds, however loud the layer.
    sound.update({ effects: 0 });
    now += 1000;
    expect(sound.table.layer('legacy_check', 10)).toBe(false);
  });

  it('a chip landing is the synthesized chip, its fader at the layer’s scale', async () => {
    const { sound, ctx } = await engine(false);
    const { ok, gains, sources } = made(ctx, () => sound.table.layer('legacy_chip', 0.8));
    expect(ok).toBe(true);
    const [bus] = gains;
    expect(bus!.gain.calls).toEqual([['value', 0.8]]);
    expect(bus!.out).toBe(ctx.gains[1]);
    // The chip's two tones.
    expect(sources).toHaveLength(2);
  });
});

describe('the legacy layers with the recordings', () => {
  it('a chip landing is chip.mp3 at its own 0.32, under the layer’s scale, the effects fader once', async () => {
    const { sound, ctx } = await engine(true);
    const { ok, gains, sources } = made(ctx, () => sound.table.layer('legacy_chip', 0.8));
    expect(ok).toBe(true);
    const [bus, sample] = gains;
    expect(gains).toHaveLength(2);
    expect(bus!.gain.calls).toEqual([['value', 0.8]]);
    expect(sample!.gain.calls).toEqual([['value', 0.32]]);
    expect(sample!.out).toBe(bus);
    expect(bus!.out).toBe(ctx.gains[1]);
    expect(sources).toHaveLength(1);
    expect((sources[0]!.buffer as { recorded?: boolean }).recorded).toBe(true);
    // The effects at 0.5 move only the effects fader: the layer's own stays at 0.8 (never the effects twice).
    sound.update({ effects: 0.5 });
    expect(ctx.gains[1]!.gain.calls.at(-1)).toEqual(['setTargetAtTime', 0.5, ctx.currentTime, 0.01]);
    expect(bus!.gain.calls).toEqual([['value', 0.8]]);
    // The table's recordings play beside it, on the same context.
    now += 1000;
    expect(sound.table.play('action_check')).toBe(true);
    expect(Ctx.all.filter((c) => c.state !== 'closed').at(-1)).toBe(ctx);
  });

  it('the check knocks are the engine’s check even with check.mp3 absent (the synthesized one, as before)', async () => {
    const { sound, ctx } = await engine(true);
    const { sources } = made(ctx, () => sound.table.layer('legacy_check', 1));
    expect(sources).toHaveLength(2);
    for (const s of sources) expect((s.buffer as { recorded?: boolean } | null)?.recorded).toBeUndefined();
  });
});

describe('when the layers do not sound, and when they stop', () => {
  it('nothing while muted, with the effects at nothing, or in a hidden tab', async () => {
    const { sound, ctx } = await engine(false);
    sound.update({ muted: true });
    expect(made(ctx, () => sound.table.layer('legacy_chip', 1))).toMatchObject({ ok: false, gains: [], sources: [] });
    sound.update({ muted: false, effects: 0 });
    now += 1000;
    expect(made(ctx, () => sound.table.layer('legacy_check', 1))).toMatchObject({ ok: false, gains: [], sources: [] });
    sound.update({ effects: 1 });
    doc.hidden = true;
    now += 1000;
    expect(made(ctx, () => sound.table.layer('legacy_chip', 1))).toMatchObject({ ok: false, gains: [], sources: [] });
    doc.hidden = false;
    now += 1000;
    expect(sound.table.layer('legacy_chip', 1)).toBe(true);
  });

  it('a layer at scale 0 is not started at all', async () => {
    const { sound, ctx } = await engine(false);
    expect(made(ctx, () => sound.table.layer('legacy_chip', 0))).toMatchObject({ ok: false, gains: [], sources: [] });
  });

  it('muting, the effects at nothing, the table’s stop and its stopLayers each end what still sounds', async () => {
    const { sound, ctx } = await engine(false);
    const stops: [string, () => void][] = [
      ['mute', () => sound.update({ muted: true })],
      ['effects off', () => sound.update({ effects: 0 })],
      ['stopAll (leave, a hidden tab)', () => sound.table.stopAll('leave')],
      ['stopLayers (next hand, resync, skip)', () => sound.table.stopLayers('next hand')],
    ];
    for (const [why, stop] of stops) {
      sound.update({ muted: false, effects: 1 });
      now += 1000;
      const knock = made(ctx, () => sound.table.layer('legacy_check', 1));
      now += 60;
      const chip = made(ctx, () => sound.table.layer('legacy_chip', 0.8));
      expect([knock.ok, chip.ok], why).toEqual([true, true]);
      stop();
      for (const m of [knock, chip]) {
        // Its own fader falls to nothing, and each part stops (one not started yet, before it starts).
        expect(m.gains[0]!.gain.calls.at(-1)?.slice(0, 2), why).toEqual(['setTargetAtTime', 0]);
        for (const s of m.sources) expect(s.stops.length, why).toBeGreaterThanOrEqual(2);
      }
      const second = knock.sources[1]!;
      expect(second.stops.at(-1), why).toBeLessThanOrEqual(second.starts[0]!);
    }
  });

  it('what is over is not stopped again, and a stopped layer frees its place for the next sound', async () => {
    const { sound, ctx, MAX_VOICES } = await engine(false);
    // Five long sounds and a knock: every place taken; a chip, a background sound, is dropped (never one in their place).
    const long = ['win', 'allin', 'complete', 'showdown', 'turn'] as const;
    expect(long).toHaveLength(MAX_VOICES - 1);
    for (const id of long) sound.play(id);
    expect(sound.table.layer('legacy_check', 1)).toBe(true);
    now += 60;
    expect(sound.table.layer('legacy_chip', 1)).toBe(false);
    // The knock stopped (a new hand), its place is free again: the chip plays.
    sound.table.stopLayers('next hand');
    now += 60;
    expect(sound.table.layer('legacy_chip', 1)).toBe(true);
    // Once a layer is over (its parts ended on the audio clock), the next stop touches nothing.
    for (const s of ctx.sources) s.onended?.();
    const before = ctx.gains.map((g) => g.gain.calls.length);
    sound.table.stopLayers('next hand');
    expect(ctx.gains.map((g) => g.gain.calls.length)).toEqual(before);
  });

  it('a layer held up by suspended audio (a call, the app switcher) is still stopped, however long the wall clock ran', async () => {
    const { sound, ctx } = await engine(false);
    const knock = made(ctx, () => sound.table.layer('legacy_check', 1));
    expect(knock.ok).toBe(true);
    // The audio clock stands still (no part has ended, the second knock has not started); the page's clock runs on.
    now += 5000;
    sound.table.stopLayers('next hand');
    expect(knock.gains[0]!.gain.calls.at(-1)?.slice(0, 2)).toEqual(['setTargetAtTime', 0]);
    const second = knock.sources[1]!;
    expect(second.stops.at(-1)).toBeLessThanOrEqual(second.starts[0]!);
    // And by the table's stop (leaving it) as well.
    now += 1000;
    const chip = made(ctx, () => sound.table.layer('legacy_chip', 1));
    now += 5000;
    sound.table.stopAll('leave');
    expect(chip.gains[0]!.gain.calls.at(-1)?.slice(0, 2)).toEqual(['setTargetAtTime', 0]);
  });

  it('chips landing together are one chip (the engine’s 50 ms between chips); a knock, 80 ms between checks', async () => {
    const { sound } = await engine(false);
    expect(sound.table.layer('legacy_chip', 1)).toBe(true);
    now += 20;
    expect(sound.table.layer('legacy_chip', 0.8)).toBe(false);
    now += 40;
    expect(sound.table.layer('legacy_chip', 0.8)).toBe(true);
    expect(sound.table.layer('legacy_check', 1)).toBe(true);
    now += 30;
    expect(sound.table.layer('legacy_check', 1)).toBe(false);
  });

  it('an Academy sound plays as before: its fader never set, and the table’s stop leaves it alone', async () => {
    const { sound, ctx } = await engine(false);
    const { gains, sources } = made(ctx, () => sound.play('chip'));
    expect(gains[0]!.gain.calls).toEqual([]);
    sound.table.stopLayers('next hand');
    sound.table.stopAll('leave');
    expect(gains[0]!.gain.calls).toEqual([]);
    for (const s of sources) expect(s.stops).toHaveLength(1);
  });
});

describe('playSound', () => {
  it('sends a layer to the table’s layer at its scale (1 when absent), a recording to the table’s play', async () => {
    const { sound, playSound } = await engine(false);
    const layer = vi.spyOn(sound.table, 'layer');
    const play = vi.spyOn(sound.table, 'play');
    playSound({ at: 0, id: 'legacy_chip', scale: 0.8 }, 't:h');
    playSound({ at: 0, id: 'legacy_check' }, 't:h');
    expect(layer.mock.calls).toEqual([
      ['legacy_chip', 0.8],
      ['legacy_check', 1],
    ]);
    expect(play).not.toHaveBeenCalled();
    playSound({ at: 0, id: 'action_check' }, 't:h');
    expect(play.mock.calls).toEqual([['action_check', 1, {}]]);
    expect(layer).toHaveBeenCalledTimes(2);
  });
});
