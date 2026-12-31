import type { BgmId } from './bgm';
import type { BotStyle } from './bots';
import type { Card, HandRankClass } from './cards';
import type { AutoBuyPolicy, ReactionRules } from './protocol';
import type { PublicRole } from './social';
import type { VipColor } from './vip';
import type { TimeBankRules } from './timebank';
import type { TournamentTableView } from './tournament';

/** Seat counts poker-engine-ts supports (SessionConfig.maxSeats). */
export const SUPPORTED_MAX_SEATS = [2, 6, 9] as const;
export type MaxSeats = (typeof SUPPORTED_MAX_SEATS)[number];

export type HandStage = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'settled';

export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';

/**
 * What a player chose to do on their next turn of the current street while waiting for others. The room carries it
 * out only while it still fits: `check` only as a check (a bet in the meantime cancels it), `checkFold` checks or else
 * folds, `fold` folds a bet but never a free check. Calls, raises and all-ins are never chosen in advance.
 */
export type PreActionKind = 'check' | 'checkFold' | 'fold';

/** Legal option for the viewer, already normalised for the UI. */
export type LegalOption =
  | { type: 'fold' }
  | { type: 'check' }
  | { type: 'call'; amount: number }
  /** bet/raise amounts are "to" totals for the current street. */
  | { type: 'bet'; min: number; max: number }
  | { type: 'raise'; min: number; max: number }
  | { type: 'allin'; amount: number };

export type SeatState = 'empty' | 'waiting' | 'active' | 'folded' | 'allin' | 'sittingOut';

/**
 * Levels of the table bots an official table may seat (apps/game-worker/src/bots.ts): rule-based players that use the
 * same engine and legal options as everybody and see only what a player in their seat sees. Expert reads ranges most
 * carefully and adapts fastest to how the others at the table play (docs/STATUS.md "봇 AI 2.0").
 */
export const BOT_LEVELS = ['easy', 'normal', 'hard', 'expert'] as const;
export type BotLevel = (typeof BOT_LEVELS)[number];

export interface SeatView {
  seatIndex: number;
  state: SeatState;
  userId?: string;
  nickname?: string;
  /** The path their picture is shown from (avatarPath), not the address they saved. */
  avatarUrl?: string | null;
  /**
   * Staff only (see PublicRole): refreshed when the player connects and when an admin changes the role; left out when
   * the social policy hides that role's badge.
   */
  role?: PublicRole;
  /**
   * A VIP member's name color (see shownVip): refreshed like `role`, when the player connects and when an administrator
   * changes it, without touching the hand. Never on a staff or bot seat.
   */
  vip?: VipColor;
  /**
   * A table bot of this level, not a member: it has no profile, and cannot be befriended, messaged or reported. `true`
   * in the replay of a past hand, which records that a seat was a bot but not how well it played.
   */
  bot?: BotLevel | true;
  /**
   * The style a bot plays in (with `bot`, live only): the one it decides with this hand, a tendency anyone may know, as
   * a player's style is read at a table. Never in a replay.
   */
  botStyle?: BotStyle;
  /** A bot that gives up its seat once the current hand ends (to a member waiting for one, or the bots were turned off). */
  botLeaving?: boolean;
  /**
   * An empty seat the hand being played still counts (its player folded and left during the hand): nobody can sit
   * there until the hand ends. It shows no player and no cards, only the chips that player put in on this street.
   */
  held?: boolean;
  stack: number;
  /** Chips committed on the current street. */
  streetBet: number;
  connected: boolean;
  lastAction?: { type: ActionType; amount: number } | null;
  /** True when this seat holds cards in the current hand. */
  hasCards: boolean;
  /** Only present for the viewer's own seat or cards revealed at showdown. */
  holeCards?: Card[] | null;
  /**
   * Cards the player chose to show after the hand ended (the `show` command), by position: a card not shown is null.
   * Only on a seat whose cards the showdown did not already turn over, and only until the next deal.
   */
  shown?: (Card | null)[];
}

export interface PotView {
  id: string;
  amount: number;
  eligibleSeats: number[];
}

export interface HandResultView {
  /** Everyone paid, as the engine paid them: with `returned` in the amount of the player it went back to. */
  winners: { seatIndex: number; amount: number; potIds: string[] }[];
  /**
   * The chips nobody called, handed back to the player who put them in (absent when none, and in older rooms). Not won:
   * what a player won is their `winners` amount without it, and one who won nothing is no winner.
   */
  returned?: { seatIndex: number; amount: number };
  showdown: { seatIndex: number; cards: Card[]; rankClass: HandRankClass; bestFive: Card[] }[];
}

export interface HandView {
  id: string;
  number: number;
  /** Engine event sequence; action messages must echo it (stale views are rejected). */
  seq: number;
  stage: HandStage;
  buttonSeat: number;
  sbSeat: number | null;
  bbSeat: number | null;
  board: Card[];
  pots: PotView[];
  potTotal: number;
  /**
   * What a player's bets of this street must come to to stay in, where that is more than the highest bet on the table:
   * before the flop, the big blind posted all in for less. Absent otherwise (the highest bet is it), and from older rooms.
   */
  betToMatch?: number;
  actorSeat: number | null;
  /** Epoch ms when the current actor times out (time added from their time bank included). */
  deadline: number | null;
  /** Time the current actor added to this turn from their time bank (absent when none). */
  extraMs?: number;
  result: HandResultView | null;
}

