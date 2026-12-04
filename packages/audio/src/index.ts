/**
 * JC ROYAL sound engine — recorded table effects with Web Audio synthesis as the fallback.
 *
 * Ported from Elite-Poker's `useSound.js` (MIT, © 2026 OpaDips): one shared
 * AudioContext, oscillator/noise voices. Extended with a master/effects gain
 * chain, mute, persisted settings and autoplay-policy compliance (the context
 * is only created/resumed after a user gesture via `unlock()`).
 *
 * Card and chip sounds play short recordings from Pixabay (Pixabay Content License; sources in
 * THIRD_PARTY_NOTICES.md). Until a recording is fetched and decoded — or if that fails — the
 * synthesized voice plays instead, so a sound is never silently lost. The table's background music is its own
 * (music.ts, `sound.music`): its own on/off and volume, through the same master fader and mute.
 *
 * What plays is the mixer's call (mixer.ts): a burst plays once, and too much at once drops cards and chips first.
 * A sound only plays at once on a running context in a visible tab: one asked for while the tab is hidden or the
 * context is suspended (iOS, a phone call, the first moments after a tap) is dropped, not saved for later, so a tab
 * coming back or a reconnect never sets off a pile of old sounds.
 */
import { LENGTH_MS, Mixer } from './mixer';
import { BGM_TRACKS } from './bgm';
import { Music, MUSIC_DEFAULT } from './music';
import { TableSfx, type TableLayerId } from './table-sfx';

export { AMBIENT, GAP_MS, LENGTH_MS, MAX_VOICES, Mixer } from './mixer';
export type { MixPolicy } from './mixer';
export { isTableLayer, TABLE_LAYER_IDS, TABLE_POLICY, TABLE_SFX, TABLE_SOUND_IDS, TableSfx, tableOutputGain, tableVoiceGain } from './table-sfx';
export type { SfxLog, TableHost, TableLayerId, TablePlay, TableSample, TableSoundId } from './table-sfx';
export { LEAVE_GRACE_MS, Music, MUSIC_DEFAULT, MUSIC_TRIM } from './music';
export type { MusicHost, MusicSettings, MusicTrack, MusicTracks } from './music';
export { BGM_TRACKS } from './bgm';
export type { BgmTrackId } from './bgm';

export type SoundId =
  | 'deal'
  | 'flip'
  | 'chip'
  | 'check'
  | 'call'
  | 'raise'
  | 'allin'
  | 'fold'
  | 'timer'
  // My turn to act: once per decision
  | 'turn'
  | 'showdown'
  | 'win'
  // Academy feedback
  | 'select'
  | 'correct'
  | 'wrong'
  | 'complete';

export interface AudioSettings {
  master: number;
  effects: number;
  muted: boolean;
  /** The table's background music (music.ts): on unless turned off, at its own volume under the master's. */
  musicOn: boolean;
  music: number;
}

const KEY = 'jc.audio';
/**
 * Events that count as a user gesture for audio. iOS Safari only starts audio from the end of a touch (touchend, a
 * tap's click), not from touchstart or a touch's pointerdown.
 */
const GESTURES = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const;
const DEFAULTS: AudioSettings = { master: 0.8, effects: 0.8, muted: false, musicOn: true, music: MUSIC_DEFAULT };

/**
 * Recorded voices. The files are peak-normalised; `volume` brings each one to the loudness
 * (RMS of the audible part) of the synthesized voice it replaces, with a -36 dB floor for the
 * very soft card noises. As played (ffmpeg volumedetect over the audible part, times `volume`): cards and the fold
 * -34 dB, chips and actions -27 to -31 dB, and my win -27 dB, so it is not quieter than someone else's chips.
 */
