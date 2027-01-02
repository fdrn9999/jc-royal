import { z } from 'zod';
import type { PublicRole, PublicUserDto } from './social';
import type { VipColor } from './vip';
import { PushConsentSchema } from './notifications';
import { passwordOk } from './password';
import { BOT_TABLE_STYLES, type BotTableStyle } from './bots';
import { BOT_LEVELS, SUPPORTED_MAX_SEATS, type BotLevel } from './table';
import { BGM_IDS, DEFAULT_BGM } from './bgm';

export const NICKNAME_RE = /^[\p{L}\p{N}_]{2,16}$/u;

export const EmailSchema = z.string().trim().toLowerCase().email().max(254);
export const PasswordSchema = z.string().max(128).refine(passwordOk, 'password must have 8+ characters with a letter, a digit and a symbol');
export const NicknameSchema = z.string().trim().regex(NICKNAME_RE);

export const LocaleSchema = z.enum(['ko', 'en']);
/** Version of the signup privacy notice. Bump it when the notice text changes; each signup stores the version it accepted. */
export const PRIVACY_NOTICE_VERSION = '2027-01-02';

/** Youngest age (full years) allowed to sign up; matches the "14 or older" agreement. */
export const MIN_SIGNUP_AGE = 14;
/** YYYY-MM-DD of a Date in UTC (the API's notion of "today"). */
export const isoDate = (d: Date = new Date()) => d.toISOString().slice(0, 10);
/** Full years between two YYYY-MM-DD dates. */
export function ageOn(birthDate: string, today: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}
/** A YYYY-MM-DD string that names a real calendar day (not Feb 30). */
export const isCalendarDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && isoDate(d) === s;
};
export const BirthDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isCalendarDate, 'not a calendar date')
  // One day of slack for members whose local date is already ahead of UTC.
  .refine((s) => s >= '1900-01-01' && s <= isoDate(new Date(Date.now() + 86_400_000)), 'out of range');

export const RegisterSchema = z.object({
  email: EmailSchema,
  password: PasswordSchema,
  nickname: NicknameSchema,
  birthDate: BirthDateSchema,
  /** Account language: used for mail and system messages, and shown to admins. */
  locale: LocaleSchema.default('ko'),
  /** Required notices, each accepted explicitly. */
  agreements: z.object({ age14: z.literal(true), privacy: z.literal(true) }),
  /** Proof from /email-verification/confirm. Required while sign-up email verification is on. */
  emailVerificationToken: z.string().min(20).max(200).optional(),
  /** A referral code (from the link's `?ref=` or typed); empty is no code. Checked by the server: `referral_invalid`. */
  referralCode: z.string().max(40).optional(),
  /** The two optional push consents (never needed to sign up; night counts only with service). */
  pushConsent: PushConsentSchema.optional(),
});
export const EmailVerificationRequestSchema = z.object({ email: EmailSchema, locale: LocaleSchema.default('ko') });
export const EmailVerificationConfirmSchema = z.object({ email: EmailSchema, code: z.string().regex(/^\d{6}$/) });
export interface SignupOptionsDto {
  /** True when sign-up needs a confirmed email code (mail is configured, or outside production). */
  emailVerification: boolean;
  privacyNoticeVersion: string;
}
export interface EmailVerificationSentDto {
  ok: true;
  expiresInMinutes: number;
  resendAfterSeconds: number;
  /** Outside production only, so the flow works without a mail provider. */
  devCode?: string;
}
export const LoginSchema = z.object({ email: EmailSchema, password: z.string().min(1).max(128), remember: z.boolean().default(false) });
export const UpdateProfileSchema = z.object({
  nickname: NicknameSchema.optional(),
  avatarUrl: z
    .string()
    .url()
    .max(500)
    .refine((u) => u.startsWith('https://'), 'https only')
    .nullable()
    .optional(),
  locale: LocaleSchema.optional(),
});
export const ChangePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: PasswordSchema });
export const ResetRequestSchema = z.object({ email: EmailSchema });
export const ResetConfirmSchema = z.object({ token: z.string().min(20).max(200), newPassword: PasswordSchema });
export const DeleteAccountSchema = z.object({ password: z.string().min(1).max(128) });

