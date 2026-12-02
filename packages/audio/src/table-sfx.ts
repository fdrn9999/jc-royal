/**
 * The holdem table's recorded effects: one key per recording, played through the engine's own context and effects
 * fader (index.ts `sound.table`), apart from the engine's older `SoundId` voices and from the background music.
 *
 * - The recordings (sfx/table/*.mp3) are fetched once a table opens (`preload`) and decoded once audio is unlocked; a
 *   recording that is not decoded yet, or could not be fetched, is skipped (no synthesized stand-in) and, in
 *   development, said once.
 * - Every play is a new source on its own fader. `stop(key)` stops every voice of that key; muting stops them all, and
 *   nothing comes back when the sound comes back on.
 * - The mixer (mixer.ts) keeps a burst from piling into noise: at most MAX_VOICES at once, a few voices per key, the
 *   alert, the showdown and a win before anything else, and nothing waits for later.
 */
import { MAX_VOICES, Mixer, type MixPolicy } from './mixer';

export type TableSoundId =
  | 'action_fold'
  | 'action_check'
  | 'action_call'
  | 'action_bet'
  | 'action_raise'
  | 'action_allin'
  | 'game_start'
  | 'card_shuffle'
  | 'card_distribute'
  | 'switch'
  | 'chip'
  | 'chip_allin'
  | 'chip_drop'
  | 'showdown'
  | 'win'
  | 'win_awesome'
  | 'ticker'
  | 'alert';

export interface TableSample {
  /** The recording's file name (sfx/table/). */
  file: string;
  /** Where the page fetches it (Vite puts each one in the build, hashed). */
  url: string;
  /** This recording's own level, times the effects volume and the caller's scale. */
  gain: number;
  /** The shortest time (ms) between two plays. */
  gap: number;
  /** How many may sound together. */
  voices: number;
  /** 0: background (cards, chips), dropped first; 1: what a player did, the clock; 2: the alert, the showdown, a win. */
  rank: 0 | 1 | 2;
}

/**
 * Every key's recording, in one place. Each URL is written out whole, so the bundler finds and ships every file (and
 * only these: the other recordings in the download set are not part of the table's sounds). `win_awesome` is
 * `effect_win_awsome.mp3`, as the file is named.
 */
