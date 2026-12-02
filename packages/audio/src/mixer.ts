/**
 * Which sounds get to play: the table can send a burst (a deal to nine seats, a split pot, an all-in runout) that would
 * only pile into noise. The rules, all on the time of the request:
 *
 * - The same sound again sooner than its gap is the same sound, louder: it is played once.
 * - A sound may hold only so many voices of its own (`voices`, a policy's choice): one more stops its oldest.
 * - Never more than MAX_VOICES at once. When all are taken, a background sound (cards and chips) is dropped; a sound
 *   that tells what happened (an action, the timer, a win, an Academy answer) always plays, in the place of the one
 *   playing nearest its end (a background one first, then the least important), which is stopped. A sound never
 *   takes the place of one that matters more than it does.
 *
 * Nothing waits for later: a sound is played now or not at all, so nothing piles up to burst out afterwards.
 */
import type { SoundId } from './index';

/** Background: the table moving. Dropped first when too much plays at once. */
export const AMBIENT: ReadonlySet<SoundId> = new Set<SoundId>(['deal', 'flip', 'chip', 'select']);

/** The shortest time (ms) between two plays of one sound. */
export const GAP_MS: Record<SoundId, number> = {
  deal: 45,
  flip: 45,
  chip: 50,
  select: 40,
  check: 80,
  call: 80,
  fold: 80,
  raise: 120,
  allin: 300,
  timer: 400,
  turn: 1000,
  showdown: 400,
  win: 500,
  correct: 150,
  wrong: 150,
  complete: 400,
};

/** About how long each synthesized voice sounds (ms). */
export const LENGTH_MS: Record<SoundId, number> = {
  deal: 120,
  flip: 100,
  chip: 110,
  select: 70,
  check: 160,
  call: 170,
  fold: 130,
  raise: 220,
  allin: 450,
  timer: 240,
  turn: 380,
  showdown: 420,
  win: 950,
  correct: 320,
  wrong: 230,
  complete: 500,
};

export const MAX_VOICES = 6;

/**
 * What a mixer knows of its sounds. `rank`: how much a sound matters (0: background, dropped when everything is taken;
 * more: takes the place of a sound that matters as much or less). `voices`: how many of one sound may sound together
 * (none given: as many as there is room for).
 */
export interface MixPolicy<K extends string> {
  gap: Readonly<Record<K, number>>;
  length: Readonly<Record<K, number>>;
  rank: (id: K) => number;
  voices?: Readonly<Partial<Record<K, number>>>;
}

/** The engine's own sounds (index.ts `SoundId`): background ones at 0, the rest at 1. */
const SOUND_POLICY: MixPolicy<SoundId> = { gap: GAP_MS, length: LENGTH_MS, rank: (id) => (AMBIENT.has(id) ? 0 : 1) };

interface Voice<K> {
  id: K;
  start: number;
  end: number;
  stop?: () => void;
}

export class Mixer<K extends string = SoundId> {
  private last = new Map<K, number>();
  private playing: Voice<K>[] = [];

  constructor(private readonly policy: MixPolicy<K> = SOUND_POLICY as unknown as MixPolicy<K>) {}

  /**
   * Whether `id` plays at `now` (ms); if it does, it counts as playing for `length` ms (a recording's own length), and
   * `stop` silences it should a sound that tells the hand need its place.
   */
  admit(id: K, now: number, length = this.policy.length[id], stop?: () => void): boolean {
    const prev = this.last.get(id);
    if (prev !== undefined && now - prev >= 0 && now - prev < this.policy.gap[id]) return false;
    this.playing = this.playing.filter((v) => v.end > now);
    const own = this.policy.voices?.[id];
    if (own !== undefined) {
      const mine = this.playing.filter((v) => v.id === id);
      // Its own oldest voices make room for it: the newest is the one that says what just happened.
      for (const v of mine.slice(0, Math.max(0, mine.length - own + 1))) this.out(v);
    }
    if (this.playing.length >= MAX_VOICES) {
      const rank = this.policy.rank(id);
      if (rank <= 0) return false;
      const low = Math.min(...this.playing.map((v) => this.policy.rank(v.id)));
      if (low > rank) return false;
      const out = this.playing.filter((v) => this.policy.rank(v.id) === low).reduce((a, v) => (v.end < a.end ? v : a));
      this.out(out);
    }
    this.last.set(id, now);
    this.playing.push({ id, start: now, end: now + length, stop });
    return true;
  }

  /** A sound stopped by its owner (its `stop`): its place is free again. */
  release(stop: () => void) {
    this.playing = this.playing.filter((v) => v.stop !== stop);
  }

  /** Playing now. */
  voices(now: number): number {
    return this.playing.filter((v) => v.end > now).length;
  }

  private out(v: Voice<K>) {
    this.playing = this.playing.filter((x) => x !== v);
    v.stop?.();
  }
}