/**
 * An official table's table bots: whether they may sit in, how well they play (level) and in what style unless a bot
 * has its own (bot_profiles; 'auto' leaves the style to each bot), how many members must be seated first (minHumans),
 * how many bots at most (max), the player count they fill up to (fillTo), and whether one stands up after the hand for
 * a member waiting for a seat (yieldSeat). Member rooms never have bots.
 */
const BotSettingsShape = {
  botsEnabled: z.boolean().default(false),
  botLevel: z.enum(BOT_LEVELS).default('normal'),
  botStyle: z.enum(BOT_TABLE_STYLES).default('auto'),
  botMinHumans: z.number().int().min(1).max(8).default(1),
  botMax: z.number().int().min(1).max(8).default(1),
  botFillTo: z.number().int().min(2).max(9).default(2),
  botYield: z.boolean().default(true),
};
export type BotSettings = { botsEnabled: boolean; botLevel: BotLevel; botStyle: BotTableStyle; botMinHumans: number; botMax: number; botFillTo: number; botYield: boolean };

/** What makes a table's bot settings unusable at its size (also checked against the stored row on a patch). */
export function botSettingsIssues(b: Pick<BotSettings, 'botMinHumans' | 'botMax' | 'botFillTo'>, maxSeats: number): { message: string; path: string[] }[] {
  const out: { message: string; path: string[] }[] = [];
  if (b.botFillTo > maxSeats) out.push({ message: 'botFillTo must be <= maxSeats', path: ['botFillTo'] });
  if (b.botMax > maxSeats - 1) out.push({ message: 'botMax must leave a seat for a member', path: ['botMax'] });
  if (b.botMinHumans >= b.botFillTo) out.push({ message: 'botMinHumans must be < botFillTo', path: ['botMinHumans'] });
  return out;
}

export const TableInputSchema = z
  .object({
    name: z.string().trim().min(2).max(40),
    maxSeats: z.union(SUPPORTED_MAX_SEATS.map((n) => z.literal(n)) as [z.ZodLiteral<2>, z.ZodLiteral<6>, z.ZodLiteral<9>]),
    smallBlind: z.number().int().min(1).max(1_000_000),
    bigBlind: z.number().int().min(2).max(2_000_000),
    minBuyIn: z.number().int().positive(),
    maxBuyIn: z.number().int().positive(),
    turnSeconds: z.number().int().min(10).max(120).default(20),
    allowSpectators: z.boolean().default(true),
    beginner: z.boolean().default(false),
    isPrivate: z.boolean().default(false),
    joinCode: z.string().trim().min(4).max(32).optional(),
    /** The table's background music: one of the catalogue's ids, never a file or a URL. */
    bgmId: z.enum(BGM_IDS).default(DEFAULT_BGM),
    ...BotSettingsShape,
  })
  .refine((t) => t.bigBlind >= t.smallBlind, { message: 'bigBlind must be >= smallBlind', path: ['bigBlind'] })
  .refine((t) => t.minBuyIn >= t.bigBlind * 10, { message: 'minBuyIn must be >= 10 BB', path: ['minBuyIn'] })
  .refine((t) => t.maxBuyIn >= t.minBuyIn, { message: 'maxBuyIn must be >= minBuyIn', path: ['maxBuyIn'] })
  .refine((t) => !t.isPrivate || !!t.joinCode, { message: 'private tables need a join code', path: ['joinCode'] })
  .superRefine((t, ctx) => botSettingsIssues(t, t.maxSeats).forEach((i) => ctx.addIssue({ code: 'custom', ...i })));
export type TableInput = z.infer<typeof TableInputSchema>;

/** Blinds a member can choose for their own room (small blind is half the big blind). */
export const ROOM_BIG_BLINDS = [10, 20, 50, 100, 200] as const;
/** Rooms a member can have open at once. */
export const MAX_ACTIVE_ROOMS = 2;
/** A member room with nobody seated for this long closes itself. */
export const MEMBER_IDLE_CLOSE_MS = 10 * 60_000;

const RoomCodeSchema = z.string().trim().min(4).max(32);