export const TABLE_SFX: Readonly<Record<TableSoundId, TableSample>> = {
  action_fold: { file: 'action_fold.mp3', url: new URL('./sfx/table/action_fold.mp3', import.meta.url).href, gain: 1, gap: 80, voices: 2, rank: 1 },
  action_check: { file: 'action_check.mp3', url: new URL('./sfx/table/action_check.mp3', import.meta.url).href, gain: 1, gap: 80, voices: 2, rank: 1 },
  action_call: { file: 'action_call.mp3', url: new URL('./sfx/table/action_call.mp3', import.meta.url).href, gain: 1, gap: 80, voices: 2, rank: 1 },
  action_bet: { file: 'action_bet.mp3', url: new URL('./sfx/table/action_bet.mp3', import.meta.url).href, gain: 1, gap: 120, voices: 2, rank: 1 },
  action_raise: { file: 'action_raise.mp3', url: new URL('./sfx/table/action_raise.mp3', import.meta.url).href, gain: 1, gap: 120, voices: 2, rank: 1 },
  action_allin: { file: 'action_allin.mp3', url: new URL('./sfx/table/action_allin.mp3', import.meta.url).href, gain: 1, gap: 300, voices: 2, rank: 1 },
  game_start: { file: 'effect_game_start.mp3', url: new URL('./sfx/table/effect_game_start.mp3', import.meta.url).href, gain: 1, gap: 1000, voices: 1, rank: 1 },
  card_shuffle: { file: 'effect_card_shuffle.mp3', url: new URL('./sfx/table/effect_card_shuffle.mp3', import.meta.url).href, gain: 1, gap: 500, voices: 1, rank: 0 },
  card_distribute: { file: 'effect_card_distribute.mp3', url: new URL('./sfx/table/effect_card_distribute.mp3', import.meta.url).href, gain: 1, gap: 45, voices: 3, rank: 0 },
  switch: { file: 'effect_switch.mp3', url: new URL('./sfx/table/effect_switch.mp3', import.meta.url).href, gain: 1, gap: 80, voices: 2, rank: 0 },
  chip: { file: 'effect_chip.mp3', url: new URL('./sfx/table/effect_chip.mp3', import.meta.url).href, gain: 1, gap: 50, voices: 3, rank: 0 },
  chip_allin: { file: 'effect_chip_allin.mp3', url: new URL('./sfx/table/effect_chip_allin.mp3', import.meta.url).href, gain: 1, gap: 300, voices: 2, rank: 1 },
  chip_drop: { file: 'effect_chip_drop.mp3', url: new URL('./sfx/table/effect_chip_drop.mp3', import.meta.url).href, gain: 1, gap: 300, voices: 2, rank: 0 },
  showdown: { file: 'effect_showdown.mp3', url: new URL('./sfx/table/effect_showdown.mp3', import.meta.url).href, gain: 1, gap: 400, voices: 1, rank: 2 },
  win: { file: 'effect_win.mp3', url: new URL('./sfx/table/effect_win.mp3', import.meta.url).href, gain: 1, gap: 500, voices: 1, rank: 2 },
  win_awesome: { file: 'effect_win_awsome.mp3', url: new URL('./sfx/table/effect_win_awsome.mp3', import.meta.url).href, gain: 1, gap: 500, voices: 1, rank: 2 },
  ticker: { file: 'effect_ticker.mp3', url: new URL('./sfx/table/effect_ticker.mp3', import.meta.url).href, gain: 1, gap: 150, voices: 1, rank: 1 },
  alert: { file: 'effect_alert.mp3', url: new URL('./sfx/table/effect_alert.mp3', import.meta.url).href, gain: 1, gap: 1000, voices: 1, rank: 2 },
};

export const TABLE_SOUND_IDS = Object.keys(TABLE_SFX) as TableSoundId[];

/** How long a recording counts as playing before it is decoded (ms): only for the mixer's count. */
const UNKNOWN_MS = 800;

export const TABLE_POLICY: MixPolicy<TableSoundId> = {
  gap: Object.fromEntries(TABLE_SOUND_IDS.map((k) => [k, TABLE_SFX[k].gap])) as Record<TableSoundId, number>,
  length: Object.fromEntries(TABLE_SOUND_IDS.map((k) => [k, UNKNOWN_MS])) as Record<TableSoundId, number>,
  rank: (id) => TABLE_SFX[id].rank,
  voices: Object.fromEntries(TABLE_SOUND_IDS.map((k) => [k, TABLE_SFX[k].voices])) as Record<TableSoundId, number>,
};

export { MAX_VOICES };

function clamp01(n: number) {
  return Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
}

/** One voice's level before the master fader: effects × scale × the recording's own level, never above 1. */
export function tableVoiceGain(effects: number, scale: number, sampleGain = 1): number {
  return clamp01(clamp01(effects) * (Number.isFinite(scale) ? Math.max(0, scale) : 0) * (Number.isFinite(sampleGain) ? Math.max(0, sampleGain) : 0));
}

/** What a voice sounds at: nothing while muted, else the master volume times its level. */
export function tableOutputGain(s: { master: number; effects: number; muted: boolean }, scale: number, sampleGain = 1): number {
  return s.muted ? 0 : clamp01(s.master) * tableVoiceGain(s.effects, scale, sampleGain);
}

/** Where the table's sounds go: the engine's running context and its effects fader, or null (locked, suspended). */
export interface TableHost {
  output(): { ctx: AudioContext; into: GainNode } | null;
  settings(): { master: number; effects: number; muted: boolean };
  /**
   * The unlocked context even while muted or suspended, to decode into (a table opened muted has its recordings ready
   * once the sound is back). Without it, decoding waits for `output`.
   */
  context?(): AudioContext | null;
}