const SAMPLES: Partial<Record<SoundId, { url: string; volume: number }>> = {
  deal: { url: new URL('./sfx/deal.mp3', import.meta.url).href, volume: 0.5 },
  flip: { url: new URL('./sfx/flip.mp3', import.meta.url).href, volume: 0.19 },
  chip: { url: new URL('./sfx/chip.mp3', import.meta.url).href, volume: 0.32 },
  call: { url: new URL('./sfx/call.mp3', import.meta.url).href, volume: 0.31 },
  raise: { url: new URL('./sfx/raise.mp3', import.meta.url).href, volume: 0.56 },
  allin: { url: new URL('./sfx/allin.mp3', import.meta.url).href, volume: 0.33 },
  fold: { url: new URL('./sfx/fold.mp3', import.meta.url).href, volume: 0.09 },
  win: { url: new URL('./sfx/win.mp3', import.meta.url).href, volume: 0.6 },
};

/** The engine's voice each of the table's layers plays (table-sfx.ts TableLayerId). */
const LAYER_VOICE: Readonly<Record<TableLayerId, SoundId>> = { legacy_check: 'check', legacy_chip: 'chip' };

function readSettings(): AudioSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = { ...DEFAULTS, ...(JSON.parse(raw) as Partial<AudioSettings>) };
      return { ...s, music: Number.isFinite(s.music) ? clamp01(s.music) : DEFAULTS.music, musicOn: s.musicOn !== false };
    }
  } catch {
    /* storage unavailable */
  }
  return { ...DEFAULTS };
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private fx: GainNode | null = null;
  private unlocked = false;
  private files = new Map<SoundId, Promise<ArrayBuffer | null>>();
  private buffers = new Map<SoundId, AudioBuffer>();
  private decoding = false;
  private mixer = new Mixer();
  /** While a sound is being started: the fader its parts play through, and the parts, should the mixer need its place. */
  private current: { bus: GainNode; parts: Part[] } | null = null;
  /** The table's layers (`table.layer`) not over yet: each one's stop. */
  private layers = new Set<() => void>();
  private gesture: (() => void) | null = null;
  private listeners = new Set<(s: AudioSettings) => void>();
  settings: AudioSettings = typeof window === 'undefined' ? { ...DEFAULTS } : readSettings();
  /**
   * The table's background music: into the master fader once audio is unlocked; a refused start waits for a gesture.
   * Each recording (bgm.ts) is streamed by the page from its own static file (not in a script), only once a table that
   * chose it opens with music on.
   */
  readonly music = new Music(
    {
      output: () => (this.unlocked && this.ctx && this.master && this.ctx.state !== 'closed' ? { ctx: this.ctx, into: this.master } : null),
      needGesture: () => this.listen(),
      settings: () => this.settings,
    },
    BGM_TRACKS,
  );
  /**
   * The holdem table's recorded effects (table-sfx.ts): their own keys, files and mixer, through this engine's context
   * and effects fader (so the master, the effects volume and mute are the same ones), never the music's.
   */
  readonly table = new TableSfx({
    output: () => {
      const ctx = this.ready();
      return ctx && this.fx ? { ctx, into: this.fx } : null;
    },
    settings: () => this.settings,
    context: () => (this.unlocked && this.ctx && this.ctx.state !== 'closed' ? this.ctx : null),
    // The layers are this engine's own voices, through its mixer and effects fader like any other: no second context,
    // engine or mixer. Only their place in the table's life is the table's (they stop with its voices).
    layer: (id, scale) => this.start(LAYER_VOICE[id], scale, true),
    stopLayers: () => this.stopLayers(),
  });

  /** Must be called from a user gesture (click/keydown/touch). */
  unlock() {
    if (typeof window === 'undefined') return;
    try {
      if (!this.ctx) {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.fx = this.ctx.createGain();
        this.fx.connect(this.master);
        this.master.connect(this.ctx.destination);
        this.applyGains();
        // iOS suspends ("interrupted") the context for a call or the app switcher: the next tap starts it again.
        this.ctx.addEventListener('statechange', () => {
          if (this.ctx && this.ctx.state !== 'running') this.listen();
          this.music.sync();
        });
      }
      const ctx = this.ctx;
      if (ctx.state !== 'running') void ctx.resume().then(() => ctx.state === 'running' && this.unlisten(), () => {});
      else this.unlisten();
      // Older iOS only lets a context sound after something played inside the gesture itself.
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      src.connect(ctx.destination);
      src.start();
      this.unlocked = true;
      this.decode(ctx);
      this.table.decode(ctx);
      // Inside the gesture: a browser that refused the music before a tap lets it start now; started, the tap it
      // waited for is not needed any more (refused again, it asks for the next one).
      this.music.sync();
      if (ctx.state === 'running') this.unlisten();
    } catch {
      /* audio unsupported */
    }
  }

  /** Starts downloading the recordings (no AudioContext needed, so it can run before the first gesture). */
  preload() {
    if (typeof window === 'undefined' || typeof fetch !== 'function' || this.files.size) return;
    for (const [id, s] of Object.entries(SAMPLES) as [SoundId, { url: string }][]) {
      this.files.set(
        id,
        fetch(s.url)
          .then((r) => (r.ok ? r.arrayBuffer() : null))
          .catch(() => null),
      );
    }
  }

  private decode(ctx: AudioContext) {
    if (this.decoding) return;
    this.decoding = true;
    this.preload();
    for (const [id, file] of this.files) {
      void file
        .then((buf) => (buf ? ctx.decodeAudioData(buf) : null))
        .then((b) => b && this.buffers.set(id, b))
        .catch(() => {
          /* keep the synthesized voice */
        });
    }
  }

  /** Unlocks audio on the first interaction; the listeners stay until the context is actually running. */
  installAutoUnlock() {
    if (typeof window === 'undefined') return;
    this.preload();
    if (this.ctx?.state !== 'running') this.listen();
  }

  private listen() {
    if (this.gesture || typeof window === 'undefined') return;
    this.gesture = () => this.unlock();
    for (const ev of GESTURES) window.addEventListener(ev, this.gesture, { passive: true });
  }

  private unlisten() {
    // Music the browser refused to start before a tap still waits for one.
    if (!this.gesture || this.music.blocked) return;
    for (const ev of GESTURES) window.removeEventListener(ev, this.gesture);
    this.gesture = null;
  }

  update(patch: Partial<AudioSettings>) {
    this.settings = { ...this.settings, ...patch };
    this.settings.master = clamp01(this.settings.master);
    this.settings.effects = clamp01(this.settings.effects);
    this.settings.music = clamp01(this.settings.music);
    this.settings.musicOn = this.settings.musicOn !== false;
    try {
      localStorage.setItem(KEY, JSON.stringify(this.settings));
    } catch {
      /* ignore */
    }
    this.applyGains();
    // Muted (or the effects at nothing): the table's voices stop now, so none plays on once the sound is back.
    if (this.settings.muted || this.settings.effects <= 0) this.table.stopAll(this.settings.muted ? 'mute' : 'effects off');
    else this.table.retune();
    this.music.sync();
    for (const l of this.listeners) l(this.settings);
  }

  subscribe(fn: (s: AudioSettings) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private applyGains() {
    if (!this.master || !this.fx || !this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.settings.muted ? 0 : this.settings.master, t, 0.01);
    this.fx.gain.setTargetAtTime(this.settings.effects, t, 0.01);
  }

  private ready(): AudioContext | null {
    if (!this.unlocked || !this.ctx || this.settings.muted) return null;
    // A suspended context's clock stands still: what is started on it would all sound together once it runs again.
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
      return null;
    }
    return this.ctx;
  }

  private tone(o: { type?: OscillatorType; freq: number; endFreq?: number; start?: number; duration?: number; volume?: number }) {
    const ctx = this.ready();
    if (!ctx || !this.fx) return;
    const t0 = ctx.currentTime + (o.start ?? 0);
    const dur = o.duration ?? 0.15;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.freq, t0);
    if (o.endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(o.endFreq, 1), t0 + dur);
    // From now, not only from t0: a source can play the frame just before t0, which would sound at the default gain 1.
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(o.volume ?? 0.2, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(this.current?.bus ?? this.fx);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
    this.current?.parts.push({ src: osc, t0 });
  }

  private noise(o: { duration?: number; volume?: number; filterFreq?: number; start?: number }) {
    const ctx = this.ready();
    if (!ctx || !this.fx) return;
    const dur = o.duration ?? 0.08;
    const t0 = ctx.currentTime + (o.start ?? 0);
    const size = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buffer = ctx.createBuffer(1, size, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < size; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-4 * (i / size));
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = o.filterFreq ?? 2200;
    filter.Q.value = 0.8;
    const gain = ctx.createGain();
    // As in tone(): from now, so no frame plays at the default gain 1.
    gain.gain.value = o.volume ?? 0.15;
    gain.gain.setValueAtTime(o.volume ?? 0.15, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.current?.bus ?? this.fx);
    src.start(t0);
    src.stop(t0 + dur);
    this.current?.parts.push({ src, t0 });
  }

  private sample(buffer: AudioBuffer, volume: number) {
    const ctx = this.ready();
    if (!ctx || !this.fx) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain);
    gain.connect(this.current?.bus ?? this.fx);
    src.start();
    this.current?.parts.push({ src, t0: ctx.currentTime });
  }

  play(id: SoundId) {
    this.start(id, 1, false);
  }

  /**
   * Starts `id` now, its fader at `scale` (its voice's own volumes under it, the effects fader over it, each once), or
   * not at all (a hidden tab, audio locked or muted, the mixer's no): whether it plays. `layer`: one of the table's,
   * which stops with the table's voices.
   */
  private start(id: SoundId, scale: number, layer: boolean): boolean {
    if (typeof document !== 'undefined' && document.hidden) return false;
    const ctx = this.ready();
    if (!ctx || !this.fx) return false;
    const recorded = this.buffers.get(id);
    const length = recorded ? recorded.duration * 1000 : LENGTH_MS[id];
    const parts: Part[] = [];
    let bus: GainNode | undefined;
    const stop = () => {
      this.layers.delete(stop);
      if (bus) fade(ctx, bus, parts);
    };
    const now = performance.now();
    if (!this.mixer.admit(id, now, length, stop)) return false;
    bus = ctx.createGain();
    if (scale !== 1) bus.gain.value = Math.max(0, Number.isFinite(scale) ? scale : 0);
    bus.connect(this.fx);
    this.current = { bus, parts };
    try {
      this.voice(id);
    } finally {
      this.current = null;
    }
    if (layer && parts.length) {
      // Over once every part has ended, on the audio clock: not the page's, which runs on while the context is
      // suspended (a call, the app switcher) and its parts wait to sound once it runs again.
      this.layers.add(stop);
      let left = parts.length;
      for (const p of parts)
        p.src.onended = () => {
          if (--left === 0) this.layers.delete(stop);
        };
    }
    return true;
  }

  /** Stops the table's layers not over yet (and frees their places in the mixer): how many. */
  private stopLayers(): number {
    const live = [...this.layers];
    for (const s of live) {
      s();
      this.mixer.release(s);
    }
    this.layers.clear();
    return live.length;
  }

  private voice(id: SoundId) {
    const recorded = this.buffers.get(id);
    if (recorded) return this.sample(recorded, SAMPLES[id]!.volume);
    switch (id) {
      case 'deal':
        this.noise({ duration: 0.09, volume: 0.14, filterFreq: 1800 });
        this.noise({ duration: 0.05, volume: 0.07, filterFreq: 3200, start: 0.03 });
        return;
      case 'flip':
        this.noise({ duration: 0.06, volume: 0.12, filterFreq: 2600 });
        this.tone({ type: 'triangle', freq: 520, endFreq: 760, duration: 0.07, volume: 0.05, start: 0.02 });
        return;
      case 'chip':
        this.tone({ type: 'triangle', freq: 1900, endFreq: 1100, duration: 0.045, volume: 0.14 });
        this.tone({ type: 'sine', freq: 950, endFreq: 620, duration: 0.07, volume: 0.1, start: 0.02 });
        return;
      case 'check':
        this.noise({ duration: 0.04, volume: 0.18, filterFreq: 600 });
        this.noise({ duration: 0.04, volume: 0.14, filterFreq: 600, start: 0.11 });
        return;
      case 'call':
        this.voice('chip');
        this.tone({ type: 'sine', freq: 1300, endFreq: 700, duration: 0.055, volume: 0.1, start: 0.08 });
        return;
      case 'raise':
        for (let i = 0; i < 3; i++) this.tone({ type: 'triangle', freq: 1700 + i * 120, endFreq: 1000, duration: 0.05, volume: 0.11, start: i * 0.06 });
        return;
      case 'allin':
        for (let i = 0; i < 10; i++) {
          const f = 900 + Math.random() * 900;
          this.tone({ type: 'triangle', freq: f, endFreq: f * 0.55, duration: 0.16, volume: 0.08, start: i * 0.035 });
        }
        this.noise({ duration: 0.35, volume: 0.06, filterFreq: 5000, start: 0.05 });
        return;
      case 'fold':
        this.noise({ duration: 0.12, volume: 0.1, filterFreq: 900 });
        return;
      case 'timer':
        this.tone({ type: 'sine', freq: 880, duration: 0.09, volume: 0.1 });
        this.tone({ type: 'sine', freq: 880, duration: 0.09, volume: 0.08, start: 0.14 });
        return;
      case 'turn':
        // Softer and rounder than the timer, which still warns once the clock runs low.
        this.tone({ type: 'triangle', freq: 659.25, duration: 0.16, volume: 0.09 });
        this.tone({ type: 'triangle', freq: 880, duration: 0.24, volume: 0.09, start: 0.12 });
        return;
      case 'showdown':
        this.tone({ type: 'triangle', freq: 392, duration: 0.25, volume: 0.09 });
        this.tone({ type: 'triangle', freq: 523.25, duration: 0.3, volume: 0.09, start: 0.12 });
        return;
      case 'win': {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((f, i) => {
          this.tone({ type: 'triangle', freq: f, duration: 0.32, volume: 0.14, start: i * 0.11 });
          this.tone({ type: 'sine', freq: f * 2, duration: 0.22, volume: 0.05, start: i * 0.11 });
        });
        this.tone({ type: 'sine', freq: 1318.5, duration: 0.5, volume: 0.1, start: notes.length * 0.11 });
        return;
      }
      case 'select':
        this.tone({ type: 'triangle', freq: 660, endFreq: 880, duration: 0.06, volume: 0.07 });
        return;
      case 'correct':
        this.tone({ type: 'triangle', freq: 659.25, duration: 0.14, volume: 0.11 });
        this.tone({ type: 'triangle', freq: 987.77, duration: 0.22, volume: 0.11, start: 0.09 });
        return;
      case 'wrong':
        this.tone({ type: 'sawtooth', freq: 220, endFreq: 165, duration: 0.22, volume: 0.05 });
        return;
      case 'complete': {
        [523.25, 783.99, 1046.5].forEach((f, i) => this.tone({ type: 'triangle', freq: f, duration: 0.28, volume: 0.12, start: i * 0.1 }));
        return;
      }
    }
  }
}

/** A part of a sound: its source, and when it starts. */
interface Part {
  src: AudioScheduledSourceNode;
  t0: number;
}

/**
 * Fades a sound out within a few ms, without a click: its own fader falls to 0 from where it stands. Nothing is ever
 * scheduled on the fader, so no part's envelope has to be held or read mid-ramp. Without `cancelAndHoldAtTime` (as in
 * Firefox) holding meant reading `gain.value`, which can lag the audio thread enough to put a fading sound back at
 * full volume. Each part stops once faded; one not started yet stops before it starts, so it never sounds.
 */
function fade(ctx: AudioContext, bus: GainNode, parts: Part[]) {
  const t = ctx.currentTime;
  bus.gain.setTargetAtTime(0, t, 0.006);
  for (const p of parts) {
    try {
      p.src.stop(t < p.t0 ? t : t + 0.04);
    } catch {
      /* already over */
    }
  }
}

function clamp01(n: number) {
  return Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
}

export const sound = new SoundEngine();
