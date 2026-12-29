/**
 * What a table room keeps: its state as stored (`room`), what a connection carries in its socket's attachment, and the
 * few shapes stored beside them. Every field here may be read back by a later build, and may have been written by an
 * earlier one: a new field is optional, and none changes its meaning.
 */
import type { TimeBankMetric } from '@jc/db';
import type { HandRecord, PersistedHand } from '@jc/poker-engine';
import type {
  AutoBuyPolicy,
  BotLevel,
  BotProfile,
  BotStyle,
  ErrorCode,
  HandStage,
  NoticeCode,
  PreActionKind,
  PublicRole,
  TimeBankRules,
  VipColor,
} from '@jc/types';
import type { BotStatsAcc, BotStatsFlush } from './bot-stats';
import type { MttReport } from './mtt';
import type { KeptRabbit } from './rabbit';
import type { Maintenance, TableRow } from './settlement';
import type { TournamentHandMeta, TourneyState } from './tournament';

export interface Identity {
  userId: string;
  nickname: string;
  avatarUrl: string | null;
  role: string;
  /**
   * The VIP name color the api read from D1 for this connection (shownVip), absent when the member has none. Only a
   * look: no rule of the table reads it.
   */
  vip?: string;
  /** Join code hash of the ticket this connection brought (verified by the api), or null. */
  codeHash: string | null;
  /**
   * The sign-in this connection was opened with, and when the api verified it. An older api names no sign-in: the room
   * reads it from the handshake's cookie (signInOf), and a connection without one takes nothing from the wallet.
   */
  sessionId?: string;
  authAt?: number;
}

export interface Attachment extends Identity {
  connId: string;
  connectedAt: number;
  /** An admin or a sign-out ended this connection: it is closing, and anything it still sends is ignored. */
  kicked?: boolean;
  /** When its sign-in was last found in D1 after the handshake (checkSignIns), and how often to look. */
  checkedAt?: number;
  checkMs?: number;
}

export interface SeatState {
  userId: string;
  nickname: string;
  avatarUrl: string | null;
  /** Staff only: set at sit, then brought up to date by `refreshRole`. */
  role?: PublicRole;
  /** VIP members only: set at sit, then brought up to date at each handshake and by `refreshVip`. Shown, never played on. */
  vip?: VipColor;
  stack: number;
  tableSessionId: string;
  /** 'pending' while the buy-in is being committed to D1; 'cashing' while cashing out. */
  phase: 'pending' | 'seated' | 'cashing';
  buyIn: number;
  sittingOut: boolean;
  sitOutSince: number | null;
  leaveAfterHand: boolean;
  timeouts: number;
  joinedAt: number;
  /**
   * A top-up in flight. 'queued' waits for the hand the player is in to end (nothing taken yet); 'debiting' is being
   * written to D1, and after a restart or a failed call the ledger key decides whether the chips arrived. 'debiting'
   * is only ever set for a key the ledger did not have yet, so a committed key found here has not been counted.
   * `auto` marks an automatic rebuy or top-up (`autoBuy`).
   */
  topUp?: { key: string; amount: number; state: 'queued' | 'debiting'; auto?: boolean } | null;
  /**
   * The automatic chip policy the player turned on for this seat only: a rebuy after busting, or a top-up back to a
   * target after a hand that left the stack below its trigger — never both. It lasts while they keep the seat.
   */
  autoBuy?: AutoBuyPolicy | null;
  /** Rooms before `autoBuy` kept an automatic rebuy here; taken over when the room loads, never written. */
  autoRebuy?: { amount: number; cap: number; spent: number } | null;
  /** The last hand after which `autoBuy` took chips at this seat: at most once per hand, whichever policy it has. */
  autoHand?: string | null;
  /**
   * What the player chose for their next turn of this street, with the amount they faced when choosing. `progress`
   * carries it out when the turn comes, only as a check or a fold the engine still allows.
   */
  preAction?: { handId: string; stage: HandStage; kind: PreActionKind; toCall: number } | null;
  /** Ids of the player's recent pre-action requests: one sent again is answered, not applied again. */
  preReqs?: string[];
  /**
   * A table bot of this level (bots.ts), not a member. It acts on its turn from what its seat sees (`playBotTurn`), never
   * times out or sits out, and leaves through `leaveAfterHand` like a member — but plays the hand out first.
   */
  bot?: BotLevel;
  /** The style the bot plays the current hand in, fixed with its level at the deal (`startHand`); absent: `styleFor`. */
  botStyle?: BotStyle;
  /**
   * The bot account's own settings (bot_profiles) as D1 last showed them: read when it sits down and by
   * `syncBotProfiles`, applied over the table's at the next deal. Null: none, it follows the table.
   */
  botProfile?: BotProfile | null;
  /**
   * The member's time bank at this table: ms left, and hands dealt in since the last refill. Given at their first hand
   * (`dealTimeBanks`), kept when they leave the seat (`keepBank`). Never on a bot.
   */
  bank?: { ms: number; hands: number } | null;
}

