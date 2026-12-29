/**
 * What the operators are shown of a room: the admin table page's status and the control center's summary, with what looks
 * wrong. Never a card a player holds, a card shown after the hand, the showdown or the deck.
 */
import { styleFor } from '@jc/poker-engine';
import { blindsAt, reactionRulesOf, type MonitorRoom, type MonitorSeat } from '@jc/types';
import {
  botsAllowed,
  dealsNow,
  eligibleSeats,
  foldedOut,
  handHasPlayer,
  handHolds,
  inMaintenance,
  liveHand,
  muckOf,
  nextBankRules,
  OVERDUE_MS,
  sitAndGoChips,
  spectatorsOf,
  unfinishedWork,
  waitsForHand,
  type RoomNow,
} from './room-facts';
import { BANK_KEEP_MS } from './room-state';
import { playersLeft } from './tournament';

/** What the state does not tell: who is connected, how many finished hands wait for D1, and when the alarm is set for. */
export interface RoomOps {
  connected: Set<string>;
  connections: number;
  unrecorded: number;
  alarmAt: number | null;
}

/**
 * The room as the admin table page shows it, with what looks wrong (`issues`). Never cards: no hole cards and no
 * deck, only what everyone at the table can already see. `known` is the table row this room is working from, for the
 * api to compare with D1 (a setting that never reached the room).
 */
export function adminStatus(n: RoomNow, o: RoomOps, now: number) {
  const { table: t, room, hand: h } = n;
  const live = liveHand(h);
  const deadline = live ? live.deadline() : null;
  const tn = room.tourney;
  return {
    tableId: t.id,
    handNumber: room.handNumber,
    handInProgress: !!live,
    stage: h?.stage ?? null,
    closing: room.closing,
    closed: room.closed,
    connections: o.connections,
    bots: {
      allowed: botsAllowed(t, room),
      settings: t.bots,
      policyOn: t.botPolicyOn,
      retryAt: room.botRetryAt ?? null,
      failures: room.botFails ?? 0,
    },
    chipsOnTable: room.seats.reduce((a, s) => a + (s ? (live ? (live.finalStacks().get(s.userId) ?? s.stack) : s.stack) : 0), 0) + (live ? live.handView().potTotal : 0),
    seats: room.seats.map((s, i) =>
      s
        ? {
            seatIndex: i,
            userId: s.userId,
            nickname: s.nickname,
            stack: s.stack,
            phase: s.phase,
            sittingOut: s.sittingOut,
            connected: o.connected.has(s.userId),
            buyIn: s.buyIn,
            inHand: handHasPlayer(h, s.userId),
            // Folded in the hand being played at a cash table: a leave stands them up now, not once it ends.
            folded: foldedOut(t, h, s),
            leaveAfterHand: s.leaveAfterHand,
            timeouts: s.timeouts,
            sitOutSince: s.sitOutSince,
            topUp: s.topUp ? { state: s.topUp.state, amount: s.topUp.amount, auto: !!s.topUp.auto } : null,
            tableSessionId: s.tableSessionId,
            bot: s.bot ?? null,
            ...(s.bot ? { botStyle: s.botStyle ?? styleFor(s.userId), botProfile: s.botProfile ?? null } : {}),
            // Read only: no one sets a member's time.
            timeBank: s.bank ? { ms: s.bank.ms, hands: s.bank.hands } : null,
          }
        : null,
    ),
    // Empty seats the hand being played still deals to (their players folded and left, paid): free once it ends.
    heldSeats: room.seats.flatMap((s, i) => (!s && handHolds(h, i) ? [i] : [])),
    // The running turn's clock: when it began, the table's turn time, time bank time added, the deadline, the alarm.
    timer:
      live && deadline
        ? { turnStartedAt: live.turnStartedAt, baseMs: live.rules.turnMs, extraMs: live.turnExtraMs, deadline, alarmAt: o.alarmAt, lateMs: Math.max(0, now - deadline) }
        : null,
    timeBank: {
      // The rules of the hand being played (or the last one), and those the next hand will get from the policy as
      // this room last read it.
      hand: room.bankRules ?? null,
      next: nextBankRules(t, room),
      policyVersion: t.timeBank?.version ?? null,
      kept: Object.values(room.banks ?? {}).filter((b) => now - b.at < BANK_KEEP_MS).length,
      handUses: live && room.tbCount?.handId === live.handId ? (room.tbCount.n.tb_use ?? 0) : 0,
    },
    // The social policy version this room last read (null: none, the defaults) and whether reactions are taken here.
    social: { policyVersion: t.social?.version ?? null, reactions: !!reactionRulesOf(t.social) },
    waitlist: room.waitlist.length,
    paused: t.handsPaused,
    maintenance: n.maint ? { ...n.maint, active: inMaintenance(n.maint, now) } : null,
    hand: live ? { id: live.handId, stage: live.stage, actorSeat: live.handView().actorSeat, deadline, stalled: live.isStalled() } : null,
    settledHandId: room.settledHandId,
    nextHandAt: room.nextHandAt,
    reservation: room.reservation ? { seatIndex: room.reservation.seatIndex, until: room.reservation.until } : null,
    unrecordedHands: o.unrecorded,
    alarmAt: o.alarmAt,
    version: room.version,
    known: { status: t.status, entryBlocked: t.entryBlocked, handsPaused: t.handsPaused },
    // The tournament as this room plays it (read only: no stack, card, winner or place is set from here).
    tournament: tn
      ? {
          id: tn.id,
          status: tn.status,
          level: tn.level,
          levelCount: tn.levels.length,
          levelEndsAt: tn.levelEndsAt,
          levelLeftMs: tn.levelLeftMs,
          clockStoppedAt: tn.stoppedAt,
          pauseRequested: tn.pauseRequested,
          hands: tn.hands,
          playersLeft: playersLeft(tn),
          entrants: Object.keys(tn.players).length,
          places: tn.places.map((p) => ({ userId: p.userId, nickname: p.nickname, place: p.place, hand: p.hand })),
          unsynced: tn.dirty,
          closeAt: tn.closeAt,
        }
      : null,
    issues: issuesAt(n, o, now),
    at: now,
  };
}