export interface TableConfigView {
  id: string;
  name: string;
  maxSeats: MaxSeats;
  smallBlind: number;
  bigBlind: number;
  minBuyIn: number;
  maxBuyIn: number;
  turnSeconds: number;
  allowSpectators: boolean;
  isPrivate: boolean;
  /** 'tournament': a Sit & Go's table, played with tournament chips (TableView.tournament). */
  roomType: 'official' | 'member' | 'tournament';
  /** The member who opened a member room; null for official tables. */
  hostId: string | null;
  /** The table's background music (bgm.ts). Missing from an older room: read with bgmOf, as the default. */
  bgmId?: BgmId;
}

export interface TableView {
  version: number;
  table: TableConfigView;
  status: 'waiting' | 'playing' | 'closing' | 'closed';
  seats: SeatView[];
  hand: HandView | null;
  spectatorCount: number;
  /** Nicknames in waitlist order. */
  waitlist: string[];
  /** A freed seat held for the head of the waitlist. */
  reservation: { nickname: string; until: number } | null;
  /** Epoch ms when the next hand is scheduled, if any. */
  nextHandAt: number | null;
  /** An admin paused the table: the hand running finishes, no new one starts until it is resumed (absent from older rooms). */
  paused?: boolean;
  /**
   * Service maintenance known to the room: from startsAt to endsAt no one new sits down and no new hand is dealt (a
   * hand already running plays out). `active` by the room's clock (a new view is sent when it starts and ends). Null
   * when none is planned; absent from older rooms.
   */
  maintenance?: { startsAt: number; endsAt: number; active: boolean } | null;
  /**
   * The time bank rules of the hand being played (between hands: those the next hand will be dealt with, as the room
   * knows them). Null when the time bank is off here; absent from older rooms.
   */
  timeBank?: Omit<TimeBankRules, 'version'> | null;
  /**
   * Quick reactions here: the limits the room holds seated players to (the social policy, as the room last read it).
   * Null when the policy has them off (none are taken or shown); absent from older rooms, which keep the defaults.
   */
  reactions?: ReactionRules | null;
  /** A tournament table's tournament: levels, players left, places and the viewer's standing. Absent elsewhere. */
  tournament?: TournamentTableView | null;
  you: {
    userId: string;
    seatIndex: number | null;
    legal: LegalOption[];
    sittingOut: boolean;
    /** Leaving after the current hand. */
    leaving: boolean;
    inWaitlist: boolean;
    canSit: boolean;
    /** A private table this connection has no valid join code for: sitting and the waitlist need one first. */
    needsCode: boolean;
    /** A top-up waiting for the current hand to end; nothing is taken from the wallet until then. */
    topUpQueued: number | null;
    /** Automatic rebuy for this seat (off unless the player turned it on): chips per rebuy, total limit, used so far. */
    autoRebuy: { amount: number; cap: number; spent: number } | null;
    /**
     * The seat's automatic chip policy, rebuy or top-up (`autoRebuy` above is the rebuy alone, for older pages). Null
     * when not seated; absent from older rooms, which have only `autoRebuy`.
     */
    autoBuy?: AutoBuyPolicy | null;
    /** The viewer's own pre-action for this street (nobody else is ever shown it). Absent from older rooms. */
    preAction?: PreActionKind | null;
    /**
     * Only from a room older than auto-muck always applying: the seated viewer's auto-muck setting as that room holds it
     * (null when not seated). Such a room turns a losing showdown hand over unless it is on, so the page turns it on
     * (Table.tsx). Rooms now never report it (older pages compared it with theirs: absent, they send nothing).
     */
    autoMuck?: boolean | null;
    /**
     * The seated viewer may show cards from the hand that just ended (dealt in at this seat, not turned over at showdown;
     * still true once both are shown).
     */
    canShow?: boolean;
    /**
     * The seated viewer may ask for the rabbit hunt of the hand that just ended (the `rabbit` command): dealt in at
     * this seat, the hand over before the river. Absent from older rooms.
     */
    canRabbit?: boolean;
    /**
     * The seated viewer's own time bank: ms left, and hands dealt in since the last refill. Null before their first hand
     * here or where there is none; nobody else's bank is ever shown. Absent from older rooms.
     */
    timeBank?: { ms: number; hands: number } | null;
  };
}

/** Animation / sound cues derived from server state changes. Never authoritative. */
export type TableCue =
  | { kind: 'handStart'; handNumber: number }
  | { kind: 'deal' }
  | { kind: 'action'; seatIndex: number; type: ActionType; amount: number }
  | { kind: 'street'; stage: 'flop' | 'turn' | 'river'; cards: Card[] }
  | { kind: 'showdown' }
  /** The player's own chips nobody called, handed back when the hand ends: right after the last action, before a run-out. */
  | { kind: 'returned'; seatIndex: number; amount: number }
  /** Chips won from the pots (without chips handed back): one or more per winner. */
  | { kind: 'payout'; seatIndex: number; amount: number }
  | { kind: 'handEnd' }
  | { kind: 'seat'; seatIndex: number; nickname: string }
  | { kind: 'leave'; seatIndex: number };
