/**
 * What a connection is shown of its room: the one place that decides which cards leave the server. A seat's own cards go
 * to its player only; another's are shown once the showdown turned them over, or as the positions their player chose to
 * show after the hand — never a folded or mucked hand, and never the deck. Everything else here is public at the table.
 */
import { styleFor } from '@jc/poker-engine';
import {
  bgmOf,
  blindsAt,
  reactionRulesOf,
  shownRole,
  type ChatMessage,
  type MaxSeats,
  type SeatView,
  type SocialPolicy,
  type TableView,
  type TimeBankRules,
  type TournamentTableView,
} from '@jc/types';
import { bankOf, dealtInAt, handHasPlayer, handHolds, hasAccess, inMaintenance, liveHand, muckOf, nextBankRules, openSeats, seatIndexOf, spectatorsOf, type RoomNow } from './room-facts';
import type { Identity } from './room-state';
import { playersLeft } from './tournament';

/** The table as `a` sees it; `connected` is everyone with a connection open here. */
export function tableView(n: RoomNow, a: Identity, connected: Set<string>, now: number): TableView {
  const { table: t, room, hand: h } = n;
  const mySeat = seatIndexOf(room, a.userId);
  const isSeated = mySeat !== null;
  const showHand = isSeated || t.allowSpectators;
  const muck = h ? muckOf(room, h) : undefined;
  const info = h && showHand ? h.seatInfo(isSeated ? a.userId : null, muck) : null;
  const hv = h && showHand ? { ...h.handView(muck), number: room.handNumber } : null;
  const revealed = new Set((hv?.result?.showdown ?? []).map((x) => x.seatIndex));
  const shown = h && hv?.result && room.shown?.handId === h.handId ? room.shown.cards : {};
  const seats: SeatView[] = room.seats.map((s, i) => {
    // A seat its player folded and left mid-hand: nobody, and no cards, only the chips they put in on this street.
    if (!s && handHolds(h, i)) return { seatIndex: i, state: 'empty', held: true, stack: 0, streetBet: info?.get(i)?.streetBet ?? 0, connected: false, hasCards: false };
    if (!s) return { seatIndex: i, state: 'empty', stack: 0, streetBet: 0, connected: false, hasCards: false };
    // The hand's word on a seat is about the player it dealt there. A seat it held is free once it settles, while its
    // result still shows: a player who sits there then was not in it (not folded, no action, no bet of theirs).
    const hi = h?.startingSeats.some((p) => p.seatIndex === i && p.playerId === s.userId) ? info?.get(i) : undefined;
    let state: SeatView['state'] = s.sittingOut ? 'sittingOut' : 'waiting';
    if (hi?.inHand) state = hi.folded ? 'folded' : hi.allIn ? 'allin' : 'active';
    // Only the chosen positions carry a card: the other one stays unknown to everybody but its owner.
    const picked = !revealed.has(i) ? shown[s.userId] : undefined;
    const dealt = picked?.length ? h!.holeCardsOf(s.userId) : null;
    // A staff badge the social policy hides is left out; the seat keeps the role. Staff and bots never show VIP.
    const role = shownRole(s.role, t.social);
    const vip = !s.role && !s.bot ? s.vip : undefined;
    return {
      seatIndex: i,
      state,
      userId: s.userId,
      nickname: s.nickname,
      avatarUrl: s.avatarUrl,
      ...(role ? { role } : {}),
      ...(vip ? { vip } : {}),
      // Once the hand is settled the seat holds its final stack plus any top-up made since.
      stack: hi && !h!.isSettled ? hi.stack : s.stack,
      streetBet: hi?.streetBet ?? 0,
      // A table bot is played by the room itself: never shown as away.
      connected: !!s.bot || connected.has(s.userId),
      ...(s.bot ? { bot: s.bot, botStyle: s.botStyle ?? styleFor(s.userId), ...(s.leaveAfterHand ? { botLeaving: true } : {}) } : {}),
      lastAction: hi?.lastAction ?? null,
      hasCards: !!hi?.inHand && !hi.folded,
      holeCards: hi?.holeCards ?? null,
      ...(dealt ? { shown: dealt.map((c, k) => (picked!.includes(k) ? c : null)) } : {}),
    };
  });
  const myLegal = h && isSeated && !h.isSettled && h.actorId() === a.userId && !h.isStalled() ? h.legalOptions(a.userId) : [];
  const myPre = isSeated ? room.seats[mySeat]!.preAction : null;
  const myAuto = isSeated ? (room.seats[mySeat]!.autoBuy ?? null) : null;
  const res = room.reservation;
  const reservationLive = res && res.until > now ? res : null;
  const access = hasAccess(t, room, a);
  const tv = tourneyView(n, a.userId);
  const maintained = inMaintenance(n.maint, now);
  const open = openSeats(room, h);
  const canSit =
    !isSeated &&
    !tv &&
    access &&
    t.status === 'open' &&
    !t.entryBlocked &&
    !maintained &&
    !room.closing &&
    !handHasPlayer(h, a.userId) &&
    open > 0 &&
    (!reservationLive || reservationLive.userId === a.userId) &&
    (room.waitlist.length === 0 || room.waitlist[0]!.userId === a.userId || open > room.waitlist.length);
  return {
    version: room.version,
    table: {
      id: t.id,
      name: t.name,
      maxSeats: t.maxSeats as MaxSeats,
      // (A tournament's blinds are its level's.)
      smallBlind: tv ? tv.smallBlind : t.smallBlind,
      bigBlind: tv ? tv.bigBlind : t.bigBlind,
      minBuyIn: t.minBuyIn,
      maxBuyIn: t.maxBuyIn,
      turnSeconds: t.turnSeconds,
      allowSpectators: t.allowSpectators,
      isPrivate: t.isPrivate,
      roomType: t.roomType,
      hostId: t.roomType === 'member' ? t.createdBy : null,
      // (A room restored from before the choice existed has none: the default.)
      bgmId: bgmOf(t.bgmId),
    },
    status: room.closed ? 'closed' : room.closing ? 'closing' : liveHand(h) ? 'playing' : 'waiting',
    seats,
    hand: hv,
    spectatorCount: spectatorsOf(t, room, connected),
    waitlist: room.waitlist.map((w) => w.nickname),
    reservation: reservationLive ? { nickname: reservationLive.nickname, until: reservationLive.until } : null,
    // No countdown to a hand a pause or maintenance will not deal.
    nextHandAt: t.handsPaused || (tv && tv.paused) || (room.nextHandAt && inMaintenance(n.maint, room.nextHandAt)) ? null : room.nextHandAt,
    paused: t.handsPaused,
    maintenance: n.maint ? { ...n.maint, active: maintained } : null,
    timeBank: publicRules(liveHand(h) ? (room.bankRules ?? null) : nextBankRules(t, room)),
    reactions: reactionRulesOf(t.social),
    tournament: tv,
    you: {
      userId: a.userId,
      seatIndex: mySeat,
      legal: myLegal,
      sittingOut: isSeated ? room.seats[mySeat]!.sittingOut : false,
      leaving: isSeated ? room.seats[mySeat]!.leaveAfterHand : false,
      inWaitlist: room.waitlist.some((w) => w.userId === a.userId),
      canSit,
      needsCode: !isSeated && !access,
      topUpQueued: isSeated && room.seats[mySeat]!.topUp?.state === 'queued' ? room.seats[mySeat]!.topUp!.amount : null,
      autoRebuy: isSeated && myAuto?.mode === 'rebuy' ? { amount: myAuto.amount, cap: myAuto.cap, spent: myAuto.spent } : null,
      autoBuy: isSeated ? myAuto : null,
      preAction: myPre && h && !h.isSettled && myPre.handId === h.handId && myPre.stage === h.stage ? myPre.kind : null,
      // The same conditions as the `show` command (still true once both are shown, so the page marks them shown).
      canShow:
        isSeated &&
        !!hv?.result &&
        room.settledHandId === h!.handId &&
        !!h!.holeCardsOf(a.userId) &&
        h!.startingSeats.find((p) => p.playerId === a.userId)?.seatIndex === mySeat &&
        !revealed.has(mySeat),
      // The same conditions as the `rabbit` command.
      canRabbit: isSeated && !!h?.isSettled && room.settledHandId === h.handId && dealtInAt(h, a.userId, mySeat) && !!h.rabbitHunt(),
      // Only the viewer's own bank, never anyone else's.
      timeBank: isSeated ? bankOf(room, a.userId, now) : null,
    },
  };
}

