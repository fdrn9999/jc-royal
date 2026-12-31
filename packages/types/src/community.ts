import { z } from 'zod';
import type { HandNoteDto } from './api';
import type { PublicRole } from './social';
import type { VipColor } from './vip';

export const PostInputSchema = z.object({
  title: z.string().trim().min(2).max(100),
  body: z.string().trim().min(1).max(10_000),
  /** Finished hands the author played, attached for hand review. */
  handIds: z.array(z.string().min(1).max(128)).max(3).default([]),
});
export type PostInput = z.infer<typeof PostInputSchema>;

export const CommentInputSchema = z.object({ body: z.string().trim().min(1).max(1_000) });
export const CommentCreateSchema = CommentInputSchema.extend({ parentId: z.string().min(1).max(64).optional() });

export const MESSAGE_CATEGORIES = ['system', 'event', 'sanction', 'notice', 'admin'] as const;
export type MessageCategory = (typeof MESSAGE_CATEGORIES)[number];

export const MessageSendSchema = z.object({
  userIds: z.array(z.string().min(1).max(64)).min(1).max(500),
  category: z.enum(['event', 'notice', 'admin', 'sanction']),
  title: z.string().trim().min(1).max(100),
  body: z.string().trim().min(1).max(2_000),
});

export interface AuthorDto {
  id: string;
  nickname: string;
  /** As in PublicUserDto. */
  avatarUrl: string | null;
  /** Staff (admin or super admin). Kept for web builds older than `role`. */
  isAdmin: boolean;
  /** Staff only (see PublicRole). */
  role?: PublicRole;
  /** A VIP member's name color (see shownVip). */
  vip?: VipColor;
  /** The author deleted their account: the post stays, shown as "withdrawn member" with no nickname or avatar. */
  withdrawn?: true;
}

export interface PostListItemDto {
  id: string;
  title: string;
  isNotice: boolean;
  author: AuthorDto;
  commentCount: number;
  viewCount: number;
  handCount: number;
  createdAt: number;
  updatedAt: number;
}

/** One pot of a finished hand as it was paid out (main pot first). */
export interface HandPotDto {
  amount: number;
  /** Seats that could win it (contributors who had not folded). */
  eligibleSeats: number[];
  winners: { seatIndex: number; amount: number }[];
  /** Only one player put chips in: an uncalled bet handed back. */
  uncalled: boolean;
}

/** A player of a finished hand. Hole cards, rank and best five only for the viewer and hands shown at showdown. */
export interface HandReplayPlayer {
  seatIndex: number;
  nickname: string;
  /** Staff only (see PublicRole): the member's role now, not when the hand was played. */
  role?: PublicRole;
  /** A table bot (the server played its moves). */
  bot?: true;
  /** A VIP member's name color now (only an active ordinary member's; see shownVip). Looks only. */
  vip?: VipColor;
  holeCards: string[] | null;
  /**
   * Went to the showdown and mucked: the table saw the cards go in face down (the viewer's own still show to them).
   * Absent for every other player, and for hands recorded before mucking existed (all shown down).
   */
  mucked?: true;
  stackStart: number;
  net: number;
  won: number;
  rankClass: string | null;
  bestFive: string[] | null;
}

/** What the step-by-step replay of a finished hand reads. Built only from the stored record of the hand. */
export interface HandReplayFields {
  board: string[];
  potTotal: number;
  smallBlind: number | null;
  bigBlind: number | null;
  maxSeats: number;
  /** Null for hands recorded before the button seat was stored. */
  buttonSeat: number | null;
  /**
   * Main pot first; chips nobody called show as a pot of their own (`uncalled`), also those the engine kept in the pot
   * it paid (a bet everyone folded to). Null for hands recorded before pot payouts were stored.
   */
  pots: HandPotDto[] | null;
  /**
   * Chips nobody called, handed back to the player who put in the most, as the hand's statistics count them. Null when
   * none came back or it isn't known yet; pots and totals are then as stored.
   */
  returned: { seatIndex: number; amount: number } | null;
  actions: { seatIndex: number; stage: string; type: string; amount: number }[];
  /**
   * `'double'` for a hand played under the minimum raise of twice the highest bet (hands dealt from 2026-11-23 until the
   * standard rule came back); absent or null for a hand played under the standard rule. The options a replay reads off
   * the record follow the rule the hand was played under.
   */
  minRaise?: 'double' | null;
}

/** A finished hand as shown in a hand review: board, actions and only the cards the author may show. */
export interface HandReviewDto extends HandReplayFields {
  id: string;
  tableName: string;
  handNumber: number;
  endedAt: number;
  players: (HandReplayPlayer & { isAuthor: boolean })[];
}

/** GET /api/me/hands/:id — a hand the viewer played, with only the cards the viewer may see. */
export interface HandDetailDto extends HandReplayFields {
  id: string;
  tableId: string;
  tableName: string;
  handNumber: number;
  endedAt: number;
  players: (HandReplayPlayer & { userId: string; isYou: boolean })[];
  /** The viewer's own bookmark, tags and memo on the hand (only ever sent to the viewer). */
  note: HandNoteDto;
}

export interface CommentDto {
  id: string;
  /** null for top-level comments; replies reference their top-level comment. */
  parentId: string | null;
  /** Nickname this reply answers (when replying to a reply). */
  replyTo: string | null;
  /** Removed comment kept as a placeholder because it has visible replies. */
  deleted: boolean;
  body: string;
  author: AuthorDto;
  isMine: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PostDetailDto extends PostListItemDto {
  body: string;
  isMine: boolean;
  hands: HandReviewDto[];
  comments: CommentDto[];
}

export interface PostPageDto {
  notices: PostListItemDto[];
  posts: PostListItemDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface MyCommentDto {
  id: string;
  body: string;
  postId: string;
  postTitle: string;
  createdAt: number;
}

export interface MessageDto {
  id: string;
  category: MessageCategory;
  title: string;
  body: string;
  fromAdmin: string | null;
  readAt: number | null;
  createdAt: number;
}
