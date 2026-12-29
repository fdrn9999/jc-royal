/**
 * What follows from a room's state alone: who holds which seat, who is in the hand, what the table does now. Read only —
 * no storage, socket, D1 or clock of its own — so the room's commands, what it shows (room-view.ts) and what the
 * operators see (room-admin-view.ts) all go by the same answers.
 */
import type { HandEngine } from '@jc/poker-engine';
import { timeBankRulesFor, tournamentTimeBankRules, type TimeBankRules } from '@jc/types';
import { BANK_KEEP_MS, type Identity, type RoomState, type SeatState } from './room-state';
import type { Maintenance, TableRow } from './settlement';

/** A turn this far past its deadline, or a next hand this late, means the room's timer did not run. */
export const OVERDUE_MS = 5_000;

/** A room at one moment: its own state, the hand on the table, and its table and the maintenance as D1 last showed them. */
export interface RoomNow {
  table: TableRow;
  room: RoomState;
  hand: HandEngine | null;
  maint: Maintenance | null;
}

export function seatIndexOf(room: RoomState, userId: string): number | null {
  const i = room.seats.findIndex((s) => s?.userId === userId);
  return i === -1 ? null : i;
}

/** The hand being played, or null between hands (a settled hand stays on the table until the next deal). */
export function liveHand(h: HandEngine | null): HandEngine | null {
  return h && !h.isSettled ? h : null;
}

export function handHasPlayer(h: HandEngine | null, userId: string): boolean {
  return !!liveHand(h)?.startingSeats.some((s) => s.playerId === userId);
}

/**
 * A seat the hand being played was dealt to, now empty (its player folded and left): nobody sits there until the hand
 * ends, so the hand's seats and the room's stay the same players.
 */
export function handHolds(h: HandEngine | null, i: number): boolean {
  return !!liveHand(h)?.startingSeats.some((p) => p.seatIndex === i);
}

/** The hand dealt this player in at the seat they hold now. */
export function dealtInAt(h: HandEngine, userId: string, seatIndex: number): boolean {
  return !!h.holeCardsOf(userId) && h.startingSeats.find((p) => p.playerId === userId)?.seatIndex === seatIndex;
}

/**
 * A member at a cash table who folded in the hand being played: their stack is final (the pot pays only players
 * still in), so their stand-up need not wait for the hand to end. Table bots play their hand out, and tournament
 * chips stay in the tournament, so neither gets up early.
 */
export function foldedOut(table: TableRow | null, h: HandEngine | null, s: SeatState): boolean {
  return !s.bot && table?.roomType !== 'tournament' && !!liveHand(h)?.hasFolded(s.userId);
}

/** A seat whose stand-up or cash-out waits for the hand being played to end. */
export function waitsForHand(table: TableRow | null, h: HandEngine | null, s: SeatState): boolean {
  return handHasPlayer(h, s.userId) && !foldedOut(table, h, s);
}

export function openSeats(room: RoomState, h: HandEngine | null): number {
  return room.seats.filter((s, i) => !s && !handHolds(h, i)).length;
}

/**
 * Whether an open seat is left for `userId` once every member waiting before them has one. A seat held for the head of
 * the waitlist is among those, whichever it is: the head may take any open seat.
 */
export function openSeatFor(room: RoomState, h: HandEngine | null, userId: string): boolean {
  const place = room.waitlist.findIndex((w) => w.userId === userId);
  return openSeats(room, h) > (place < 0 ? room.waitlist.length : place);
}

/** The seat of `userId` when a table bot holds it. */
export function botSeat(room: RoomState, userId: string): SeatState | null {
  const i = seatIndexOf(room, userId);
  const s = i === null ? null : room.seats[i]!;
  return s?.bot ? s : null;
}

/** Whether bots may sit here: an official table that allows them, open, while the service has them on. */
export function botsAllowed(t: TableRow, room: RoomState): boolean {
  return t.roomType === 'official' && t.bots.enabled && t.botPolicyOn && t.status === 'open' && !room.closing && !room.closed;
}

/**
 * Who is watching: members connected here, neither seated nor on the waitlist (counted apart), at a table that shows
 * its hands to them. At a table without spectators the ones connected are there for a seat, not to watch.
 */
export function spectatorsOf(table: TableRow | null, room: RoomState, connected: Iterable<string>): number {
  if (!table?.allowSpectators) return 0;
  const waiting = new Set(room.waitlist.map((w) => w.userId));
  let n = 0;
  for (const u of new Set(connected)) if (seatIndexOf(room, u) === null && !waiting.has(u)) n++;
  return n;
}

// -------------------------------------------------------------------- private tables

/**
 * Whether a join code hash lets `userId` in: public table, the member room's own host, or the current code. A private
 * tournament's table has no code: its players (also those out of it) watch it, nobody else.
 */
export function mayEnter(t: TableRow, room: RoomState, userId: string, codeHash: string | null | undefined): boolean {
  if (!t.isPrivate) return true;
  if (t.roomType === 'member' && t.createdBy === userId) return true;
  if (t.roomType === 'tournament') return !!room.tourney?.players[userId];
  return !!codeHash && codeHash === t.joinCodeHash;
}

/**
 * May this connection sit or join the waitlist? A waitlist place counts as well: it was taken with the code, and a
 * code change drops places taken with the old one (enforceAccess).
 */
export function hasAccess(t: TableRow, room: RoomState, a: Identity): boolean {
  return mayEnter(t, room, a.userId, a.codeHash ?? null) || room.waitlist.some((w) => w.userId === a.userId);
}

