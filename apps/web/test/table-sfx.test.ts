import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAX_VOICES, Mixer, TABLE_POLICY, TABLE_SFX, TABLE_SOUND_IDS, TableSfx, tableOutputGain, tableVoiceGain, type TableSoundId } from '@jc/audio';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The table's recordings on disk (copied from the download set, nothing else). */
const DIR = fileURLToPath(new URL('../../../packages/audio/src/sfx/table/', import.meta.url));

class Param {
  value = 1;
  calls: [string, ...number[]][] = [];
  setTargetAtTime(v: number, t: number, c: number) {
    this.calls.push(['setTargetAtTime', v, t, c]);
  }
}
class Node {
  out: Node | null = null;
  disconnected = false;
  connect(to: Node) {
    this.out = to;
    return to;
  }
  disconnect() {
    this.disconnected = true;
  }
}
class Gain extends Node {
  gain = new Param();
}
class Source extends Node {
  buffer: { duration: number } | null = null;
  starts: number[][] = [];
  stops: number[] = [];
  onended: (() => void) | null = null;
  start(...a: number[]) {
    this.starts.push(a);
  }
  stop(t = 0) {
    this.stops.push(t);
  }
}
class Ctx {
  currentTime = 5;
  state = 'running';
  gains: Gain[] = [];
  sources: Source[] = [];
  decoded: number = 0;
  createGain() {
    const g = new Gain();
    this.gains.push(g);
    return g;
  }
  createBufferSource() {
    const s = new Source();
    this.sources.push(s);
    return s;
  }
  decodeAudioData(buf: ArrayBuffer) {
    this.decoded++;
    return Promise.resolve({ duration: buf.byteLength / 1000 });
  }
}

/** A table engine on a stand-in context: `missing` keys are not found by the fetch. */
function rig(opts: { missing?: TableSoundId[]; settings?: { master: number; effects: number; muted: boolean } } = {}) {
  const ctx = new Ctx();
  const fx = new Gain();
  const settings = opts.settings ?? { master: 0.8, effects: 0.8, muted: false };
  let unlocked = true;
  const sfx = new TableSfx({ output: () => (unlocked ? { ctx: ctx as unknown as AudioContext, into: fx as unknown as GainNode } : null), settings: () => settings });
  const logs: string[] = [];
  sfx.log = (kind, msg) => logs.push(`${kind} ${msg}`);
  const fetched: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    fetched.push(url);
    const id = TABLE_SOUND_IDS.find((k) => TABLE_SFX[k].url === url)!;
    // Each recording "lasts" 1 s (12.6 s for the ticker), so voices overlap.
    const bytes = id === 'ticker' ? 12600 : 1000;
    return Promise.resolve(opts.missing?.includes(id) ? { ok: false } : { ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(bytes)) });
  });
  return { ctx, fx, settings, sfx, logs, fetched, lock: (v: boolean) => (unlocked = !v) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeAll(() => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('document', { hidden: false });
});
afterAll(() => vi.unstubAllGlobals());
let clock = 0;
beforeEach(() => {
  // Far apart between tests, so no gap of one test holds back the next.
  clock += 100_000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});

describe('table sound mapping', () => {
  it('has the 18 keys, each with its own file, and win_awesome is effect_win_awsome.mp3', () => {
    expect(TABLE_SOUND_IDS.sort()).toEqual(
      ['action_allin', 'action_bet', 'action_call', 'action_check', 'action_fold', 'action_raise', 'alert', 'card_distribute', 'card_shuffle', 'chip', 'chip_allin', 'chip_drop', 'game_start', 'showdown', 'switch', 'ticker', 'win', 'win_awesome'].sort(),
    );
    expect(TABLE_SFX.win_awesome.file).toBe('effect_win_awsome.mp3');
    expect(TABLE_SFX.action_bet.file).not.toBe(TABLE_SFX.action_raise.file);
    const files = new Set(TABLE_SOUND_IDS.map((k) => TABLE_SFX[k].file));
    expect(files.size).toBe(18);
    for (const k of TABLE_SOUND_IDS) {
      const s = TABLE_SFX[k];
      // Relative to the module (the bundler's URL), with the file's own name and case.
      expect(s.url.endsWith(`/sfx/table/${s.file}`), k).toBe(true);
      expect(existsSync(`${DIR}${s.file}`), s.file).toBe(true);
      expect(s.gain).toBe(1);
    }
  });

  it('only the table recordings are in the folder', () => {
    expect(readdirSync(DIR).sort()).toEqual([...new Set(TABLE_SOUND_IDS.map((k) => TABLE_SFX[k].file))].sort());
  });

  it('every key has a gap, a voice count and a rank; cards and chips may overlap', () => {
    for (const k of TABLE_SOUND_IDS) {
      expect(TABLE_POLICY.gap[k], k).toBeGreaterThan(0);
      expect(TABLE_POLICY.voices?.[k], k).toBeGreaterThanOrEqual(1);
    }
    expect(TABLE_SFX.chip.voices).toBeGreaterThanOrEqual(2);
    expect(TABLE_SFX.card_distribute.voices).toBeGreaterThanOrEqual(2);
    for (const k of ['alert', 'showdown', 'win', 'win_awesome'] as const) expect(TABLE_SFX[k].rank).toBe(2);
  });
});