export interface TablePlay {
  /** Where in the recording to start (s). */
  offset?: number;
  /** How much of it to play (s); the rest is never played. */
  duration?: number;
  /** Whose voice this is (the runout's ticker, the turn clock's), so one owner stops only its own. */
  owner?: string;
}

export type SfxLog = (kind: 'play' | 'stop' | 'skip' | 'warn', msg: string) => void;

const DEV = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } }).env;
/** Development only, never in a test run: what plays, stops or is skipped, and why. */
const devLog: SfxLog | null =
  DEV?.DEV && DEV.MODE !== 'test'
    ? (kind, msg) => {
        // eslint-disable-next-line no-console -- development only
        (kind === 'warn' ? console.warn : console.debug)(`[SFX] ${kind} ${msg}`);
      }
    : null;

interface Live {
  id: TableSoundId;
  owner: string | undefined;
  ctx: AudioContext;
  src: AudioBufferSourceNode;
  gain: GainNode;
  /** Its scale and its recording's own level, to set its fader again when the effects volume moves. */
  scale: number;
  sampleGain: number;
  stop: () => void;
}

/** A voice's own fader: its level over the effects fader's (which applies the effects volume itself). */
function voiceFader(effects: number, scale: number, sampleGain: number) {
  return effects > 0 ? tableVoiceGain(effects, scale, sampleGain) / clamp01(effects) : 0;
}

export class TableSfx {
  private files = new Map<TableSoundId, Promise<ArrayBuffer | null>>();
  private buffers = new Map<TableSoundId, AudioBuffer>();
  private decoded: AudioContext | null = null;
  /** Keys whose recording could not be fetched or decoded: said once. */
  private missing = new Set<TableSoundId>();
  private mixer = new Mixer<TableSoundId>(TABLE_POLICY);
  private live = new Set<Live>();
  /** What the engine says in development; a test may listen. */
  log: SfxLog | null = devLog;

  constructor(
    private readonly host: TableHost,
    private readonly samples: Readonly<Record<TableSoundId, TableSample>> = TABLE_SFX,
  ) {}

  /** Starts fetching the table's recordings (no context needed); decodes them at once if audio is already unlocked. */
  preload() {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    if (!this.files.size) {
      for (const id of TABLE_SOUND_IDS) {
        const s = this.samples[id];
        this.files.set(
          id,
          fetch(s.url)
            .then((r) => (r.ok ? r.arrayBuffer() : null))
            .catch(() => null),
        );
      }
    }
    const ctx = this.host.context?.() ?? this.host.output()?.ctx;
    if (ctx) this.decode(ctx);
  }

  /** Decodes what was fetched, once per context (the engine calls it once audio is unlocked). */
  decode(ctx: AudioContext) {
    if (this.decoded === ctx || !this.files.size) return;
    this.decoded = ctx;
    for (const [id, file] of this.files) {
      void file
        .then((buf) => (buf ? ctx.decodeAudioData(buf) : null))
        .then(
          (b) => {
            if (b) this.buffers.set(id, b);
            else this.warn(id, 'not found');
          },
          () => this.warn(id, 'could not be decoded'),
        );
    }
  }

  /** Whether `id`'s recording is ready to play. */
  ready(id: TableSoundId): boolean {
    return this.buffers.has(id);
  }