/**
 * A multi-table tournament's table (docs/TOURNAMENT_MTT.md): it plays the seats its coordinator gives it and reports
 * every hand back. The tournament (`RoomState.tourney`) is then the coordinator's, as it last answered.
 */
export interface RoomMtt {
  /** The roster revision this table last seated (told with every call). */
  applied: number;
  /** This table's hands, and the last one's report until the coordinator has taken it. */
  seq: number;
  report: MttReport | null;
  /** A call is owed (a hand to report, a wake-up, a call that failed or whose answer is not kept yet): `unfinishedWork` retries it. */
  due: boolean;
  /** Answered since the last hand: the next deal may go ahead (not while it is the final table waiting for players). */
  ready: boolean;
  hold: boolean;
  /** The final table, its seats drawn. */
  final: boolean;
  /** Tables still open. */
  tables: number;
  /** Players this table let go, and to which table (each is shown their own: the page follows them there). */
  movedTo: Record<string, string>;
}

/** A word for one player about a top-up or rebuy the room carried out on its own. */
export type Notice = { userId: string; code: NoticeCode; amount?: number };

export interface RoomState {
  v: 1;
  seats: (SeatState | null)[];
  buttonSeat: number | null;
  handNumber: number;
  /** `codeHash`: the join code the player held when joining a private table (absent on entries from older builds). */
  waitlist: { userId: string; nickname: string; codeHash?: string | null }[];
  reservation: { userId: string; nickname: string; seatIndex: number; until: number } | null;
  nextHandAt: number | null;
  closing: boolean;
  closed: boolean;
  /** Recent sit/leave request ids (idempotency for client retries). */
  recentReqs: string[];
  /** Last hand whose result was applied to seats and recorded (idempotent finalisation). */
  settledHandId: string | null;
  /**
   * Players of the settled hand whose losing showdown hand stays face down where the rules allow it (HandEngine.handView):
   * everyone dealt in, since auto-muck always applies (a hand settled before then keeps those who had the old setting
   * on). Fixed when it settled, with the record, so the result shown and the hand history agree.
   */
  muck?: { handId: string; ids: string[] } | null;
  /**
   * Cards players chose to show after the settled hand (`show`), by user id and card position. Kept until the next deal
   * and never part of the hand's record or replay.
   */
  shown?: { handId: string; cards: Record<string, number[]> } | null;
  /**
   * The rabbit hunt of the hand before the one on the table (rabbit.ts): what its deck held for the rest of its board,
   * for the players it dealt in, for a short while after the next deal, so a request that the deal overtook is still
   * answered. Read only, like the hunt itself; gone when the next hand settles.
   */
  lastRabbit?: KeptRabbit | null;
  version: number;
  /** Member rooms: since when nobody has been seated (the room closes itself after MEMBER_IDLE_CLOSE_MS). */
  emptySince?: number | null;
  /** When the room closed; its chat is dropped once players can no longer report from it. */
  closedAt?: number | null;
  /** Shorter empty-room timeout for local test runs (never in production). */
  idleCloseMs?: number;
  /**
   * The join code hash (null: public) the waitlist was last checked against. When the table's code or privacy changes,
   * waitlist entries made with another code are dropped. Undefined until a room first loads under this build.
   */
  accessHash?: string | null;
  /**
   * Members an admin disconnected here, with when (pruned after KICK_WINDOW_MS). A connection whose session the api
   * checked before that moment is refused: a handshake already on its way when the admin acted does not get back in.
   */
  kicks?: Record<string, number>;
  /** No bot joins before this (a join failed: the fund or the service's bot count used up, D1 unreachable). */
  botRetryAt?: number | null;
  /** Bot joins that failed in a row, for the back-off. */
  botFails?: number;
  /** The bots' statistics of the members (`oppStats`) were written here: the table's closing deletes them. */
  oppStats?: boolean;
  /**
   * The time bank rules the current (or last) hand was dealt with; null or absent: none. Fixed at the deal, so a policy
   * changed during a hand applies from the next one and never moves a deadline already running.
   */
  bankRules?: TimeBankRules | null;
  /** Time banks of members who gave up their seat here, with when (kept BANK_KEEP_MS): sitting down again brings them back. */
  banks?: Record<string, { ms: number; hands: number; at: number }>;
  /** The current hand's time bank counters, moved into its record when it settles (statistics only). */
  tbCount?: { handId: string; n: Partial<Record<TimeBankMetric, number>> } | null;
  /** The table bots' play since it was last moved into a hand's record (bot-stats.ts; statistics only). */
  botStats?: BotStatsAcc | null;
  /**
   * The Sit & Go this table plays (tournament tables only: tournament.ts, docs/TOURNAMENT.md). Seeded from D1 once; from
   * then on the room's own state leads, and D1 only brings an operator's pause request and an abort.
   */
  tourney?: TourneyState | null;
  /** A multi-table tournament's table: what its coordinator last answered (`mttSync`). */
  mtt?: RoomMtt | null;
}

