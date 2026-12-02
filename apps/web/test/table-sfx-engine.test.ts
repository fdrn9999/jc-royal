import { sound, TABLE_SFX, TABLE_SOUND_IDS } from '@jc/audio';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The table's recordings through the shared sound engine (index.ts `sound.table`), on a stand-in for Web Audio: what
 * the engine's settings (mute, the effects volume) do to them while a table is open.
 */
class Param {
  value = 1;
  calls: [string, ...number[]][] = [];
  setTargetAtTime(v: number, t: number, c: number) {
    this.calls.push(['setTargetAtTime', v, t, c]);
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
  cancelScheduledValues() {}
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
  buffer: unknown = null;
  frequency = new Param();
  type = '';
  onended: (() => void) | null = null;
  start() {}
  stop() {}
}
class Ctx {
  static last: Ctx;
  currentTime = 10;
  state = 'running';
  sampleRate = 48000;
  destination = new Node();
  gains: Gain[] = [];
  decoded = 0;
  constructor() {
    Ctx.last = this;
  }
  createGain() {
    const g = new Gain();
    this.gains.push(g);
    return g;
  }
  createOscillator() {
    return new Source();
  }
  createBufferSource() {
    return new Source();
  }
  createBuffer(_ch: number, size: number) {
    const data = new Float32Array(size);
    return { getChannelData: () => data };
  }
  createBiquadFilter() {
    return Object.assign(new Node(), { type: '', frequency: { value: 0 }, Q: { value: 0 } });
  }
  resume() {
    return Promise.resolve();
  }
  addEventListener() {}
  decodeAudioData(buf: ArrayBuffer) {
    this.decoded++;
    return Promise.resolve({ duration: buf.byteLength / 1000 });
  }
}
const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
/** Where a fader is headed: its last target, else its value. */
const level = (p: Param) => {
  const last = p.calls.filter((c) => c[0] === 'setTargetAtTime').at(-1);
  return last ? last[1] : p.value;
};

describe('the table sounds on the shared engine', () => {
  let now = 0;
  beforeAll(() => {
    vi.stubGlobal('window', { AudioContext: Ctx, addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('document', { hidden: false });
    vi.stubGlobal('fetch', (url: string) => {
      const table = TABLE_SOUND_IDS.some((k) => TABLE_SFX[k].url === url);
      return Promise.resolve(table ? { ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(1000)) } : { ok: false });
    });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('a table opened muted (sound already unlocked) has its recordings ready once the sound is back', async () => {
    sound.unlock();
    sound.update({ muted: true });
    sound.table.preload();
    await flush();
    expect(sound.table.play('chip')).toBe(false);
    sound.update({ muted: false });
    await flush();
    expect(TABLE_SOUND_IDS.every((k) => sound.table.ready(k))).toBe(true);
    now += 10_000;
    expect(sound.table.play('chip')).toBe(true);
  });

  it('the effects volume raised while a louder-than-1 voice plays: the voice never goes above 1 in all', async () => {
    sound.update({ muted: false, effects: 0.8, master: 1 });
    now += 10_000;
    const ctx = Ctx.last;
    const before = ctx.gains.length;
    expect(sound.table.play('card_distribute', 1.2)).toBe(true);
    const voice = ctx.gains.slice(before).at(-1)!;
    // effects 0.8 × scale 1.2: 0.96 in all.
    expect(0.8 * level(voice.gain)).toBeCloseTo(0.96);
    sound.update({ effects: 1 });
    expect(1 * level(voice.gain)).toBeLessThanOrEqual(1);
    expect(level(voice.gain)).toBeCloseTo(1);
    // And lowered again: the voice's own level comes back (effects 0.5 × 1.2 = 0.6).
    sound.update({ effects: 0.5 });
    expect(0.5 * level(voice.gain)).toBeCloseTo(0.6);
  });
});