describe('table sound volume', () => {
  it('voice = clamp(effects × scale × sample, 0, 1); output = muted ? 0 : master × voice', () => {
    expect(tableVoiceGain(0.8, 1)).toBeCloseTo(0.8);
    expect(tableVoiceGain(0.8, 0.5)).toBeCloseTo(0.4);
    expect(tableVoiceGain(0.8, 1.2)).toBeCloseTo(0.96);
    expect(tableVoiceGain(1, 1.2)).toBe(1);
    expect(tableVoiceGain(0.5, 1, 3)).toBe(1);
    expect(tableVoiceGain(0, 1)).toBe(0);
    expect(tableVoiceGain(0.8, Number.NaN)).toBe(0);
    expect(tableVoiceGain(0.8, -1)).toBe(0);
    expect(tableOutputGain({ master: 0.5, effects: 0.8, muted: false }, 1)).toBeCloseTo(0.4);
    expect(tableOutputGain({ master: 0.5, effects: 0.8, muted: true }, 1)).toBe(0);
    expect(tableOutputGain({ master: 1, effects: 1, muted: false }, 1.2)).toBe(1);
  });

  it('a voice fader adds only what the effects fader does not: effects × voice fader = the voice level', async () => {
    const r = rig({ settings: { master: 0.7, effects: 0.8, muted: false } });
    r.sfx.preload();
    await flush();
    await flush();
    expect(r.sfx.play('card_distribute', 1.2)).toBe(true);
    const g = r.ctx.gains.at(-1)!;
    expect(0.8 * g.gain.value).toBeCloseTo(tableVoiceGain(0.8, 1.2));
    expect(g.out).toBe(r.fx);
    // At the top: never above 1 in all.
    r.settings.effects = 1;
    r.sfx.play('switch', 1.2);
    expect(r.ctx.gains.at(-1)!.gain.value).toBe(1);
  });
});