/**
 * The control center's summary of this room (docs/CONTROL_CENTER.md): what a spectator at the table sees, at any
 * table, with the room's `issues`. Never a card a player holds, a card shown after the hand, the showdown or the deck,
 * and no one's waitlist place. Reading it changes nothing: no socket, no spectator, no write.
 */
export function monitorSummary(n: RoomNow, o: RoomOps, now: number): MonitorRoom {
  const { table: t, room, hand: h } = n;
  const live = liveHand(h);
  const muck = h ? muckOf(room, h) : undefined;
  const info = h ? h.seatInfo(null, muck) : null;
  const hv = h ? h.handView(muck) : null;
  const deadline = live ? live.deadline() : null;
  const seats = room.seats.map((s, i): MonitorSeat => {
    if (!s) {
      const held = handHolds(h, i);
      return {
        seatIndex: i,
        state: 'empty',
        ...(held ? { held: true } : {}),
        stack: 0,
        streetBet: held ? (info?.get(i)?.streetBet ?? 0) : 0,
        connected: false,
        lastAction: null,
        hasCards: false,
        leaving: false,
        timeouts: 0,
        sitOutSince: null,
        phase: null,
        topUp: null,
      };
    }
    // As in `tableView`: the hand's word on a seat is about the player it dealt there.
    const hi = h?.startingSeats.some((p) => p.seatIndex === i && p.playerId === s.userId) ? info?.get(i) : undefined;
    let state: MonitorSeat['state'] = s.sittingOut ? 'sittingOut' : 'waiting';
    if (hi?.inHand) state = hi.folded ? 'folded' : hi.allIn ? 'allin' : 'active';
    return {
      seatIndex: i,
      state,
      userId: s.userId,
      nickname: s.nickname,
      ...(s.bot ? { bot: s.bot, botStyle: s.botStyle ?? styleFor(s.userId) } : {}),
      stack: hi && !h!.isSettled ? hi.stack : s.stack,
      streetBet: hi?.streetBet ?? 0,
      connected: !!s.bot || o.connected.has(s.userId),
      lastAction: hi?.lastAction ?? null,
      hasCards: !!hi?.inHand && !hi.folded,
      leaving: s.leaveAfterHand,
      timeouts: s.timeouts,
      sitOutSince: s.sitOutSince,
      phase: s.phase === 'seated' ? null : s.phase,
      topUp: s.topUp?.state ?? null,
    };
  });
  const tn = t.roomType === 'tournament' ? room.tourney : undefined;
  const blinds = tn ? blindsAt(tn.levels, tn.level) : null;
  const res = room.reservation;
  return {
    tableId: t.id,
    version: room.version,
    status: room.closed ? 'closed' : room.closing ? 'closing' : live ? 'playing' : 'waiting',
    handNumber: room.handNumber,
    // The board and the pot are what every player at the table sees; a result's cards are left out.
    hand: hv
      ? {
          stage: hv.stage,
          buttonSeat: hv.buttonSeat,
          sbSeat: hv.sbSeat,
          bbSeat: hv.bbSeat,
          board: hv.board,
          potTotal: hv.potTotal,
          actorSeat: hv.actorSeat,
          turn: live && deadline ? { startedAt: live.turnStartedAt, baseMs: live.rules.turnMs, extraMs: live.turnExtraMs, deadline } : null,
        }
      : null,
    nextHandAt: t.handsPaused || tn?.pauseRequested || (room.nextHandAt && inMaintenance(n.maint, room.nextHandAt)) ? null : room.nextHandAt,
    paused: t.handsPaused,
    maintenance: inMaintenance(n.maint, now),
    entryBlocked: t.entryBlocked,
    waitlist: room.waitlist.length,
    spectators: spectatorsOf(t, room, o.connected),
    connections: o.connections,
    reservation: res && res.until > now ? { seatIndex: res.seatIndex, until: res.until } : null,
    tournament:
      tn && blinds
        ? {
            id: tn.id,
            status: tn.status,
            level: tn.level,
            levelCount: tn.levels.length,
            smallBlind: blinds.sb,
            bigBlind: blinds.bb,
            levelEndsAt: tn.levelEndsAt,
            paused: tn.pauseRequested,
            playersLeft: playersLeft(tn),
            entrants: Object.keys(tn.players).length,
          }
        : null,
    seats,
    issues: issuesAt(n, o, now),
    at: now,
  };
}

