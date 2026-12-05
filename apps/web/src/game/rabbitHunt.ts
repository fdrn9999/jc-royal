/**
 * One rabbit hunt, from the press to what the player is shown (useTableSocket keeps it, the table draws it).
 *
 * It lives with the hand it was asked about and no longer. What it shows on that hand's board leaves by itself once it
 * has been seen (`huntSeen`), without waiting for the next deal; and nothing of it outlives that hand (`huntAt`), a move,
 * standing up or leaving (`huntWhere`), or the connection that carried it (useTableSocket). The room deals the next hand
 * on its own clock and never waits for it: an answer that comes after its hand has gone finds no hunt and is dropped.
 * Every step on the hand is said: asked and waiting, answered, failed on the way (asked again with one press), too late.
 */
import type { Card, ErrorCode } from '@jc/types';

/** `seen`: its result (or its "too late") was up its time and has gone; the hand's button does not come back. */
export type RabbitPhase = 'requesting' | 'success' | 'error' | 'expired' | 'seen';

export interface RabbitHunt {
  tableId: string;
  /** The seat I asked from (null: not known). */
  seat: number | null;
  handId: string;
  handNumber: number;
  /** The community cards that hand ended with. */
  board: readonly Card[];
  /** The request waiting for its answer (the last one sent). */
  reqId: string;
  phase: RabbitPhase;
  /** The cards that would have completed the board, once answered. */
  cards: readonly Card[] | null;
  /** When it came to this phase. */
  at: number;
}

/** No answer for this long is a failure the player can ask again after (the room keeps the answer longer than this). */
export const RABBIT_WAIT_MS = 8_000;
/** The rabbit cards turn one after another, this far apart (TableScene), each turn taking RABBIT_FLIP_MS (jc-flip-in). */
export const RABBIT_CARD_STEP_MS = 220;
export const RABBIT_FLIP_MS = 500;
/** Once the last of them has turned, the result stays this long to be read, then leaves the board by itself. */
export const RABBIT_READ_MS = 5_000;
/** A "too late" is said this long, then leaves by itself. */
export const RABBIT_EXPIRED_MS = 5_000;

/** How long `count` rabbit cards are on the board: turning one after another, then read. */
export function rabbitShowMs(count: number): number {
  return Math.max(0, count - 1) * RABBIT_CARD_STEP_MS + RABBIT_FLIP_MS + RABBIT_READ_MS;
}

export function startHunt(tableId: string, hand: { id: string; number: number; board: readonly Card[] }, reqId: string, now: number, seat: number | null = null): RabbitHunt {
  return { tableId, seat, handId: hand.id, handNumber: hand.number, board: [...hand.board], reqId, phase: 'requesting', cards: null, at: now };
}

/**
 * The room's answer. It is taken for the hand that was asked about only, while it is still wanted: a hand has one
 * rabbit hunt, so an answer that outlived its request (given up, then asked again) is as good as the one waited for.
 * Cards that do not complete that hand's board are not shown.
 */
export function answerHunt(h: RabbitHunt | null, m: { handId: string; cards: readonly Card[] }, now: number): RabbitHunt | null {
  if (!h || h.handId !== m.handId || (h.phase !== 'requesting' && h.phase !== 'error')) return h;
  const fits = m.cards.length > 0 && h.board.length + m.cards.length === 5 && new Set([...h.board, ...m.cards]).size === 5;
  return fits ? { ...h, phase: 'success', cards: [...m.cards], at: now } : { ...h, phase: 'error', at: now };
}

/** Refused: the hand's time is up or it was never mine to ask (`expired`, nothing to ask again), or it went wrong. */
export function refuseHunt(h: RabbitHunt | null, reqId: string, code: ErrorCode, now: number): RabbitHunt | null {
  if (!h || h.reqId !== reqId || h.phase !== 'requesting') return h;
  return { ...h, phase: code === 'conflict' || code === 'forbidden' ? 'expired' : 'error', at: now };
}

/** The request `reqId` got nowhere (not sent, no answer in time, the connection ended). */
export function failHunt(h: RabbitHunt | null, reqId: string, now: number): RabbitHunt | null {
  if (!h || h.reqId !== reqId || h.phase !== 'requesting') return h;
  return { ...h, phase: 'error', at: now };
}

/** Asked again after a failure, for the same hand, as a new request. */
export function retryHunt(h: RabbitHunt | null, reqId: string, now: number): RabbitHunt | null {
  if (!h || h.phase !== 'error') return h;
  return { ...h, reqId, phase: 'requesting', at: now };
}

/**
 * The table's button was pressed, with `hand` settled on it (null: none). It is about that hand and no other: a failed
 * hunt of it is asked again, one not asked yet is begun. Null: nothing to send (asked already, or no such hand).
 */
export function pressHunt(h: RabbitHunt | null, tableId: string, hand: { id: string; number: number; board: readonly Card[] } | null, reqId: string, now: number, seat: number | null = null): RabbitHunt | null {
  if (!hand) return null;
  if (h?.handId === hand.id) return h.phase === 'error' ? retryHunt(h, reqId, now) : null;
  return startHunt(tableId, hand, reqId, now, seat);
}

/** The request has waited too long for its answer. */
export function huntOverdue(h: RabbitHunt | null, now: number): boolean {
  return !!h && h.phase === 'requesting' && now - h.at >= RABBIT_WAIT_MS;
}

/**
 * The table shows hand `handId` now (null: none). A hunt of another hand ends with it, whatever it showed or was still
 * waiting for: the next deal starts from nothing.
 */
export function huntAt(h: RabbitHunt | null, handId: string | null): RabbitHunt | null {
  return h && h.handId === handId ? h : null;
}

/**
 * When what the hunt shows on its hand's table leaves by itself: its cards once turned and read, a "too late" once said.
 * Null: nothing to take away on a clock (asked and waiting, a failure the button asks again: those end with the hand).
 */
export function huntShownUntil(h: RabbitHunt | null): number | null {
  if (h?.phase === 'success') return h.at + rabbitShowMs(h.cards?.length ?? 0);
  if (h?.phase === 'expired') return h.at + RABBIT_EXPIRED_MS;
  return null;
}

/** Its time is up (huntShownUntil): it has been seen, and nothing of it is drawn any more. */
export function huntSeen(h: RabbitHunt | null, now: number): RabbitHunt | null {
  const until = huntShownUntil(h);
  return h && until !== null && now >= until ? { ...h, phase: 'seen', cards: null, at: now } : h;
}

/**
 * Where I am now (`seat` null: not seated). A hunt asked from another table or another seat ends at once, whatever it
 * showed: moving seats, standing up or leaving takes it away, as a new hand does (huntAt). Known seats only: a hunt
 * whose seat was not known is left to its hand.
 */
export function huntWhere(h: RabbitHunt | null, tableId: string, seat: number | null): RabbitHunt | null {
  if (!h) return h;
  if (h.tableId !== tableId) return null;
  return h.seat !== null && h.seat !== seat ? null : h;
}