describe('table sound engine', () => {
  it('plays a new source per play over one decoded buffer, and nothing before it is decoded', async () => {
    const r = rig();
    r.sfx.preload();
    // Fetched, not decoded yet: skipped, never a stand-in.
    expect(r.sfx.play('chip')).toBe(false);
    await flush();
    await flush();
    expect(r.ctx.decoded).toBe(18);
    expect(r.sfx.play('chip')).toBe(true);
    clock += 200;
    expect(r.sfx.play('chip')).toBe(true);
    expect(r.ctx.sources.length).toBe(2);
    expect(r.ctx.sources[0]).not.toBe(r.ctx.sources[1]);
    expect(r.ctx.sources[0]!.buffer).toBe(r.ctx.sources[1]!.buffer);
    // Preloading again fetches nothing more.
    r.sfx.preload();
    expect(r.fetched.length).toBe(18);
  });

  it('a recording that is not there is skipped, said once', async () => {
    const r = rig({ missing: ['chip_drop'] });
    r.sfx.preload();
    await flush();
    await flush();
    expect(r.sfx.play('chip_drop')).toBe(false);
    expect(r.sfx.play('chip_drop')).toBe(false);
    r.sfx.decode(r.ctx as unknown as AudioContext);
    expect(r.logs.filter((l) => l.startsWith('warn')).length).toBe(1);
    expect(r.logs.find((l) => l.startsWith('warn'))).toContain('effect_chip_drop.mp3');
    expect(r.ctx.sources.length).toBe(0);
    // The others still play.
    expect(r.sfx.play('chip')).toBe(true);
  });

  it('muted, the effects at 0, locked or a hidden tab: nothing plays', async () => {
    const r = rig();
    r.sfx.preload();
    await flush();
    await flush();
    r.settings.muted = true;
    expect(r.sfx.play('alert')).toBe(false);
    r.settings.muted = false;
    r.settings.effects = 0;
    expect(r.sfx.play('alert')).toBe(false);
    r.settings.effects = 0.8;
    r.lock(true);
    expect(r.sfx.play('alert')).toBe(false);
    r.lock(false);
    (document as { hidden: boolean }).hidden = true;
    expect(r.sfx.play('alert')).toBe(false);
    (document as { hidden: boolean }).hidden = false;
    expect(r.ctx.sources.length).toBe(0);
    expect(r.sfx.play('alert')).toBe(true);
  });

  it('stop(key) stops every voice of the key; an owner stops only its own; stopAll stops them all', async () => {
    const r = rig();
    r.sfx.preload();
    await flush();
    await flush();
    r.sfx.play('chip');
    clock += 100;
    r.sfx.play('chip');
    r.sfx.play('action_call');
    expect(r.sfx.playing('chip')).toBe(2);
    r.sfx.stop('chip', 'test');
    expect(r.sfx.playing('chip')).toBe(0);
    expect(r.ctx.sources[0]!.stops.length).toBe(1);
    expect(r.ctx.sources[1]!.stops.length).toBe(1);
    expect(r.ctx.sources[2]!.stops.length).toBe(0);
    clock += 1000;
    r.sfx.play('ticker', 0.6, { owner: 'runout' });
    r.sfx.stop('ticker', 'test', 'timer');
    expect(r.sfx.playing('ticker')).toBe(1);
    r.sfx.stop('ticker', 'test', 'runout');
    expect(r.sfx.playing('ticker')).toBe(0);
    clock += 1000;
    r.sfx.play('ticker', 0.6, { owner: 'timer', duration: 0.36 });
    expect(r.ctx.sources.at(-1)!.starts.at(-1)).toEqual([0, 0, 0.36]);
    r.sfx.play('alert');
    r.sfx.stopAll('mute');
    expect(r.sfx.playing()).toBe(0);
  });

  it('a voice that ends is let go', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const r = rig();
      r.sfx.preload();
      await vi.advanceTimersByTimeAsync(1);
      expect(r.sfx.play('switch')).toBe(true);
      const src = r.ctx.sources[0]!;
      src.onended?.();
      expect(r.sfx.playing()).toBe(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(src.disconnected).toBe(true);
      expect(r.ctx.gains[0]!.disconnected).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('chips and cards overlap, a key past its voices stops its oldest, the ticker holds one', async () => {
    const r = rig();
    r.sfx.preload();
    await flush();
    await flush();
    for (let i = 0; i < 4; i++) {
      expect(r.sfx.play('chip')).toBe(true);
      clock += 60;
    }
    expect(r.sfx.playing('chip')).toBe(TABLE_SFX.chip.voices);
    expect(r.ctx.sources[0]!.stops.length).toBe(1);
    r.sfx.stopAll();
    clock += 1000;
    r.sfx.play('ticker', 0.6, { owner: 'timer' });
    clock += 1000;
    r.sfx.play('ticker', 0.6, { owner: 'runout' });
    expect(r.sfx.playing('ticker')).toBe(1);
  });

  it('a full table drops cards and chips; the alert, the showdown and a win take a place', async () => {
    const r = rig();
    r.sfx.preload();
    await flush();
    await flush();
    for (const k of ['action_fold', 'action_check', 'action_call', 'action_bet', 'game_start', 'card_shuffle'] as const) expect(r.sfx.play(k)).toBe(true);
    expect(r.sfx.playing()).toBe(MAX_VOICES);
    expect(r.sfx.play('chip')).toBe(false);
    expect(r.sfx.play('alert')).toBe(true);
    // The shuffle (background) made room.
    expect(r.sfx.playing('card_shuffle')).toBe(0);
    expect(r.sfx.playing()).toBe(MAX_VOICES);
    for (const k of ['showdown', 'win'] as const) expect(r.sfx.play(k)).toBe(true);
    expect(r.sfx.playing()).toBe(MAX_VOICES);
    expect(r.sfx.playing('alert')).toBe(1);
  });
});

describe('mixer policy', () => {
  it('never takes the place of a sound that matters more', () => {
    const m = new Mixer<TableSoundId>(TABLE_POLICY);
    const stopped: string[] = [];
    for (const k of ['alert', 'showdown', 'win', 'win_awesome'] as const) m.admit(k, 0, 5000, () => stopped.push(k));
    m.admit('action_fold', 0, 5000, () => stopped.push('action_fold'));
    m.admit('action_call', 0, 5000, () => stopped.push('action_call'));
    expect(m.voices(0)).toBe(MAX_VOICES);
    expect(m.admit('action_raise', 1, 1000)).toBe(true);
    expect(stopped).toEqual(['action_fold']);
    for (const k of ['action_check', 'action_bet']) m.admit(k as TableSoundId, 2, 1000, () => stopped.push(k));
    // Now only rank 2 and the newest rank 1: an action takes an action's place, never a win's.
    expect(m.voices(2)).toBe(MAX_VOICES);
    expect(stopped.slice(0, 1)).toEqual(['action_fold']);
    expect(stopped).not.toContain('win');
    expect(stopped).not.toContain('alert');
  });

  it('the same key again within its gap plays once; nothing waits for later', () => {
    const m = new Mixer<TableSoundId>(TABLE_POLICY);
    expect(m.admit('showdown', 0)).toBe(true);
    expect(m.admit('showdown', 10)).toBe(false);
    expect(m.admit('showdown', TABLE_SFX.showdown.gap)).toBe(true);
  });
});