/** What looks wrong in this room now: the admin table page's and the control center's `issues`. */
function issuesAt(n: RoomNow, o: RoomOps, now: number): string[] {
  const { table: t, room, hand } = n;
  const live = liveHand(hand);
  const deadline = live ? live.deadline() : null;
  const alarmAt = o.alarmAt;
  const issues: string[] = [];
  if (live?.isStalled()) issues.push('stalled_hand');
  if (deadline && deadline + OVERDUE_MS < now) issues.push('turn_overdue');
  // (No hand is due while the table is paused or the service is in maintenance.)
  const dealing = dealsNow(n, now);
  if (!live && dealing && room.nextHandAt && room.nextHandAt + OVERDUE_MS < now) issues.push('next_hand_overdue');
  if (!live && dealing && !room.nextHandAt && !room.closing && t.status === 'open' && eligibleSeats(t, room).length >= 2) issues.push('no_hand_scheduled');
  if (room.seats.some((s) => s?.phase === 'pending')) issues.push('pending_seat');
  if (room.seats.some((s) => s?.phase === 'cashing' && !waitsForHand(t, hand, s))) issues.push('cashing_seat');
  if (room.seats.some((s) => s?.topUp?.state === 'debiting')) issues.push('topup_debiting');
  if (o.unrecorded > 0) issues.push('unrecorded_hands');
  if (room.closing && !room.closed && !live) issues.push('close_unfinished');
  if (unfinishedWork(t, room, hand, o.unrecorded) && !alarmAt) issues.push('no_retry_alarm');
  // A running turn whose alarm is missing or set past its deadline: nothing would time it out.
  if (live && deadline && !live.isStalled() && (!alarmAt || alarmAt > Math.max(deadline, now) + 1_000)) issues.push('timer_unarmed');
  if (room.tourney?.dirty) issues.push('tournament_unsynced');
  const chips = sitAndGoChips(room);
  if (chips && chips.held !== chips.started) issues.push('tournament_chips');
  // A multi-table tournament's coordinator not answering: the table deals nothing until it does.
  if (room.mtt?.due && !room.closed && !live) issues.push('tournament_unanswered');
  return issues;
}