/** A member's own room. Buy-in limits are in big blinds' worth of chips, within 10–200 BB. */
export const RoomCreateSchema = z
  .object({
    name: z.string().trim().min(2).max(30),
    maxSeats: z.union(SUPPORTED_MAX_SEATS.map((n) => z.literal(n)) as [z.ZodLiteral<2>, z.ZodLiteral<6>, z.ZodLiteral<9>]),
    bigBlind: z.union(ROOM_BIG_BLINDS.map((n) => z.literal(n)) as unknown as [z.ZodLiteral<10>, z.ZodLiteral<20>, ...z.ZodLiteral<number>[]]),
    minBuyIn: z.number().int().positive(),
    maxBuyIn: z.number().int().positive(),
    allowSpectators: z.boolean().default(true),
    isPrivate: z.boolean().default(false),
    joinCode: RoomCodeSchema.optional(),
    /** The room's background music: one of the catalogue's ids, never a file or a URL. */
    bgmId: z.enum(BGM_IDS).default(DEFAULT_BGM),
  })
  .refine((t) => t.minBuyIn >= t.bigBlind * 10, { message: 'minBuyIn must be >= 10 BB', path: ['minBuyIn'] })
  .refine((t) => t.maxBuyIn <= t.bigBlind * 200, { message: 'maxBuyIn must be <= 200 BB', path: ['maxBuyIn'] })
  .refine((t) => t.maxBuyIn >= t.minBuyIn, { message: 'maxBuyIn must be >= minBuyIn', path: ['maxBuyIn'] })
  .refine((t) => !t.isPrivate || !!t.joinCode, { message: 'private rooms need a join code', path: ['joinCode'] });
export type RoomCreate = z.infer<typeof RoomCreateSchema>;

/** What the host can change. Stakes, seats, chips, cards and results are not theirs to change. */
export const RoomPatchSchema = z.object({
  name: z.string().trim().min(2).max(30).optional(),
  allowSpectators: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
  joinCode: RoomCodeSchema.nullable().optional(),
});

/** A private table's join code, exchanged for a short-lived access cookie (the code never goes in a URL). */
export const TableAccessSchema = z.object({ code: z.string().trim().min(1).max(64) });

export const TablePatchSchema = z.object({
  name: z.string().trim().min(2).max(40).optional(),
  smallBlind: z.number().int().min(1).optional(),
  bigBlind: z.number().int().min(2).optional(),
  minBuyIn: z.number().int().positive().optional(),
  maxBuyIn: z.number().int().positive().optional(),
  isPrivate: z.boolean().optional(),
  joinCode: z.string().trim().min(4).max(32).nullable().optional(),
  allowSpectators: z.boolean().optional(),
  beginner: z.boolean().optional(),
  entryBlocked: z.boolean().optional(),
  botsEnabled: z.boolean().optional(),
  botLevel: z.enum(BOT_LEVELS).optional(),
  botStyle: z.enum(BOT_TABLE_STYLES).optional(),
  botMinHumans: BotSettingsShape.botMinHumans.removeDefault().optional(),
  botMax: BotSettingsShape.botMax.removeDefault().optional(),
  botFillTo: BotSettingsShape.botFillTo.removeDefault().optional(),
  botYield: z.boolean().optional(),
  /** The table's updatedAt the change was made from (what the console's table page showed); a table changed since is a table_conflict. */
  ifUpdatedAt: z.number().int().nonnegative().optional(),
});

/** Hands played below which quick play counts a player as a newcomer and prefers beginner tables. */
export const NEWCOMER_HANDS = 50;

/** Quick play: optional table size and big blind (exact matches), and tables to skip after a failed try. */
export const QuickPlaySchema = z.object({
  maxSeats: z.union(SUPPORTED_MAX_SEATS.map((n) => z.literal(n)) as [z.ZodLiteral<2>, z.ZodLiteral<6>, z.ZodLiteral<9>]).optional(),
  bigBlind: z.number().int().min(2).max(2_000_000).optional(),
  exclude: z.array(z.string().min(1).max(64)).max(20).default([]),
});
export type QuickPlayInput = z.input<typeof QuickPlaySchema>;

export const ChipAdjustSchema = z.object({
  amount: z.number().int().refine((n) => n !== 0, 'amount must be non-zero').refine((n) => Math.abs(n) <= 100_000_000),
  memo: z.string().trim().min(2).max(200),
  idempotencyKey: z.string().min(8).max(64),
  /** The transaction this adjustment corrects (a free refill paid by mistake, say), shown with both. */
  refLedgerId: z.string().min(8).max(64).optional(),
});

