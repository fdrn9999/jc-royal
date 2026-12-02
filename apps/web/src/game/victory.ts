/**
 * How big a hand's win is, once for the hand: the sound (win or win_awesome), the banner, the confetti and the seat's
 * glow all read it from here, so they never disagree about one pot.
 */
import type { TableView } from '@jc/types';
import { wonFrom } from './won';

/** 'big': the chips paid out add up to BIG_POT_THRESHOLD_BB big blinds or more. */
export type VictoryTier = 'normal' | 'big';

/**
 * In big blinds, not chips: the tables play different blinds (and a tournament's grow with its levels). Buy-ins run
 * 10–200 BB (a member room's at most 200 BB, the sample tables' 20–200 BB), so 100 BB is a whole standard stack
 * changing hands at once; a tournament's pots are counted against the level being played.
 */
export const BIG_POT_THRESHOLD_BB = 100;

/** `total` won against the big blind; a big blind that is not a positive number gives 'normal'. */
export function victoryTier(total: number, bigBlind: number): VictoryTier {
  if (!Number.isFinite(total) || !Number.isFinite(bigBlind) || bigBlind <= 0) return 'normal';
  return total >= bigBlind * BIG_POT_THRESHOLD_BB ? 'big' : 'normal';
}

/** The big blind the hand is played at: a tournament table's current level, a cash table's own (NaN when unknown: no tier). */
export function bigBlindOf(v: TableView): number {
  return v.tournament?.bigBlind ?? (v.table as TableView['table'] | undefined)?.bigBlind ?? NaN;
}

/**
 * The chips a settled hand paid out: every pot (main and side) once, each winner's whole share, without the chips
 * nobody called (handed back, not won). 0 when the hand has no result.
 */
export function wonTotal(v: TableView): number {
  return wonFrom(v.hand?.result).reduce((a, w) => a + w.amount, 0);
}

/** The tier of `v`'s hand result (null: no hand, or not settled with someone paid). */
export function victoryOf(v: TableView): VictoryTier | null {
  if (v.hand?.stage !== 'settled') return null;
  const total = wonTotal(v);
  return total > 0 ? victoryTier(total, bigBlindOf(v)) : null;
}