  /**
   * Plays `id` now at `scale` times its level (or not at all: muted, the effects at 0, audio locked, a hidden tab, the
   * recording not ready, or the mixer full). Whether it plays.
   */
  play(id: TableSoundId, scale = 1, opts: TablePlay = {}): boolean {
    const sample = this.samples[id];
    if (!sample) return false;
    if (typeof document !== 'undefined' && document.hidden) return this.skip(id, 'hidden');
    const s = this.host.settings();
    if (s.muted) return this.skip(id, 'muted');
    const level = tableVoiceGain(s.effects, scale, sample.gain);
    if (level <= 0) return this.skip(id, 'silent');
    const out = this.host.output();
    if (!out) return this.skip(id, 'locked');
    const buffer = this.buffers.get(id);
    if (!buffer) return this.skip(id, this.missing.has(id) ? 'missing' : 'not ready');
    const { ctx, into } = out;
    const offset = Math.max(0, Math.min(opts.offset ?? 0, buffer.duration));
    const length = Math.max(0, Math.min(opts.duration ?? buffer.duration - offset, buffer.duration - offset));
    let voice: Live | null = null;
    const stop = () => voice && this.end(voice, ctx);
    if (!this.mixer.admit(id, performance.now(), length * 1000, stop)) return this.skip(id, 'mixer');
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    // The effects fader already applies the effects volume (and the master fader the master and mute): this voice's
    // fader adds only the rest, so effects × scale × level is never applied twice and never above 1.
    gain.gain.value = voiceFader(s.effects, scale, sample.gain);
    src.connect(gain);
    gain.connect(into);
    voice = { id, owner: opts.owner, ctx, src, gain, scale, sampleGain: sample.gain, stop };
    const v = voice;
    this.live.add(v);
    src.onended = () => this.forget(v);
    if (opts.duration !== undefined) src.start(0, offset, length);
    else src.start(0, offset);
    this.log?.('play', `${id} ×${Math.round(scale * 100) / 100}${opts.owner ? ` (${opts.owner})` : ''}`);
    return true;
  }

  /** Stops every voice of `id` (only `owner`'s, given one). */
  stop(id: TableSoundId, reason = 'stop', owner?: string) {
    let n = 0;
    for (const v of [...this.live]) {
      if (v.id !== id || (owner !== undefined && v.owner !== owner)) continue;
      v.stop();
      n++;
    }
    if (n) this.log?.('stop', `${id} ×${n} (${reason})`);
  }

  /** Stops every table voice (mute, leaving the table). */
  stopAll(reason = 'stop') {
    const n = this.live.size;
    for (const v of [...this.live]) v.stop();
    if (n) this.log?.('stop', `all ×${n} (${reason})`);
  }

  /**
   * Sets every playing voice's fader for the effects volume now (the engine calls it when the settings change): a voice
   * louder than its recording (scale over 1) stays at most 1 in all once the effects volume is raised under it, and
   * comes back to its own level once it is lowered. The same 10 ms glide as the effects fader, so the two never add up
   * to more than 1 on the way.
   */
  retune() {
    const s = this.host.settings();
    for (const v of this.live) {
      try {
        v.gain.gain.setTargetAtTime(voiceFader(s.effects, v.scale, v.sampleGain), v.ctx.currentTime, 0.01);
      } catch {
        /* over */
      }
    }
  }

  /** Voices playing now. */
  playing(id?: TableSoundId): number {
    let n = 0;
    for (const v of this.live) if (!id || v.id === id) n++;
    return n;
  }

  /** Fades a voice out within a few ms, without a click, and lets it go. */
  private end(v: Live, ctx: AudioContext) {
    if (!this.live.has(v)) return;
    const t = ctx.currentTime;
    try {
      v.gain.gain.setTargetAtTime(0, t, 0.006);
      v.src.stop(t + 0.04);
    } catch {
      /* already over */
    }
    this.mixer.release(v.stop);
    this.forget(v);
  }

  private forget(v: Live) {
    if (!this.live.delete(v)) return;
    v.src.onended = null;
    // Disconnected once over (it can still ring for the fade's 40 ms: the source stops itself, then nothing holds it).
    setTimeout(() => {
      try {
        v.src.disconnect();
        v.gain.disconnect();
      } catch {
        /* gone */
      }
    }, 60);
  }

  private skip(id: TableSoundId, why: string): false {
    this.log?.('skip', `${id} (${why})`);
    return false;
  }

  private warn(id: TableSoundId, why: string) {
    if (this.missing.has(id)) return;
    this.missing.add(id);
    this.log?.('warn', `${this.samples[id].file} ${why}: ${id} stays silent`);
  }
}