export type Role = 'user' | 'admin' | 'super_admin';
export type UserStatus = 'active' | 'suspended' | 'deleted';

export interface MeDto {
  id: string;
  email: string;
  nickname: string;
  /** The address I saved, for the form. */
  avatarUrl: string | null;
  /** The path my picture is shown from (avatarPath). Absent from an older API. */
  avatarSrc?: string | null;
  role: Role;
  /** My VIP name color, as other players see it (absent when I am not VIP, or while suspended). */
  vip?: VipColor;
  balance: number;
  locale: 'ko' | 'en';
  createdAt: number;
}

export type RoomType = 'official' | 'member' | 'tournament';

export interface LobbyTableDto {
  id: string;
  name: string;
  roomType: RoomType;
  /** The member who opened a member room. */
  host: { id: string; nickname: string; role?: PublicRole; vip?: VipColor } | null;
  maxSeats: number;
  smallBlind: number;
  bigBlind: number;
  minBuyIn: number;
  maxBuyIn: number;
  isPrivate: boolean;
  allowSpectators: boolean;
  /** Low-stakes table recommended for newcomers. */
  beginner: boolean;
  entryBlocked: boolean;
  /** `closed` from the moment closing begins, while the last hand may still be played. */
  status: 'open' | 'closed';
  /** Its room has finished: the last hand is over and everyone has been paid out. Missing from older servers. */
  over?: boolean;
  /** Live occupancy reported by the table room. */
  seated: number;
  /** Of seated, the table bots. */
  bots: number;
  /** Table bots may sit in while few members play (official tables only): how well they play; null when they may not. */
  botLevel: BotLevel | null;
  playing: boolean;
  waitlist: number;
  spectators: number;
  /**
   * The caller's own place at this table, never anyone else's: `seated` from their buy-in until their cash-out
   * (table_sessions), whatever the table's entry, privacy or spectator settings; `waiting` while it is open and they are
   * on its waitlist, `position` 1 being next, as the table room last mirrored it (seconds old at most). The table room
   * has the last word when they open it. Missing from older servers: read as none.
   */
  myParticipation?: { status: 'seated' } | { status: 'waiting'; position: number } | { status: 'none' };
  /**
   * When the counts (seated through spectators) and the rest of the card were last written: a page that also gets them
   * live (realtime lobby.table.changed and lobby.table.updated) keeps whichever is newer. Missing from older servers.
   */
  liveRev?: number;
  rev?: number;
}

/**
 * The table quick play picked: the table room confirmed a free seat for this player at that moment. Nothing is held
 * or paid yet; the buy-in still goes through the normal seat request. Failures are `no_table` (nothing matches the
 * filters), `insufficient_balance` (details.minBuyIn: the cheapest minimum among matches) or `tables_full`.
 */
export interface QuickPlayDto {
  table: LobbyTableDto;
  seatIndex: number;
}

/**
 * Why a free chip refill would not pay now (GET/POST /api/me/refill): the refill is off or paused, the wait since the
 * last one is not over, wallet and table chips together are not below the line, the account is suspended, or `held`:
 * the chips on a table could not be confirmed (see `RefillHold`) and the claim waits until they can.
 */
export type RefillReason = 'off' | 'paused' | 'cooldown' | 'above' | 'suspended' | 'held';
/** `busy`: chips are moving between wallet and seat; `unreachable`: a table did not answer; `mismatch`: an open seat the table does not have. */
export type RefillHold = 'busy' | 'unreachable' | 'mismatch';
export interface RefillPolicyDto {
  version: number;
  enabled: boolean;
  paused: boolean;
  /** Paid when wallet + table chips are below this. */
  below: number;
  amount: number;
  cooldownMs: number;
}
export interface RefillStatusDto {
  /** Null when no policy was ever set (the refill is off). */
  policy: RefillPolicyDto | null;
  wallet: number;
  /** Chips at tables (open seats' stacks, a hand's bets included); null when not counted or not confirmed. */
  tables: number | null;
  eligible: boolean;
  reason: RefillReason | null;
  hold: RefillHold | null;
  /** When the next refill may be claimed (the wait after the last one), server time. */
  nextAt: number | null;
  last: { at: number; amount: number } | null;
  /** Refills received so far. */
  received: number;
  /** Server time of this answer. */
  now: number;
}
export interface RefillClaimDto {
  amount: number;
  balance: number;
  nextAt: number;
  /** Another request (a second tab, a retry) had already claimed this refill: nothing more was paid. */
  duplicate: boolean;
  status: RefillStatusDto;
}