/** Private tables without spectators (and private tournaments' tables) admit only people with access, besides those already seated. */
export function mustRefuse(t: TableRow, room: RoomState, a: Identity): boolean {
  return t.isPrivate && (!t.allowSpectators || t.roomType === 'tournament') && seatIndexOf(room, a.userId) === null && !hasAccess(t, room, a);
}

// -------------------------------------------------------------------- the next hand

/**
 * Service maintenance under way: no one new sits down or joins the waitlist and no new hand is dealt. A hand already
 * running plays out, and seated players keep their seats, top up and leave as usual. The table's own pause, entry
 * block and close are separate and stay as they are.
 */
export function inMaintenance(m: Maintenance | null, now: number): boolean {
  return !!m && m.startsAt <= now && now < m.endsAt;
}

/** The seats the next hand deals to. A tournament player who is away is dealt in all the same (see `progress`). */
export function eligibleSeats(table: TableRow | null, room: RoomState): number[] {
  const out: number[] = [];
  const tourney = table?.roomType === 'tournament';
  room.seats.forEach((s, i) => {
    if (s && s.phase === 'seated' && s.stack > 0 && (tourney || (!s.sittingOut && !s.leaveAfterHand))) out.push(i);
  });
  return out;
}

/**
 * Whether the table may deal now: not paused by an admin, no maintenance under way and, at a tournament table, the
 * tournament running without an operator's pause and someone still in who is not away. Players who are all away
 * would only post and fold the blinds to each other for ever (the last level stays), so the table waits — its level
 * clock stopped — until one of them is back (`sitIn`).
 */
export function dealsNow(n: Omit<RoomNow, 'hand'>, now: number): boolean {
  const t = n.table;
  if (t.handsPaused || inMaintenance(n.maint, now)) return false;
  if (t.roomType !== 'tournament') return true;
  const tn = n.room.tourney;
  // A multi-table tournament's table waits for its coordinator's answer after every hand (its seats may change).
  const m = n.room.mtt;
  if (m && (!m.ready || m.report || m.hold)) return false;
  return !!tn && tn.status === 'running' && !tn.pauseRequested && n.room.seats.some((s) => !!s && s.phase === 'seated' && s.stack > 0 && !s.sittingOut);
}

// -------------------------------------------------------------------- time bank

/** The time bank rules a hand dealt now gets: a tournament's own (from its template), otherwise the service policy's. */
export function nextBankRules(t: TableRow, room: RoomState): TimeBankRules | null {
  if (t.roomType === 'tournament') return tournamentTimeBankRules(room.tourney?.tb ?? null);
  return timeBankRulesFor(t.timeBank, t.roomType);
}

/** The member's bank here: their seat's, or the one kept since they last sat (what `dealTimeBanks` will give back). */
export function bankOf(room: RoomState, userId: string, now: number): { ms: number; hands: number } | null {
  const i = seatIndexOf(room, userId);
  const s = i === null ? null : room.seats[i]!;
  if (!s || s.bot) return null;
  if (s.bank) return s.bank;
  const b = room.banks?.[userId];
  return b && now - b.at < BANK_KEEP_MS ? { ms: b.ms, hands: b.hands } : null;
}

// -------------------------------------------------------------------- the settled hand

/** Who mucks in `h`: fixed when it settled (nobody's cards are shown before then). */
export function muckOf(room: RoomState, h: HandEngine): ReadonlySet<string> {
  const m = room.muck;
  return new Set(m && m.handId === h.handId ? m.ids : []);
}

/** Seats whose cards the showdown of the settled hand `h` turned over for everybody. */
export function revealedSeats(room: RoomState, h: HandEngine): Set<number> {
  return new Set((h.handView(muckOf(room, h)).result?.showdown ?? []).map((x) => x.seatIndex));
}

/**
 * The chips at a Sit & Go's table and what its players started with together. A hand only moves them (a seat keeps its
 * stack until the hand settles) and nobody brings or takes any, so the two are the same until the table closes. Null
 * where this table does not have them all: a multi-table tournament's, an aborted or closing one, and a finished one
 * whose winner no longer sits there.
 */
export function sitAndGoChips(room: RoomState): { held: number; started: number } | null {
  const tn = room.tourney;
  if (!tn || room.mtt || tn.status === 'aborted' || room.closing || room.closed) return null;
  if (tn.status === 'finished' && room.seats.every((s) => !s)) return null;
  return { held: room.seats.reduce((n, s) => n + (s?.stack ?? 0), 0), started: Object.keys(tn.players).length * tn.startStack };
}

/**
 * Work a failed D1 call left behind: a buy-in, top-up, leave or cash-out cut short, a close, a finished hand not yet
 * recorded. (A top-up's chips join no stack mid-hand: one cut short waits for the hand.)
 */
export function unfinishedWork(table: TableRow | null, room: RoomState, h: HandEngine | null, unrecorded: number): boolean {
  if (unrecorded > 0 || room.tourney?.dirty || (room.mtt?.due && !room.closed)) return true;
  if (room.closing && !room.closed && !liveHand(h)) return true;
  return room.seats.some(
    (s) =>
      s &&
      (s.phase === 'pending' ||
        (s.topUp?.state === 'debiting' && !handHasPlayer(h, s.userId)) ||
        ((s.phase === 'cashing' || (s.phase === 'seated' && s.leaveAfterHand)) && !waitsForHand(table, h, s))),
  );
}