export function emptyRoom(maxSeats: number): RoomState {
  return {
    v: 1,
    seats: Array.from({ length: maxSeats }, () => null),
    buttonSeat: null,
    handNumber: 0,
    waitlist: [],
    reservation: null,
    nextHandAt: null,
    closing: false,
    closed: false,
    recentReqs: [],
    settledHandId: null,
    version: 0,
  };
}

/** A member's time bank is kept this long after they leave their seat (and for at most this many members per room). */
export const BANK_KEEP_MS = 6 * 60 * 60_000;
export const BANK_KEEP_MAX = 100;

/** The table's settings as last read, kept for a room woken while D1 is slow or away (`keepTable`). */
export interface KeptTable {
  table: Omit<TableRow, 'tournament'>;
  maintenance: Maintenance | null;
}

/** A finished hand kept in room storage until its D1 record is written. */
export interface UnrecordedHand {
  handNumber: number;
  record: HandRecord;
  log: PersistedHand;
  /** Table bots dealt in (absent from hands kept by older builds: none). */
  bots?: number;
  /** The hand's time bank counters, for the day's statistics (absent: none). */
  timeBank?: Partial<Record<TimeBankMetric, number>>;
  /** The bots' play summed up to this hand, per day, for the statistics (absent: none). */
  botStats?: BotStatsFlush[];
  /** A tournament's hand: its tournament and what it was dealt under (absent: a cash hand). */
  tournament?: { id: string; meta: TournamentHandMeta };
  /** D1 has the hand, but not all that is counted from it: which extra write for that comes next, from 1 (absent: not recorded yet). */
  recounts?: number;
}

export class CommandError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** The sign-in a command came on is over: it is not carried out, and its connection ends. */
export class SignedOut extends Error {}