/** A member's referral code as shared: JC and 5–10 capital letters or digits (the codes made now have 5). */
export const REFERRAL_CODE_RE = /^JC[A-Z0-9]{5,10}$/;
/** A code as typed or pasted, before it is checked: no spaces, capital letters. */
export const normalizeReferralCode = (s: string) => s.replace(/\s+/g, '').toUpperCase();

/**
 * A signup made with a code (apps/api/src/lib/referral.ts). `pending`: not paid yet (the new member's hands, a pause,
 * a suspension); `review`: held for an operator; `settled`: both sides final; `unpaid`: closed without a reward.
 */
export type ReferralStatus = 'pending' | 'review' | 'settled' | 'unpaid';
/** One side's reward: `capped` when the referrer had reached a cap, `skipped` when that member had withdrawn. */
export type ReferralSideStatus = 'pending' | 'paid' | 'capped' | 'skipped' | 'unpaid';
/** Why a referral is waiting or closed without a reward. */
export type ReferralFailure =
  | 'off'
  | 'paused'
  | 'hands'
  | 'email'
  | 'repeat_email'
  | 'burst'
  | 'rejected'
  | 'daily_cap'
  | 'total_cap'
  | 'invitee_deleted'
  | 'invitee_suspended'
  | 'referrer_deleted'
  | 'referrer_suspended';
/** What members are told of the referral policy (the review threshold is not shown). */
export interface ReferralPolicyDto {
  version: number;
  enabled: boolean;
  paused: boolean;
  referrerAmount: number;
  inviteeAmount: number;
  /** Referrer rewards per day (KST) and in total. */
  dailyCap: number;
  totalCap: number;
  /** Hands the new member finishes before either side is paid. */
  minHands: number;
}
/** One side of one referral, as its member sees it. */
export interface ReferralRewardDto {
  status: ReferralStatus;
  side: ReferralSideStatus;
  /** Chips promised to this side when the signup was accepted. */
  amount: number;
  paidAt: number | null;
  failure: ReferralFailure | null;
  /**
   * Hands the new member still has to finish (0 once done), told to the new member only: in the referrer's list it is
   * null, and `failure: 'hands'` says only that the reward waits for them.
   */
  handsLeft: number | null;
  createdAt: number;
}
export interface ReferralInviteeDto extends ReferralRewardDto {
  /** Null once that member has withdrawn. */
  nickname: string | null;
}
/** GET /api/me/referral: the member's code and link, the policy, and what their referrals paid. */
export interface ReferralMeDto {
  code: string;
  link: string;
  policy: ReferralPolicyDto | null;
  counts: { invited: number; paid: number; pending: number; unpaid: number };
  /** Chips received as the referrer, and promised ones not paid yet. */
  earned: number;
  waiting: number;
  /** The member who invited this one, if any, and this member's own reward. */
  invitedBy: (ReferralRewardDto & { nickname: string | null }) | null;
  /** The newest members invited (up to 20). */
  recent: ReferralInviteeDto[];
  /** Chips this request paid to the member (waiting rewards settled as the card opened): the wallet changed. */
  paidNow: number;
  now: number;
}
/** GET /api/auth/referral/:code, for the signup form: whose code it is and what the new member would get now. */
export interface ReferralCodeCheckDto {
  valid: boolean;
  inviter: string | null;
  /** Null when referral rewards are off (the code is still accepted). */
  reward: { amount: number; minHands: number; paused: boolean } | null;
}

export interface LedgerEntryDto {
  id: string;
  type: string;
  amount: number;
  balanceAfter: number;
  tableId: string | null;
  memo: string | null;
  createdAt: number;
}

/** `n` of `of` hands; `of` is 0 while there is nothing to measure. */
export interface StatRatio {
  n: number;
  of: number;
}