/** The tournament as the table shows it to `userId`. */
function tourneyView(n: RoomNow, userId: string): TournamentTableView | null {
  const tn = n.room.tourney;
  if (n.table.roomType !== 'tournament' || !tn) return null;
  const b = blindsAt(tn.levels, tn.level);
  const mine = tn.places.find((p) => p.userId === userId);
  const status: TournamentTableView['you']['status'] =
    tn.winnerId === userId ? 'won' : mine ? 'eliminated' : !Object.hasOwn(tn.players, userId) ? 'watching' : tn.status === 'aborted' ? 'stopped' : 'playing';
  const mtt = n.room.mtt;
  return {
    id: tn.id,
    name: tn.name,
    status: tn.status,
    level: tn.level,
    levelCount: tn.levels.length,
    smallBlind: b.sb,
    bigBlind: b.bb,
    next: tn.level < tn.levels.length - 1 ? blindsAt(tn.levels, tn.level + 1) : null,
    levelEndsAt: tn.levelEndsAt,
    levelLeftMs: tn.levelLeftMs,
    paused: tn.pauseRequested,
    playersLeft: playersLeft(tn),
    entrants: Object.keys(tn.players).length,
    startStack: tn.startStack,
    places: [...tn.places].sort((x, y) => x.place - y.place).map((p) => ({ nickname: p.nickname, place: p.place, ...(p.vip ? { vip: p.vip } : {}) })),
    you: { status, place: mine?.place ?? null },
    ...(mtt ? { mtt: { tables: mtt.tables, finalTable: mtt.final, hold: mtt.hold, movedTo: mtt.movedTo[userId] ?? null } } : {}),
  };
}

/** Time bank rules as players see them (the policy version stays with the admin status). */
function publicRules(r: TimeBankRules | null): TableView['timeBank'] {
  return r ? { initialMs: r.initialMs, maxMs: r.maxMs, unitMs: r.unitMs, refillHands: r.refillHands, refillMs: r.refillMs } : null;
}

/** A chat line as players see it: a staff badge the social policy hides is left out (the stored line keeps its role). */
export function shownLine(l: ChatMessage, social: SocialPolicy | null | undefined): ChatMessage {
  if (!l.role || shownRole(l.role, social)) return l;
  const { role: _hidden, ...rest } = l;
  return rest;
}
