/**
 * The table's sounds as staging plans them (PlanSound), played through @jc/audio's table voices. What may sound only
 * once is remembered here per table and hand (a hand's start, its showdown, its pot paid out, its win), and so is each
 * batch of cues already heard: whichever plan, path or copy of a message gets there first plays it, never another.
 */
import { isTableLayer, sound } from '@jc/audio';
import type { PlanSound } from './staging';

const heard = new Set<string>();
/** Enough for the last few hands of every table this page has shown; the oldest go first. */
const LIMIT = 500;

/** True the first time `key` is asked about (and from then on false). */
export function firstTime(key: string): boolean {
  if (heard.has(key)) return false;
  heard.add(key);
  if (heard.size > LIMIT) heard.delete(heard.values().next().value!);
  return true;
}

/** For tests: forget everything heard. */
export function resetHeard() {
  heard.clear();
}

/** The scope a hand's sounds are remembered in: its table and the hand. */
export function sfxScope(tableId: string, handId: string | null | undefined): string {
  return `${tableId}:${handId ?? '-'}`;
}

/**
 * Plays (or, for `stop`, ends) `x` now, in `scope`; a `once` sound already heard there is skipped. A layer (the check's
 * knocks, chips landing) is the engine's own voice, under the table's recordings.
 */
export function playSound(x: PlanSound, scope: string): void {
  if (isTableLayer(x.id)) {
    sound.table.layer(x.id, x.scale ?? 1);
    return;
  }
  if (x.stop) {
    sound.table.stop(x.id, `${x.owner ?? x.id} complete`, x.owner);
    return;
  }
  if (x.once && !firstTime(`${scope}:${x.once}`)) {
    sound.table.log?.('skip', `${x.id} (already played)`);
    return;
  }
  sound.table.play(x.id, x.scale ?? 1, x.owner ? { owner: x.owner } : {});
}