/** Table positions, earliest to act preflop first. Heads-up the button posts the small blind and counts as BTN. */
export const POSITIONS = ['EP', 'MP', 'CO', 'BTN', 'SB', 'BB'] as const;
export type Position = (typeof POSITIONS)[number];

export interface PositionStatsDto {
  position: Position;
  hands: number;
  /** Hands at this position entered preflop by choice / raised preflop. */
  vpip: number;
  pfr: number;
  net: number;
  /** Of those hands, the ones with the big blind recorded (see StatsDto.counted), and big blinds won per 100 of them. */
  counted: number;
  bb100: number | null;
}

/**
 * The user's own play statistics, from the hands they were dealt into (watching doesn't count). Figures that need the
 * per-hand statistics columns only count hands whose columns are filled (see packages/db/src/handStats.ts).
 */
export interface StatsDto {
  handsPlayed: number;
  /** Hands where the user won part of a pot: split pots count, getting only uncalled chips back doesn't. */
  handsWon: number;
  /** The period counted: the last 7, 30 or 90 days (cut at the caller's time zone, as the trend), or null for all. */
  days: TrendDays | null;
  /** handsWon over the hands measured, in percent with one decimal; null with no hand to measure. */
  winRate: number | null;
  /** Chips won from pots, without uncalled chips handed back. */
  totalWon: number;
  netChips: number;
  /** Largest pot among hands the user put chips into; uncalled chips handed back are not part of it. */
  largestPot: number;
  /** Average of those pots, rounded; null before any. */
  avgPot: number | null;
  /** Largest profit in one hand (net, i.e. after subtracting the user's own chips); 0 if never ahead. */
  biggestWin: number;
  bestHand: { rankClass: string; cards: string[] } | null;
  /** Put chips in preflop by choice (blinds don't count), over hands dealt. */
  vpip: StatRatio;
  /** Raised preflop (an all-in above the highest bet counts), over hands dealt. */
  pfr: StatRatio;
  /** Of the hands entered preflop by choice, the ones raised. */
  raiseShare: StatRatio;
  /** Went to showdown, over hands that saw the flop. */
  wtsd: StatRatio;
  /** Won part of a pot at showdown, over showdowns. */
  wsd: StatRatio;
  /**
   * The figures below come from the engine's own counting (the one the bots read opponents with) and only from hands
   * recorded since they were added: `counted` is how many of the hands played that is. Each ratio's `of` is the hands
   * where the player had the chance.
   */
  counted: number;
  /** Re-raised an open preflop, over the hands they faced one and could raise. */
  threeBet: StatRatio;
  /** Folded their open to a 3-bet, over the hands they opened and faced one. */
  foldTo3Bet: StatRatio;
  /** Bet the flop as the preflop raiser when first to bet, over the flops where they could. */
  cbet: StatRatio;
  /** Folded to that c-bet, over the c-bets faced. */
  foldToCbet: StatRatio;
  /** Bets and raises after the flop, and calls: the aggression factor is bets / calls. */
  aggression: { bets: number; calls: number };
  /** Big blinds won per 100 hands over the `counted` hands (two decimals); null before any. */
  bb100: number | null;
  /** Every position, in POSITIONS order, zeros included. */
  positions: PositionStatsDto[];
  /**
   * The big blinds of the period's cash hands and how many hands each has, smallest first and whole whatever blind is
   * asked for; `null`, last, for hands from before the blind was recorded. Empty for a tournament scope: its blinds go up
   * as it is played.
   */
  blinds: { bigBlind: number | null; hands: number }[];
  /** What the member can ask for: 'cash', and each kind of tournament they played in while its hands were recorded. */
  scopes: StatsScope[];
}

export const TREND_DAYS = [7, 30, 90] as const;
export type TrendDays = (typeof TREND_DAYS)[number];

/**
 * Which of the member's hands statistics count: cash tables, sit & gos or multi-table tournaments. The chips of a
 * tournament's figures (net, totalWon, the pots) are tournament chips, no part of the wallet.
 */
export const STATS_SCOPES = ['cash', 'sng', 'mtt'] as const;
export type StatsScope = (typeof STATS_SCOPES)[number];

export interface StatsTrendDto {
  days: TrendDays;
  /** Minutes east of UTC the days were cut at. */
  tz: number;
  /** Days with hands, oldest first ('YYYY-MM-DD' in that time zone); days without hands are left out. */
  points: StatsTrendPoint[];
}

