/**
 * The no-limit betting rules written out on their own, from the public actions alone, to check the options the engine
 * offers against: what it costs to call, whether the player may raise, and the smallest raise.
 */
import type { LegalOption } from '@jc/types';
import type { HandEngine } from '../src';

export interface Expected {
  toCall: number;
  /** The stack covers the call. */
  covers: boolean;
  /** The player's total on the street when all in. */
  allIn: number;
  bet: number;
  /** Raising is open to them (they have chips to raise with, somebody has chips to answer with, and the betting is open to them). */
  mayRaise: boolean;
  /** The smallest full raise (or bet), as a street total. */
  minTo: number;
}

/** What the rules say of the player to act. `seats` are the stacks at the start of the hand. */
export function expectedFor(h: HandEngine, actor: number, seats: { seatIndex: number; stack: number }[], bb: number): Expected {
  const stack = new Map(seats.map((s) => [s.seatIndex, s.stack]));
  const folded = new Set<number>();
  let put = new Map<number, number>();
  let acted = new Map<number, number>();
  let stage = 'preflop';
  let bet = 0;
  let full = bb;
  for (const a of h.publicActions()) {
    if (a.stage !== stage) {
      stage = a.stage;
      put = new Map();
      acted = new Map();
      bet = 0;
      full = bb;
    }
    const total = (put.get(a.seatIndex) ?? 0) + a.amount;
    put.set(a.seatIndex, total);
    stack.set(a.seatIndex, stack.get(a.seatIndex)! - a.amount);
    if (a.type === 'post-sb' || a.type === 'post-bb') {
      // The big blind is the bet to match, whatever of it was posted.
      bet = bb;
      continue;
    }
    if (a.type.endsWith('fold')) folded.add(a.seatIndex);
    if (total > bet) {
      full = Math.max(full, total - bet);
      bet = total;
    }
    acted.set(a.seatIndex, bet);
  }
  if (h.stage !== stage) {
    put = new Map();
    acted = new Map();
    bet = 0;
    full = bb;
  }
  const mine = put.get(actor) ?? 0;
  const left = stack.get(actor)!;
  // Against players all in, only what they put in can be won.
  const others = seats.filter((s) => s.seatIndex !== actor && !folded.has(s.seatIndex));
  const answered = others.some((s) => stack.get(s.seatIndex)! > 0);
  if (!answered) bet = Math.max(...put.values(), 0);
  const toCall = Math.max(0, bet - mine);
  const last = acted.get(actor);
  return {
    toCall,
    covers: left >= toCall,
    allIn: mine + left,
    bet,
    mayRaise: answered && mine + left > bet && (last === undefined || bet - last >= full),
    minTo: bet + full,
  };
}

/** The engine's options in the oracle's terms; null when they agree, what differs otherwise. */
export function disagreement(legal: readonly LegalOption[], e: Expected): string | null {
  const find = (t: string) => legal.find((o) => o.type === t) as { type: string; amount?: number; min?: number; max?: number } | undefined;
  const bad = (what: string) => `${what}: ${JSON.stringify({ legal, expected: e })}`;
  if (!find('fold')) return bad('no fold');
  if (!!find('check') !== (e.toCall === 0)) return bad('check');
  const call = find('call');
  if (e.toCall === 0 ? call : e.covers ? call?.amount !== e.toCall : call) return bad('call');
  const win = find('raise') ?? find('bet');
  if (win && win.type !== (e.bet > 0 ? 'raise' : 'bet')) return bad('bet or raise');
  if (e.mayRaise) {
    const full = e.allIn >= e.minTo;
    if (full && (win?.min !== e.minTo || win.max !== e.allIn)) return bad('raise window');
    if (!full && win && (win.min !== e.allIn || win.max !== e.allIn)) return bad('raise below the minimum');
    if (find('allin')?.amount !== e.allIn) return bad('all-in');
  } else {
    if (win) return bad('raise while closed');
    // All in is then only a call with everything.
    const allin = find('allin');
    if (allin && allin.amount! > e.bet) return bad('all-in raise while closed');
    if (!e.covers && allin?.amount !== e.allIn) return bad('all-in call');
  }
  return null;
}
