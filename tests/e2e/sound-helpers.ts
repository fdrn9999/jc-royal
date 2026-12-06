import type { Page } from '@playwright/test';

/** A sound the page started on its AudioContext: which one, when (the context's clock, s), and if it was cut short. */
export interface Heard {
  id: string;
  at: number;
  cut?: number;
}

/**
 * Logs every table sound the page starts (window.__heard), by name, at the Web Audio level: a recording by the file its
 * buffer was decoded from (`action_check`, `chip_allin`…), the check's knock on the felt (`knock`: the engine's noise
 * burst through its 600 Hz band-pass, packages/audio index.ts `check`) by its filter, the engine's chips landing
 * (chip.mp3) as `legacy_chip`. A source stopped before its end
 * is marked `cut`. This is what starts playing: whether a person hears it is not something a test can tell.
 */
export function hearSounds() {
  type Tagged = { __file?: string };
  type Node = AudioNode & { __to?: AudioNode };
  const w = window as unknown as { __heard: { id: string; at: number; cut?: number }[] };
  w.__heard = [];
  const files = new WeakMap<ArrayBuffer, string>();
  const read = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = async function (this: Response) {
    const b = await read.call(this);
    const m = /\/([^/?#]+?)(?:-[A-Za-z0-9_-]{8})?\.mp3(?:[?#].*)?$/.exec(this.url);
    // sfx/table's recordings by their TableSfx id (effect_chip.mp3 is `chip`, effect_win_awsome.mp3 `win_awesome`); the
    // engine's own (sfx/*.mp3) as `legacy_…`: its chip.mp3 is the chips-landing layer, `legacy_chip`.
    if (m) files.set(b, m[1]!.startsWith('effect_') ? m[1]!.slice(7).replace('awsome', 'awesome') : m[1]!.startsWith('action_') ? m[1]! : `legacy_${m[1]}`);
    return b;
  };
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (this: BaseAudioContext, b: ArrayBuffer, ...rest: unknown[]) {
    const file = files.get(b);
    const p = (decode as (...a: unknown[]) => Promise<AudioBuffer>).call(this, b, ...rest);
    return file ? p.then((buf) => ((buf as AudioBuffer & Tagged).__file = file, buf)) : p;
  } as typeof decode;
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (this: Node, d: AudioNode | AudioParam, ...rest: unknown[]) {
    if (d instanceof AudioNode) this.__to = d;
    return (connect as (...a: unknown[]) => AudioNode).call(this, d, ...rest);
  } as typeof connect;
  const ids = new WeakMap<AudioBufferSourceNode, { id: string; at: number; end: number; i: number }>();
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode & Node, when?: number, offset?: number, duration?: number) {
    const to = this.__to;
    const file = (this.buffer as (AudioBuffer & Tagged) | null)?.__file;
    const id = file ?? (to instanceof BiquadFilterNode && to.type === 'bandpass' && to.frequency.value === 600 ? 'knock' : null);
    if (id) {
      const at = when && when > this.context.currentTime ? when : this.context.currentTime;
      const length = duration ?? (this.buffer?.duration ?? 0) - (offset ?? 0);
      ids.set(this, { id, at, end: at + length, i: w.__heard.length });
      w.__heard.push({ id, at });
    }
    return start.call(this, when, offset, duration);
  };
  const stop = AudioScheduledSourceNode.prototype.stop;
  AudioScheduledSourceNode.prototype.stop = function (this: AudioScheduledSourceNode, when?: number) {
    const s = this instanceof AudioBufferSourceNode ? ids.get(this) : undefined;
    const t = when && when > this.context.currentTime ? when : this.context.currentTime;
    // (The knock's burst is given its own stop at its end: only a stop before the end is a cut.)
    if (s && t < s.end - 0.02) w.__heard[s.i]!.cut = t;
    return stop.call(this, when);
  };
}

export const heard = (p: Page) => p.evaluate(() => (window as unknown as { __heard: Heard[] }).__heard);

export interface Cue {
  seat: number;
  type: string;
  amount: number;
  hand: string;
}

/**
 * The action cues the page is sent to play (the table's own record of what was done), as the page takes them: a state
 * of a version already shown carries cues already played, and is not played again (useTableSocket).
 */
export function recordCues(page: Page) {
  const r = { cues: [] as Cue[], mySeat: null as number | null, stage: null as string | null, hand: null as string | null, settled: [] as string[] };
  page.on('websocket', (ws) => {
    if (!/\/ws\/tables\//.test(ws.url())) return;
    let version = -1;
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      let m: { t: string; cues?: { kind: string; seatIndex?: number; type?: string; amount?: number }[]; state?: { version: number; you: { seatIndex: number | null }; hand: { id: string; stage: string } | null } };
      try {
        m = JSON.parse(payload);
      } catch {
        return;
      }
      if (m.t !== 'state' || !m.state) return;
      r.mySeat = m.state.you.seatIndex;
      r.stage = m.state.hand?.stage ?? null;
      r.hand = m.state.hand?.id ?? null;
      if (r.stage === 'settled' && r.hand && !r.settled.includes(r.hand)) r.settled.push(r.hand);
      const fresh = m.state.version > version;
      version = Math.max(version, m.state.version);
      if (!fresh) return;
      for (const c of m.cues ?? []) if (c.kind === 'action') r.cues.push({ seat: c.seatIndex!, type: c.type!, amount: c.amount ?? 0, hand: r.hand ?? '' });
    });
  });
  return r;
}

/** How many of each. */
export const tally = (xs: string[]) => xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});