/**
 * One day's hands, with the counts behind the ratios of StatsDto (same columns, same rules) so a period's running figures
 * can be drawn without estimating: each `of` is 0 on a day with nothing to measure.
 */
export interface StatsTrendPoint {
  day: string;
  hands: number;
  net: number;
  vpip: StatRatio;
  pfr: StatRatio;
  wtsd: StatRatio;
  wsd: StatRatio;
  /** Hands with the big blind recorded, and big blinds won over them (four decimals). */
  counted: number;
  bbWon: number;
}

export interface HandSummaryDto {
  id: string;
  tableId: string;
  tableName: string;
  handNumber: number;
  endedAt: number;
  board: string[];
  potTotal: number;
  net: number;
  won: number;
  holeCards: string[];
  rankClass: string | null;
  /** The member's seat position, or null where the hand's statistics were not worked out (see handStats.ts). */
  position: Position | null;
  /** The table's big blind now; a tournament hand's is the level's it was dealt at. */
  bigBlind: number;
  /**
   * Set for a tournament's hand: its tournament, format and blind level (from 0). The hand's chips (pot, net, won) are
   * then tournament chips, not the member's own. Absent for a cash hand.
   */
  tournament?: { id: string; format: 'sng' | 'mtt'; level: number };
  /** The member's own note on the hand: never shown to anyone else. */
  bookmarked: boolean;
  tags: HandTag[];
  hasMemo: boolean;
}

/** Tags a member can put on their own hands, in the order of their bits in hand_notes.tags. */
export const HAND_TAGS = ['review', 'bluff', 'hardCall', 'bigPot'] as const;
export type HandTag = (typeof HAND_TAGS)[number];
export const HAND_MEMO_MAX = 500;
export const HAND_RESULTS = ['up', 'down', 'even'] as const;
export type HandResult = (typeof HAND_RESULTS)[number];
/** Pot sizes the hand list can be narrowed to, in big blinds of the table's current blind. */
export const HAND_MIN_POTS = [20, 50, 100] as const;

const epochMs = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/**
 * The filters of GET /api/me/hands (`limit` and `before` are read as before). `beforeId` is the last hand of the
 * previous page, with `before` its end; the date range is [from, to) in ms. Every filter is optional; a value outside
 * its list is refused (400).
 */
export const HandListQuerySchema = z.object({
  beforeId: z.string().min(1).max(128).optional(),
  from: epochMs.optional(),
  to: epochMs.optional(),
  position: z.enum(POSITIONS).optional(),
  result: z.enum(HAND_RESULTS).optional(),
  minPot: z.coerce
    .number()
    .refine((n) => (HAND_MIN_POTS as readonly number[]).includes(n))
    .optional(),
  tag: z.enum(HAND_TAGS).optional(),
  bookmarked: z.literal('1').optional(),
});
export type HandListQuery = z.infer<typeof HandListQuerySchema>;

/** Files of the member's own hands (GET /api/me/hands/export), and the most hands one file holds. */
export const HAND_EXPORT_FORMATS = ['csv', 'json'] as const;
export type HandExportFormat = (typeof HAND_EXPORT_FORMATS)[number];
export const HandExportQuerySchema = HandListQuerySchema.extend({ format: z.enum(HAND_EXPORT_FORMATS), before: epochMs.optional() });
export const HAND_EXPORT_MAX = 2000;

/** One hand of an exported file: the member's own cards, result and notes, and nothing of the other players. */
export interface ExportedHand {
  handId: string;
  /** ISO 8601, UTC. */
  endedAt: string;
  table: string;
  handNumber: number;
  /** The chips of a `sng` or `mtt` hand are that tournament's, not the member's own. */
  game: 'cash' | 'sng' | 'mtt';
  tournamentId: string | null;
  /** The tournament's blind level, from 1; null for a cash hand. */
  level: number | null;
  /** The big blind the hand was played at; null where the hand has no record of it, and then `netBb` is null as well. */
  bigBlind: number | null;
  position: Position | null;
  holeCards: string[];
  board: string[];
  pot: number;
  won: number;
  net: number;
  /** `net` in big blinds, to two decimals. */
  netBb: number | null;
  bestHand: string | null;
  bookmarked: boolean;
  tags: HandTag[];
  memo: string | null;
}

