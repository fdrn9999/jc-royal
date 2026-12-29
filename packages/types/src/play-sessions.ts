import type { Position, PositionStatsDto, StatRatio } from './api';
import type { HudStatsDto } from './players';

/** Sessions a page of GET /api/me/play-sessions holds. */
export const PLAY_SESSIONS_PAGE = 20;
/** The most its `?limit=` gives at once. */
export const PLAY_SESSIONS_MAX = 100;
/** Points at most in a session's curve. */
export const PLAY_SESSION_CURVE_MAX = 200;

/**
 * One stay at a cash table, from the buy-in to the cash-out. The money comes from the seat itself; the hands are the
 * member's recorded hands at that table that started while they were seated, so a hand they folded and stood up from
 * before it ended belongs to it. Tournaments have no sessions: their chips are no part of a member's chips.
 */
export interface PlaySessionDto {
  id: string;
  tableId: string;
  tableName: string;
  startedAt: number;
  /** null while still seated. */
  endedAt: number | null;
  /** Chips brought to the table: the buy-in with every top-up and automatic rebuy. */
  buyIn: number;
  /** Chips taken back to the wallet, and the difference to `buyIn`; null while still seated. */
  cashOut: number | null;
  net: number | null;
  /** Recorded hands. */
  hands: number;
  /** Of them, the ones recorded with their big blind, and what these won in big blinds; null with none. */
  counted: number;
  bbWon: number | null;
  /** The smallest and the largest big blind of those hands (an official table's blinds can be changed); null with none. */
  minBigBlind: number | null;
  maxBigBlind: number | null;
}

export interface PlaySessionListDto {
  /** Newest first; the next page is `?before=` the last one's id. */
  sessions: PlaySessionDto[];
  more: boolean;
}

/** One of the session's hands that moved the most chips. */
export interface PlaySessionHandDto {
  id: string;
  handNumber: number;
  endedAt: number;
  net: number;
  holeCards: string[];
  position: Position | null;
}

export interface PlaySessionReportDto extends PlaySessionDto, Omit<HudStatsDto, 'hands'> {
  /** Chips won or lost over the recorded hands. It is `net` when every hand of a finished session was recorded. */
  handsNet: number;
  /** Hands where the member won part of a pot, over the hands measured. */
  won: StatRatio;
  bb100: number | null;
  positions: PositionStatsDto[];
  /**
   * The chips won or lost up to a hand, in the order they were played: every hand of a short session, evenly spaced
   * ones of a long one (PLAY_SESSION_CURVE_MAX points at most), always with the last.
   */
  curve: { hand: number; endedAt: number; net: number }[];
  /** The hands with the largest wins and losses, the largest first. */
  swings: PlaySessionHandDto[];
}
