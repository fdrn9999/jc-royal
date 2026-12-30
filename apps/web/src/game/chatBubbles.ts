/**
 * Table chat as speech bubbles by the sender's seat. Made from the chat lines the room already sends (no message of its
 * own): a live line shows for CHAT_BUBBLE_MS by the seat of the player who wrote it, one bubble per player (a new line
 * takes the old one's place). The chat panel keeps the full text; a bubble is only ever drawn as plain text, clamped.
 * Pure: the socket hook keeps the timers.
 */
import type { ChatMessage } from '@jc/types';

/** How long a bubble stays by a seat. */
export const CHAT_BUBBLE_MS = 4_000;
/** The most of a line a bubble holds (it clamps to two lines on screen; the rest reads in the chat panel). */
export const CHAT_BUBBLE_CHARS = 80;

export interface ChatBubble {
  /** The chat line's id. */
  id: string;
  userId: string;
  text: string;
}

/** A line as its bubble: one line of text, cut with an ellipsis. */
export function bubbleText(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(one);
  return chars.length > CHAT_BUBBLE_CHARS ? `${chars.slice(0, CHAT_BUBBLE_CHARS - 1).join('')}…` : one;
}

/**
 * The bubbles with a new line's: the sender's earlier bubble gives way. `seen`: ids already shown (a line delivered
 * twice shows once). Returns the same list when nothing is to show.
 */
export function addBubble(q: ChatBubble[], m: Pick<ChatMessage, 'id' | 'userId' | 'text'>, seen: ReadonlySet<string>): ChatBubble[] {
  const text = bubbleText(m.text);
  if (!text || seen.has(m.id) || q.some((x) => x.id === m.id)) return q;
  return [...q.filter((x) => x.userId !== m.userId), { id: m.id, userId: m.userId, text }];
}

export function dropBubble(q: ChatBubble[], id: string): ChatBubble[] {
  return q.some((x) => x.id === id) ? q.filter((x) => x.id !== id) : q;
}

/** A bubble's widest, in rem. */
export const CHAT_BUBBLE_REM = 9.5;

export interface BubblePlace {
  at: `${'over' | 'under'}-${'start' | 'mid' | 'end'}`;
  /** For `start` and `end`: how far in from the seat's own start (or end) it begins, as CSS. */
  from?: string;
}

/**
 * Where a seat's bubble lies, so its line is read whole on the table: over the seat, or under one along the top; by the
 * seat's middle, or from its start or end where the table's side leaves no room. Large text can lay a seat across the
 * table's side: there the bubble begins at the table's edge, not at the seat's. `seat` (its centre) and `table` in px,
 * `text`: how many times its usual size the browser draws text. In `from`, 50% is half the seat, whatever its size.
 */
export function bubblePlace(seat: { x: number; y: number }, table: { w: number; h: number }, text: number): BubblePlace {
  const half = (CHAT_BUBBLE_REM / 2) * 16 * text;
  const y = seat.y < table.h * 0.3 ? 'under' : 'over';
  const rest = table.w - seat.x;
  const from = (near: number, far: number) => `max(50% - ${near}px, min(0px, 50% + ${far}px - ${CHAT_BUBBLE_REM}rem))`;
  if (seat.x < table.w * 0.25 || (seat.x < half && seat.x <= rest)) return { at: `${y}-start`, from: from(seat.x, rest) };
  if (seat.x > table.w * 0.75 || rest < half) return { at: `${y}-end`, from: from(rest, seat.x) };
  return { at: `${y}-mid` };
}

/**
 * The bubbles to draw: none with the setting off, none from players hidden on this device (muted or blocked: their
 * lines are hidden in the panel too), and only by a seat its writer still sits at (a spectator's line stays in the panel).
 */
export function seatBubbles(q: ChatBubble[], on: boolean, hidden: ReadonlySet<string>, seats: readonly { seatIndex: number; userId?: string | null }[]): Map<number, ChatBubble> {
  const out = new Map<number, ChatBubble>();
  if (!on) return out;
  for (const b of q) {
    if (hidden.has(b.userId)) continue;
    const seat = seats.find((x) => x.userId === b.userId);
    if (seat) out.set(seat.seatIndex, b);
  }
  return out;
}
