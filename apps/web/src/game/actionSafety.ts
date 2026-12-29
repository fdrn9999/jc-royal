/**
 * Decisions behind the action bar, kept free of React and the DOM so they can be unit tested: which key presses
 * count as table shortcuts, which actions need a second press, and what a raise panel commit may send.
 */
import type { ActionType, LegalOption } from '@jc/types';

export type ArmKey = 'fold' | 'call' | 'allin' | 'commit';
export type Shortcut = 'fold' | 'checkCall' | 'raisePanel' | 'closePanel';

/**
 * A first press on a risky action. It confirms only the same action at the same amount, from `from` (a double click or a
 * bounced tap is one press, not a yes) and before `until`.
 */
export interface Armed {
  key: ArmKey;
  sig: string;
  from: number;
  until: number;
}

/** Shortcuts never fire from these: typing, choosing, a dialog, or anything marked (the table chat). */
const NO_SHORTCUTS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [data-no-shortcuts]';
/** The raise panel: Escape closes it from its own amount field too. */
const RAISE_PANEL = '[data-raise-panel]';
/** Physical keys, for keyboards whose layout or IME mode (Korean 한글) does not give Latin letters. */
const BY_CODE: Record<string, string> = { KeyF: 'f', KeyC: 'c', KeyR: 'r' };

export interface KeyLike {
  key: string;
  code?: string;
  repeat: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  target: unknown;
}

/**
 * The shortcut a key press asks for, or null when it is held down, modified, typed into a field, or a modal is open.
 * Escape closes the raise panel (sending nothing), also from the panel's amount field but from no other field.
 */
export function shortcutFor(e: KeyLike, modalOpen: boolean): Shortcut | null {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || modalOpen) return null;
  const el = e.target as { closest?: (selector: string) => unknown } | null;
  const inside = (sel: string) => typeof el?.closest === 'function' && !!el.closest(sel);
  if (e.key === 'Escape') return !inside(NO_SHORTCUTS) || inside(RAISE_PANEL) ? 'closePanel' : null;
  if (inside(NO_SHORTCUTS)) return null;
  const k = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : BY_CODE[e.code ?? ''];
  return k === 'f' ? 'fold' : k === 'c' ? 'checkCall' : k === 'r' ? 'raisePanel' : null;
}

/**
 * Risky actions need a second press when confirmation is on: folding while a check is free, and putting half the
 * stack or more in with a call, an all-in, or a bet or raise. `myStack` is the chips behind, `streetBet` what is
 * already in front of the player this street.
 */
export function isRisky(key: ArmKey, legal: LegalOption[], myStack: number, streetBet = 0, commitTo = 0): boolean {
  const call = legal.find((o) => o.type === 'call');
  switch (key) {
    case 'fold':
      return legal.some((o) => o.type === 'check');
    case 'call':
      return !!call && call.amount * 2 >= myStack;
    case 'allin':
      return true;
    case 'commit':
      return (commitTo - streetBet) * 2 >= myStack;
  }
}

/**
 * The total on the street of a bet or raise by `share` of the pot as it is once the player has called. What calling
 * costs is the server's word (`legal`): the bets on the table do not tell it where a big blind was posted all in for less.
 */
export function potRaise(legal: LegalOption[], streetBet: number, potTotal: number, share: number): number {
  const call = legal.find((o) => o.type === 'call')?.amount ?? 0;
  return streetBet + call + (potTotal + call) * share;
}

/** What a press confirms: the same action at the same amount in the same betting turn. */
export function armSig(seq: number | undefined, amount: number | undefined) {
  return `${seq ?? '-'}:${amount ?? ''}`;
}

export type TapDecision = 'ignore' | 'arm' | 'run';

/** Whether a press runs the action, arms it for a second press, or is ignored (in flight, too soon after the bar appeared, or too soon after the press it would confirm). */
export function decideTap(p: { key: ArmKey; sig: string; risky: boolean; confirmRisky: boolean; armed: Armed | null; busy: boolean; now: number; readyAt: number }): TapDecision {
  if (p.busy || p.now < p.readyAt) return 'ignore';
  if (!p.risky || !p.confirmRisky) return 'run';
  const armed = p.armed?.key === p.key && p.armed.sig === p.sig && p.now < p.armed.until ? p.armed : null;
  if (!armed) return 'arm';
  return p.now < armed.from ? 'ignore' : 'run';
}

/**
 * The raise slider counts big blinds above the least amount, its last step the most: an arrow key or a screen reader's
 * step moves one of them. Counting chips, a key's one chip was rounded back to the big blind it came from. A range within
 * one big blind goes in halves: an amount between its ends needs a place between them, or the slider cannot leave it.
 */
interface SizeRange {
  min: number;
  max: number;
}
const stepSize = ({ min, max }: SizeRange, bb: number): number => (max - min > bb ? bb : Math.max(1, Math.floor((max - min) / 2)));
export function sizeSteps(range: SizeRange, bb: number): number {
  return Math.ceil((range.max - range.min) / stepSize(range, bb));
}
/** The amount at step `i`. */
export function sizeAt(range: SizeRange, bb: number, i: number): number {
  return i >= sizeSteps(range, bb) ? range.max : range.min + i * stepSize(range, bb);
}
/** The step nearest to `amount`: an end only for the end itself, so that an amount typed beside one can still step to it. */
export function stepOf(range: SizeRange, bb: number, amount: number): number {
  if (amount <= range.min) return 0;
  const last = sizeSteps(range, bb);
  return amount >= range.max ? last : Math.min(last - 1, Math.max(1, Math.round((amount - range.min) / stepSize(range, bb))));
}

/** What the raise panel sends for `to`, or null when the server would refuse it (outside its window, not a whole chip count). */
export function commitAction(legal: LegalOption[], to: number): { type: Extract<ActionType, 'bet' | 'raise' | 'allin'>; amount: number } | null {
  const window_ = legal.find((o): o is Extract<LegalOption, { type: 'bet' | 'raise' }> => o.type === 'bet' || o.type === 'raise');
  if (!window_ || !Number.isSafeInteger(to) || to < window_.min || to > window_.max) return null;
  const allin = legal.find((o) => o.type === 'allin');
  return { type: allin && allin.amount === to ? 'allin' : window_.type, amount: to };
}