/**
 * GET /api/me/hands/export?format=csv|json, with the filters of the hand list: the newest matching hands as one file.
 * `next` is the `before` and `beforeId` that ask for the hands after this file's last one; null when it holds them all.
 */
export interface HandExportDto {
  filename: string;
  count: number;
  text: string;
  next: { before: number; beforeId: string } | null;
}

export interface HandNoteDto {
  bookmarked: boolean;
  tags: HandTag[];
  memo: string | null;
  /** Memo revision: a memo save names the revision it was written over. 0 before the first memo. */
  rev: number;
  /** null before the member saved anything on the hand. */
  updatedAt: number | null;
}

/**
 * PUT /api/me/hands/:id/note. Only the fields sent change: a tag left out keeps its state. A memo save needs `rev`, the
 * revision it was written over; if the memo changed since (another tab or device), nothing is saved and the answer is
 * 409 note_conflict with the saved note in details. An empty memo removes it.
 */
export const HandNoteInputSchema = z
  .object({
    bookmarked: z.boolean().optional(),
    tags: z.partialRecord(z.enum(HAND_TAGS), z.boolean()).optional(),
    memo: z.string().max(HAND_MEMO_MAX).optional(),
    rev: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((b) => b.bookmarked !== undefined || (b.tags && Object.keys(b.tags).length > 0) || b.memo !== undefined, { message: 'nothing to save' })
  .refine((b) => b.memo === undefined || b.rev !== undefined, { message: 'a memo needs rev', path: ['rev'] });
export type HandNoteInput = z.infer<typeof HandNoteInputSchema>;

/**
 * A member's own notes about other players (docs/SOCIAL.md "플레이어 메모"): a colour, a memo, or both. Only the member who
 * wrote a note ever gets it: it is in no room message, card or console answer.
 */
export const NOTE_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];
export const PLAYER_MEMO_MAX = 500;
/** How many players a member may keep notes about. */
export const PLAYER_NOTES_MAX = 1000;

export interface PlayerNoteDto {
  color: NoteColor | null;
  memo: string | null;
  /** Memo revision: a memo save names the revision it was written over. 0 while no memo was written. */
  rev: number;
  /** null when there is no note. */
  updatedAt: number | null;
}

/** GET /api/me/player-notes/marks: everyone the member has a note about. `color` null: a memo only. */
export interface PlayerMarkDto {
  id: string;
  color: NoteColor | null;
}

/** A page of GET /api/me/player-notes: the player as they are now, with the note. */
export interface PlayerNoteRowDto {
  user: PublicUserDto;
  note: PlayerNoteDto;
}
export interface PlayerNoteListDto {
  notes: PlayerNoteRowDto[];
  /** More follow after the last one (`before` its updatedAt, `beforeId` its player). */
  more: boolean;
}

/** GET /api/me/player-notes: `q` is looked for in the player's name and in the memo. A value outside its list is refused. */
export const PlayerNoteQuerySchema = z.object({
  q: z.string().trim().max(50).optional(),
  color: z.enum(NOTE_COLORS).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: epochMs.optional(),
  beforeId: z.string().min(1).max(128).optional(),
});
export type PlayerNoteQuery = z.infer<typeof PlayerNoteQuerySchema>;

/**
 * PUT /api/me/player-notes/:id. Only the fields sent change; null or an empty text removes one, and a note with neither
 * is deleted. A colour is saved as sent. A memo needs `rev`, the revision it was written over: if the memo changed since
 * (another tab or device), nothing is saved and the answer is 409 note_conflict with the saved note in details.
 */
export const PlayerNoteInputSchema = z
  .object({
    color: z.enum(NOTE_COLORS).nullable().optional(),
    memo: z.string().max(PLAYER_MEMO_MAX).optional(),
    rev: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((b) => b.color !== undefined || b.memo !== undefined, { message: 'nothing to save' })
  .refine((b) => b.memo === undefined || b.rev !== undefined, { message: 'a memo needs rev', path: ['rev'] });
export type PlayerNoteInput = z.infer<typeof PlayerNoteInputSchema>;

export type ApiError = { error: { code: string; message: string; details?: unknown } };
