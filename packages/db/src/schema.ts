import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(unixepoch('subsec') * 1000)`;

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    nickname: text('nickname').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ['user', 'admin', 'super_admin'] }).notNull().default('user'),
    status: text('status', { enum: ['active', 'suspended', 'deleted'] }).notNull().default('active'),
    /** Wallet balance in virtual chips. Only changed together with a chip_ledger row. */
    balance: integer('balance').notNull().default(0),
    avatarUrl: text('avatar_url'),
    locale: text('locale', { enum: ['ko', 'en'] }).notNull().default('ko'),
    /** YYYY-MM-DD given at signup. Null for accounts created before it was collected. */
    birthDate: text('birth_date'),
    /** When the signup email code was confirmed. Null when verification was off or for older accounts. */
    emailVerifiedAt: integer('email_verified_at'),
    suspendedReason: text('suspended_reason'),
    /** Privacy notice version accepted at signup and when. Null for accounts created before consent was recorded. */
    privacyConsentVersion: text('privacy_consent_version'),
    privacyConsentAt: integer('privacy_consent_at'),
    /** Who may send this member friend requests. */
    friendRequests: text('friend_requests', { enum: ['everyone', 'nobody'] }).notNull().default('everyone'),
    /** Whether unread 1:1 messages count toward the header badge. */
    dmNotifications: integer('dm_notifications', { mode: 'boolean' }).notNull().default(true),
    /**
     * What other members see of this member (docs/SOCIAL.md): achievements on the card, statistics on the card (off
     * until turned on), friends told when this member sits at a public table, a place on the season leaderboard.
     */
    showAchievements: integer('show_achievements', { mode: 'boolean' }).notNull().default(true),
    showStats: integer('show_stats', { mode: 'boolean' }).notNull().default(false),
    shareTable: integer('share_table', { mode: 'boolean' }).notNull().default(true),
    showRanking: integer('show_ranking', { mode: 'boolean' }).notNull().default(true),
    /** Last member sign-in (signup or login), kept after the session itself ends. Null before it was recorded. */
    lastLoginAt: integer('last_login_at'),
    /**
     * A table bot's account (apps/game-worker/src/bots.ts): it cannot sign in, never appears among members, and its
     * chips come from the bot fund (chip_ledger type bot_fund), never from the signup grant.
     */
    isBot: integer('is_bot', { mode: 'boolean' }).notNull().default(false),
    /**
     * How the member shows to friends (packages/types/src/presence.ts): auto (online, away after a while without
     * activity), away (never online), invisible (always offline). Written only when the member changes it.
     */
    presenceMode: text('presence_mode', { enum: ['auto', 'away', 'invisible'] }).notNull().default('auto'),
    /**
     * When the member was last confirmed online with friends able to see it (docs/PRESENCE.md): one value overwritten
     * at most every PRESENCE_STAMP_MS while online and as a page closes, never a log. Not moved while shown as offline
     * (invisible), shown only to accepted friends, cleared on withdrawal. Null: never recorded.
     */
    lastOnlineAt: integer('last_online_at'),
    /**
     * VIP (packages/types/src/vip.ts): the name color an administrator chose, a VIP_COLORS key; null for a member who
     * is not VIP. A look only: no game, chip or permission code reads it. Changed only by PATCH /api/admin/users/:id/vip,
     * which raises vip_version each time (a second administrator's stale change is refused) and audits it.
     */
    vipColor: text('vip_color'),
    vipVersion: integer('vip_version').notNull().default(0),
    vipChangedAt: integer('vip_changed_at'),
    vipChangedBy: text('vip_changed_by'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('users_email_uq').on(t.email),
    uniqueIndex('users_nickname_uq').on(sql`lower(${t.nickname})`),
    // Administrators only (the people a report can be assigned to), without reading every member.
    index('users_staff_idx').on(t.role, t.status).where(sql`role != 'user'`),
    // Bot accounts only, for a room picking an idle one.
    index('users_bot_idx').on(t.status).where(sql`is_bot = 1`),
    // VIP members only, for the console's VIP filter.
    index('users_vip_idx').on(t.status).where(sql`vip_color IS NOT NULL`),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id),
    /** SHA-256 of the cookie token; the raw token is never stored. */
    tokenHash: text('token_hash').notNull(),
    kind: text('kind', { enum: ['user', 'admin'] }).notNull(),
    /** Admin sessions: last password re-confirmation, required for sensitive actions. */
    reauthAt: integer('reauth_at'),
    createdAt: integer('created_at').notNull().default(now),
    lastSeenAt: integer('last_seen_at').notNull().default(now),
    expiresAt: integer('expires_at').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    /** "자동 로그인": a 30-day cookie and session. Off: the cookie ends with the browser, the session after a day idle. */
    remember: integer('remember', { mode: 'boolean' }).notNull().default(true),
  },
  (t) => [uniqueIndex('sessions_token_uq').on(t.tokenHash), index('sessions_user_idx').on(t.userId)],
);

export const passwordResets = sqliteTable('password_resets', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id),
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
  createdAt: integer('created_at').notNull().default(now),
});

/**
 * Sign-up email codes, one row per address (a new request replaces the old one).
 * Rows are deleted on sign-up and swept a day after they expire.
 */
export const emailVerifications = sqliteTable('email_verifications', {
  email: text('email').primaryKey(),
  /** SHA-256 of `${email}:${code}`. */
  codeHash: text('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: integer('expires_at').notNull(),
  /** Set once the code is confirmed: SHA-256 of the one-time proof that /register consumes. */
  proofHash: text('proof_hash'),
  verifiedAt: integer('verified_at'),
  createdAt: integer('created_at').notNull().default(now),
});

export const chipLedger = sqliteTable(
  'chip_ledger',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id),
    type: text('type', {
      enum: ['signup_grant', 'buy_in', 'top_up', 'cash_out', 'admin_adjust', 'reconcile', 'free_refill', 'bot_fund', 'referral'],
    }).notNull(),
    /** Signed delta applied to users.balance. */
    amount: integer('amount').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    tableId: text('table_id'),
    refId: text('ref_id'),
    /** Unique per logical operation; makes grants/buy-ins/cash-outs idempotent. */
    idempotencyKey: text('idempotency_key').notNull(),
    actorId: text('actor_id'),
    memo: text('memo'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('ledger_idem_uq').on(t.idempotencyKey), index('ledger_user_idx').on(t.userId, t.createdAt)],
);

export const tables = sqliteTable(
  'tables',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    maxSeats: integer('max_seats').notNull(),
    smallBlind: integer('small_blind').notNull(),
    bigBlind: integer('big_blind').notNull(),
    minBuyIn: integer('min_buy_in').notNull(),
    maxBuyIn: integer('max_buy_in').notNull(),
    turnSeconds: integer('turn_seconds').notNull().default(20),
    /** The table's background music: one of BGM_IDS (packages/types bgm.ts). Read through bgmOf, so an unknown id plays the default. */
    bgmId: text('bgm_id').notNull().default('black-table-rhythm'),
    isPrivate: integer('is_private', { mode: 'boolean' }).notNull().default(false),
    joinCodeHash: text('join_code_hash'),
    allowSpectators: integer('allow_spectators', { mode: 'boolean' }).notNull().default(true),
    /** Shown in the lobby with an "입문 테이블" tag (low stakes for newcomers). */
    beginner: integer('beginner', { mode: 'boolean' }).notNull().default(false),
    entryBlocked: integer('entry_blocked', { mode: 'boolean' }).notNull().default(false),
    /** Emergency control: no new hand starts (the one running finishes normally) until an admin resumes the table. */
    handsPaused: integer('hands_paused', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: ['open', 'closing', 'closed'] }).notNull().default('open'),
    /** Live occupancy mirrored by the table room (informational, for lobby/admin). */
    liveSeated: integer('live_seated').notNull().default(0),
    livePlaying: integer('live_playing', { mode: 'boolean' }).notNull().default(false),
    liveWaitlist: integer('live_waitlist').notNull().default(0),
    liveSpectators: integer('live_spectators').notNull().default(0),
    liveConnections: integer('live_connections').notNull().default(0),
    /** Of live_seated, the table bots. */
    liveBots: integer('live_bots').notNull().default(0),
    /**
     * The waitlist's member ids in order, as a JSON array (null: the room has not written it yet). Read only for the
     * caller's own place (routes/tables.ts), never sent to anyone as it is.
     */
    liveWaitlistUsers: text('live_waitlist_users'),
    handsPlayed: integer('hands_played').notNull().default(0),
    lastIssue: text('last_issue'),
    liveUpdatedAt: integer('live_updated_at'),
    createdBy: text('created_by').references(() => users.id),
    /**
     * 'official' tables are opened by admins. A 'member' room is opened by a member (createdBy, the host), who can
     * rename it, change spectating and the join code, and close it; never touch chips, cards or results. A 'tournament'
     * table is opened by a tournament's start (tournaments.table_id) and plays tournament chips only (docs/TOURNAMENT.md).
     */
    roomType: text('room_type', { enum: ['official', 'member', 'tournament'] }).notNull().default('official'),
    /** A multi-table tournament's table: the tournament (a Sit & Go's table is named by tournaments.table_id instead). */
    tournamentId: text('tournament_id'),
    /**
     * Table bots (official tables only, and only while the bot policy is on): once ot_min_humans members sit, bots
     * of ot_level join one at a time until ot_fill_to players sit, never more than ot_max bots. With
     * ot_yield a bot leaves after its hand for each member waiting for a seat.
     */
    botsEnabled: integer('bots_enabled', { mode: 'boolean' }).notNull().default(false),
    botLevel: text('bot_level', { enum: ['easy', 'normal', 'hard', 'expert'] }).notNull().default('normal'),
    /** The bots' style here; 'auto' leaves it to each bot account (styleFor). A bot's own setting wins (bot_profiles). */
    botStyle: text('bot_style', { enum: ['auto', 'balanced', 'tag', 'lag', 'tight-passive', 'loose-passive', 'casual'] }).notNull().default('auto'),
    botMinHumans: integer('bot_min_humans').notNull().default(1),
    botMax: integer('bot_max').notNull().default(1),
    botFillTo: integer('bot_fill_to').notNull().default(2),
    botYield: integer('bot_yield', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [
    index('tables_status_idx').on(t.status),
    index('tables_creator_idx').on(t.createdBy, t.status),
    index('tables_tournament_idx').on(t.tournamentId).where(sql`tournament_id IS NOT NULL`),
  ],
);

/** One row per buy-in → cash-out cycle of a user at a table. */
export const tableSessions = sqliteTable(
  'table_sessions',
  {
    id: text('id').primaryKey(),
    tableId: text('table_id').notNull().references(() => tables.id),
    userId: text('user_id').notNull().references(() => users.id),
    seatIndex: integer('seat_index').notNull(),
    buyIn: integer('buy_in').notNull(),
    cashOut: integer('cash_out'),
    status: text('status', { enum: ['seated', 'closed'] }).notNull().default('seated'),
    createdAt: integer('created_at').notNull().default(now),
    closedAt: integer('closed_at'),
  },
  (t) => [
    // A user can only hold one open seat per table at a time.
    uniqueIndex('tsess_open_user_uq').on(t.tableId, t.userId).where(sql`status = 'seated'`),
    index('tsess_user_idx').on(t.userId),
    // A user's open seats (the lobby, refills, bot recruiting): only open seats, so the lookup does not read every seat
    // the user ever closed, which only grows (docs/LOAD_TEST.md §7).
    index('tsess_seated_user_idx').on(t.userId).where(sql`status = 'seated'`),
    // Seats closed in a period, for the daily statistics (only closed seats, which have a closing time).
    index('tsess_closed_idx').on(t.closedAt).where(sql`closed_at IS NOT NULL`),
  ],
);

export const hands = sqliteTable(
  'hands',
  {
    id: text('id').primaryKey(),
    tableId: text('table_id').notNull().references(() => tables.id),
    handNumber: integer('hand_number').notNull(),
    startedAt: integer('started_at').notNull(),
    endedAt: integer('ended_at').notNull(),
    board: text('board').notNull(),
    potTotal: integer('pot_total').notNull(),
    engineVersion: text('engine_version').notNull(),
    /** Full engine event log incl. hole cards. Restricted: audit only, finished hands only. */
    eventLog: text('event_log').notNull(),
    /** Table bots dealt in, so statistics can keep hands with bots apart from hands among members only. */
    bots: integer('bots').notNull().default(0),
    /**
     * A tournament's hand (docs/TOURNAMENT.md "대회 핸드 기록"): the tournament, and what the hand was dealt under as
     * JSON (format, level, blinds, the tournament's hand number, players left). NULL for a cash table's hand. Its
     * stacks and nets are tournament chips: never wallet chips, never in the chip ledger.
     */
    tournamentId: text('tournament_id'),
    tournament: text('tournament'),
  },
  (t) => [index('hands_table_idx').on(t.tableId, t.endedAt)],
);

export const handPlayers = sqliteTable(
  'hand_players',
  {
    handId: text('hand_id').notNull().references(() => hands.id),
    userId: text('user_id').notNull().references(() => users.id),
    seatIndex: integer('seat_index').notNull(),
    holeCards: text('hole_cards').notNull(),
    stackStart: integer('stack_start').notNull(),
    stackEnd: integer('stack_end').notNull(),
    net: integer('net').notNull(),
    won: integer('won').notNull(),
    rankClass: text('rank_class'),
    rankValue: integer('rank_value'),
    bestFive: text('best_five'),
    wentToShowdown: integer('went_to_showdown', { mode: 'boolean' }).notNull(),
    endedAt: integer('ended_at').notNull(),
    // Statistics derived from the hand's public action log by HAND_STATS_SQL (see handStats.ts). NULL until it ran;
    // vpip/pfr/saw_flop/position stay NULL when the log can't be read.
    position: text('position'),
    vpip: integer('vpip', { mode: 'boolean' }),
    pfr: integer('pfr', { mode: 'boolean' }),
    sawFlop: integer('saw_flop', { mode: 'boolean' }),
    /** Chips won from the pot, without the player's own uncalled chips handed back. */
    potWon: integer('pot_won'),
    /**
     * The hole cards were face up for the table at showdown; false for a mucked losing hand. NULL on rows recorded
     * before the column existed, which read as `went_to_showdown` (nobody could muck then).
     */
    shown: integer('shown', { mode: 'boolean' }),
    // More statistics, counted by the game worker after it records the hand with the engine's `handCounters` (the one
    // the bots read their opponents with), from the hand's public actions only. NULL on rows recorded before migration
    // 0040 or when the step failed: such rows are in no sample. The four flags are NULL as well when the player had no
    // chance at it in the hand (no open to 3-bet, no 3-bet against their open, not the flop's first bettor after
    // raising preflop, no c-bet to answer), 1 when they took it, 0 when not.
    threeBet: integer('three_bet'),
    foldTo3Bet: integer('fold_3bet'),
    cbet: integer('cbet'),
    foldToCbet: integer('fold_cbet'),
    /** Bets and raises, and calls, after the flop (aggression factor). */
    postBets: integer('post_bets'),
    postCalls: integer('post_calls'),
    /** The hand's big blind, for BB/100; set together with the counts above, so it marks a row as counted. */
    bigBlind: integer('big_blind'),
    /** The hand's tournament (hands.tournament_id), NULL for a cash hand: what keeps tournament chips out of cash figures. */
    tournamentId: text('tournament_id'),
  },
  (t) => [
    primaryKey({ columns: [t.handId, t.userId] }),
    index('hp_user_idx').on(t.userId, t.endedAt),
    // Rows HAND_STATS_SQL still has to fill.
    index('hp_stats_todo_idx').on(t.handId).where(sql`pot_won IS NULL`),
  ],
);

/**
 * A member's own bookmark, tags and memo on a hand they were dealt into (apps/api/src/lib/handNotes.ts). Only the
 * member reads or writes it: no admin route returns it, and audit and logs carry ids and error codes, never the memo or
 * the tags. A row that is emptied stays (so `rev` keeps counting); it is removed when the member withdraws.
 */
export const handNotes = sqliteTable(
  'hand_notes',
  {
    userId: text('user_id').notNull(),
    handId: text('hand_id').notNull(),
    /** The hand's end, copied from hand_players so lists of bookmarked or tagged hands read in order from this table. */
    endedAt: integer('ended_at').notNull(),
    bookmarked: integer('bookmarked', { mode: 'boolean' }).notNull().default(false),
    /** HAND_TAGS as bits: review 1, bluff 2, hard call 4, big pot 8. */
    tags: integer('tags').notNull().default(0),
    memo: text('memo'),
    /** Memo revision, raised on every memo change; a memo save names the revision it started from. */
    rev: integer('rev').notNull().default(0),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.handId] }), index('hand_notes_user_idx').on(t.userId, t.endedAt)],
);

/**
 * A member's own note about another player (apps/api/src/lib/playerNotes.ts): a colour, a memo, or both. Only its writer
 * reads it. The row is deleted when both are empty, and with either account's withdrawal.
 */
export const playerNotes = sqliteTable(
  'player_notes',
  {
    userId: text('user_id').notNull(),
    subjectId: text('subject_id').notNull(),
    /** One of NOTE_COLORS. */
    color: text('color'),
    memo: text('memo'),
    /** Memo revision, 0 until a memo is written. Drawn at random, so one written after a deletion never repeats it. */
    rev: integer('rev').notNull().default(0),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.subjectId] }),
    index('player_notes_user_idx').on(t.userId, t.updatedAt),
    index('player_notes_subject_idx').on(t.subjectId),
  ],
);

/**
 * A member's account settings (apps/api/src/lib/settings.ts): the table look and aids and the favourite tables, the
 * same on every device. Each value carries when it was changed (by the server's clock) and the revision that changed
 * it, so the newest change wins one setting or table at a time. An administrator may reset it (never edit it): the
 * values before are kept in `prev` for SETTINGS_RESTORE_MS, and `epoch` tells devices to drop what they had not saved.
 * Removed when the member withdraws.
 */
export const userSettings = sqliteTable('user_settings', {
  userId: text('user_id').primaryKey(),
  /** {setting: [value, changedAt, rev]}: only settings the account has a value for. */
  prefs: text('prefs').notNull().default('{}'),
  /** {tableId: [1 on | 0 off, changedAt, rev]}: tables taken off stay a while, so an older device can't add them back. */
  fav: text('fav').notNull().default('{}'),
  rev: integer('rev').notNull().default(0),
  epoch: integer('epoch').notNull().default(0),
  schemaVersion: integer('schema_version').notNull().default(1),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
  /** The member's devices last loaded or saved them (written at most every SETTINGS_SYNC_MARK_MS). */
  syncedAt: integer('synced_at'),
  resetAt: integer('reset_at'),
  resetBy: text('reset_by'),
  /** The revision the reset made: it can be undone only while `rev` is still this. */
  resetRev: integer('reset_rev'),
  /** {prefs, fav} before the reset, until it is undone or the member changes something. */
  prev: text('prev'),
  /** When the last reset was undone (null while it stands). */
  restoredAt: integer('restored_at'),
});

export const adminAuditLog = sqliteTable(
  'admin_audit_log',
  {
    id: text('id').primaryKey(),
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    detail: text('detail'),
    ip: text('ip'),
    createdAt: integer('created_at').notNull().default(now),
    /** 'failed': an attempt the API refused or that broke off (the action names it, e.g. `user.suspend.failed`). */
    outcome: text('outcome', { enum: ['ok', 'failed'] }).notNull().default('ok'),
  },
  (t) => [
    index('audit_created_idx').on(t.createdAt),
    // A member's (or table's) action history on its detail page.
    index('audit_target_idx').on(t.targetType, t.targetId, t.createdAt),
    // The audit log page: one administrator's actions, one kind of action, failed attempts.
    index('audit_actor_idx').on(t.actorId, t.createdAt),
    index('audit_action_idx').on(t.action, t.createdAt),
    index('audit_failed_idx').on(t.createdAt).where(sql`outcome = 'failed'`),
  ],
);

/**
 * What one plain administrator may use (apps/api/src/lib/permissions.ts GRANTS), set by a super admin. A feature not in
 * the list is off, and an administrator without a row has none: a new administrator starts with nothing. Super admins
 * hold every feature and need no row. `version` counts the saves, so two super admins editing at once are told of the
 * conflict. Removed when the account's role changes.
 */
export const adminPermissions = sqliteTable('admin_permissions', {
  userId: text('user_id').primaryKey(),
  /** JSON array of the features that are on. */
  grants: text('grants').notNull().default('[]'),
  version: integer('version').notNull().default(1),
  updatedBy: text('updated_by'),
  updatedAt: integer('updated_at').notNull().default(now),
});

/**
 * Internal notes administrators leave on a member for handover (why a sanction was given, what to watch). Never shown
 * to the member. Not a place for personal data: the API refuses e-mail addresses and phone or ID numbers. Deleted with
 * the account, and by their author or a super admin (the audit log keeps who deleted which note, not its text).
 */
export const adminNotes = sqliteTable(
  'admin_notes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id),
    authorId: text('author_id').notNull(),
    body: text('body').notNull(),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('admin_notes_user_idx').on(t.userId, t.createdAt)],
);

export const reconciliationEvents = sqliteTable('reconciliation_events', {
  id: text('id').primaryKey(),
  scope: text('scope', { enum: ['user_ledger', 'table'] }).notNull(),
  subjectId: text('subject_id').notNull(),
  expected: integer('expected').notNull(),
  actual: integer('actual').notNull(),
  detail: text('detail'),
  resolvedBy: text('resolved_by'),
  resolvedAt: integer('resolved_at'),
  /**
   * How it was resolved: 'note' acknowledged with a note only (the mismatch stays, and is not reopened while the
   * difference is the same), 'record' the difference written to the ledger as it is, 'revert' the wallet put back to
   * the ledger. NULL on events resolved before the column existed, which were notes.
   */
  resolution: text('resolution', { enum: ['note', 'record', 'revert'] }),
  createdAt: integer('created_at').notNull().default(now),
});

/** Fixed-window rate limit counters. */
export const rateLimits = sqliteTable('rate_limits', {
  key: text('key').primaryKey(),
  windowStart: integer('window_start').notNull(),
  count: integer('count').notNull(),
});


// ------------------------------------------------------------------ community

/** Board posts. Notices (is_notice) are written by admins and pinned above regular posts. */
export const posts = sqliteTable(
  'posts',
  {
    id: text('id').primaryKey(),
    authorId: text('author_id').notNull().references(() => users.id),
    title: text('title').notNull(),
    body: text('body').notNull(),
    isNotice: integer('is_notice', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: ['visible', 'hidden', 'deleted'] }).notNull().default('visible'),
    commentCount: integer('comment_count').notNull().default(0),
    viewCount: integer('view_count').notNull().default(0),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [index('posts_list_idx').on(t.status, t.isNotice, t.createdAt), index('posts_author_idx').on(t.authorId, t.createdAt)],
);

/** Hands attached to a post for hand review (author must have played them). */
export const postHands = sqliteTable(
  'post_hands',
  {
    postId: text('post_id').notNull().references(() => posts.id),
    handId: text('hand_id').notNull().references(() => hands.id),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.postId, t.handId] })],
);

export const comments = sqliteTable(
  'comments',
  {
    id: text('id').primaryKey(),
    postId: text('post_id').notNull().references(() => posts.id),
    authorId: text('author_id').notNull().references(() => users.id),
    /** Replies point at a top-level comment (two-level threads). */
    parentId: text('parent_id'),
    /** For replies to a reply: whom it answers (shown as @nickname). */
    replyToUserId: text('reply_to_user_id'),
    body: text('body').notNull(),
    status: text('status', { enum: ['visible', 'hidden', 'deleted'] }).notNull().default('visible'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [index('comments_post_idx').on(t.postId, t.createdAt), index('comments_author_idx').on(t.authorId, t.createdAt)],
);

/** One-way messages from administrators / the system to a user. */
export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id),
    category: text('category', { enum: ['system', 'event', 'sanction', 'notice', 'admin'] }).notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** Admin who sent it; null for automatic system messages. */
    senderId: text('sender_id'),
    /** Groups one manual send to several recipients. */
    batchId: text('batch_id'),
    readAt: integer('read_at'),
    deletedAt: integer('deleted_at'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('messages_user_idx').on(t.userId, t.createdAt), index('messages_batch_idx').on(t.batchId)],
);

/** Academy learning progress (client-side model, versioned JSON). One row per user. */
export const academyProgress = sqliteTable('academy_progress', {
  userId: text('user_id').primaryKey().references(() => users.id),
  data: text('data').notNull(),
  version: integer('version').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * Advanced GTO Academy progress, kept apart from the beginner course's row: an older client reading academy_progress
 * would drop fields it does not know, so the two never share one JSON. Same shape and rules (versioned client JSON,
 * last write wins by updated_at); no badges, chips or ledger.
 */
export const academyGtoProgress = sqliteTable('academy_gto_progress', {
  userId: text('user_id').primaryKey().references(() => users.id),
  data: text('data').notNull(),
  version: integer('version').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** Cosmetic achievements. Never linked to chips or the ledger. */
export const userBadges = sqliteTable(
  'user_badges',
  {
    userId: text('user_id').notNull().references(() => users.id),
    badge: text('badge').notNull(),
    awardedAt: integer('awarded_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.badge] })],
);

/**
 * Challenges completed (CHALLENGES in @jc/types, packages/db/src/challengesSql.ts): one row per member, code and period
 * (a Korean day or week number), written by the server from what it recorded and never from anything a client says.
 * Apart from user_badges: an achievement is once for good, a challenge every period. `points` is what the challenge
 * gave then, a progress figure that never touches chips or the ledger.
 */
export const challengeCompletions = sqliteTable(
  'challenge_completions',
  {
    userId: text('user_id').notNull().references(() => users.id),
    code: text('code').notNull(),
    period: integer('period').notNull(),
    points: integer('points').notNull(),
    completedAt: integer('completed_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.code, t.period] })],
);

/** Anonymous aggregate counters for Academy content (no user id is stored). */
export const academyStats = sqliteTable(
  'academy_stats',
  {
    kind: text('kind', { enum: ['lesson', 'question', 'scenario'] }).notNull(),
    itemId: text('item_id').notNull(),
    starts: integer('starts').notNull().default(0),
    completes: integer('completes').notNull().default(0),
    correct: integer('correct').notNull().default(0),
    wrong: integer('wrong').notNull().default(0),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.kind, t.itemId] })],
);

// ------------------------------------------------------------------ social

/**
 * Friend links, one row per pair with user_a < user_b. A row is a pending request
 * until the other side accepts; declining, cancelling and unfriending delete it.
 */
export const friendships = sqliteTable(
  'friendships',
  {
    userA: text('user_a').notNull().references(() => users.id),
    userB: text('user_b').notNull().references(() => users.id),
    requesterId: text('requester_id').notNull(),
    status: text('status', { enum: ['pending', 'accepted'] }).notNull().default('pending'),
    createdAt: integer('created_at').notNull().default(now),
    acceptedAt: integer('accepted_at'),
  },
  (t) => [primaryKey({ columns: [t.userA, t.userB] }), index('friendships_b_idx').on(t.userB)],
);

/**
 * A member's personal block list. Blocking removes the friendship or pending requests between the two and stops
 * new requests and 1:1 messages both ways. It is private to the blocker and is not an admin sanction.
 */
export const userBlocks = sqliteTable(
  'user_blocks',
  {
    blockerId: text('blocker_id').notNull().references(() => users.id),
    blockedId: text('blocked_id').notNull().references(() => users.id),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), index('user_blocks_blocked_idx').on(t.blockedId)],
);

/** 1:1 messages between friends. pair_key is the two user ids sorted and joined with ':'. */
export const directMessages = sqliteTable(
  'direct_messages',
  {
    id: text('id').primaryKey(),
    pairKey: text('pair_key').notNull(),
    senderId: text('sender_id').notNull().references(() => users.id),
    recipientId: text('recipient_id').notNull().references(() => users.id),
    /** For an invite, the table's name when it was sent. */
    body: text('body').notNull(),
    /** 'invite' asks the friend to play at tableId. */
    kind: text('kind', { enum: ['text', 'invite'] }).notNull().default('text'),
    tableId: text('table_id').references(() => tables.id),
    readAt: integer('read_at'),
    createdAt: integer('created_at').notNull().default(now),
    /**
     * Position in the conversation (1, 2, 3, …), given out in the statement that saves the message, so it follows the
     * order messages were saved even where createdAt (the worker's clock) ties or runs backwards. Clients page and
     * poll by it.
     */
    seq: integer('seq').notNull().default(0),
  },
  (t) => [
    index('dm_pair_idx').on(t.pairKey, t.createdAt),
    uniqueIndex('dm_pair_seq_uq').on(t.pairKey, t.seq),
    index('dm_unread_idx').on(t.recipientId, t.readAt),
  ],
);

/** Reports of board content, of a player at a table, or of a 1:1 message, reviewed by admins. */
export const reports = sqliteTable(
  'reports',
  {
    id: text('id').primaryKey(),
    reporterId: text('reporter_id').notNull().references(() => users.id),
    targetType: text('target_type', { enum: ['post', 'comment', 'player', 'dm'] }).notNull(),
    /** Post, comment or 1:1 message id; the user id for player reports. */
    targetId: text('target_id').notNull(),
    /** Author of the content, or the reported player. */
    targetUserId: text('target_user_id').notNull().references(() => users.id),
    reason: text('reason', { enum: ['spam', 'abuse', 'inappropriate', 'cheating', 'other'] }).notNull(),
    detail: text('detail'),
    /** Evidence captured by the server at report time (content snapshot, table chat, hand), JSON. */
    context: text('context'),
    status: text('status', { enum: ['open', 'resolved', 'dismissed'] }).notNull().default('open'),
    handledBy: text('handled_by'),
    handledAt: integer('handled_at'),
    note: text('note'),
    createdAt: integer('created_at').notNull().default(now),
    /** Staff rating while working the report; null = not rated yet. */
    severity: text('severity', { enum: ['low', 'medium', 'high', 'critical'] }),
    /** The administrator working on it, and since when. */
    assigneeId: text('assignee_id'),
    assignedAt: integer('assigned_at'),
    /** Set when closed: whether the reporter and the reported member were sent the outcome (null on older reports). */
    noticeReporter: integer('notice_reporter', { mode: 'boolean' }),
    noticeTarget: integer('notice_target', { mode: 'boolean' }),
  },
  (t) => [
    index('reports_status_idx').on(t.status, t.createdAt),
    index('reports_target_user_idx').on(t.targetUserId, t.createdAt),
    // What a member has reported, on their admin detail page.
    index('reports_reporter_idx').on(t.reporterId, t.createdAt),
    // One open report per reporter and target; a new one is possible after review.
    uniqueIndex('reports_open_uq').on(t.reporterId, t.targetType, t.targetId).where(sql`status = 'open'`),
    // "Mine" and "unassigned" in the queue.
    index('reports_assignee_idx').on(t.assigneeId, t.status),
    // Statistics by period.
    index('reports_created_idx').on(t.createdAt),
  ],
);

/**
 * What happened to a report, in order: notes administrators leave while working it, and every change of severity,
 * assignee and status, and a sanction given from it. Kept with the report (reports survive account deletion,
 * pseudonymous). Notes are not a place for personal data: the API refuses e-mail addresses and phone or ID numbers.
 */
export const reportEvents = sqliteTable(
  'report_events',
  {
    id: text('id').primaryKey(),
    reportId: text('report_id').notNull().references(() => reports.id),
    actorId: text('actor_id').notNull(),
    kind: text('kind', { enum: ['note', 'severity', 'assign', 'status', 'sanction'] }).notNull(),
    /** Before and after: a severity, an administrator id, a status, or the sanction's audit action. */
    fromValue: text('from_value'),
    toValue: text('to_value'),
    /** The note, the decision note, or the sanction's reason. */
    body: text('body'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('report_events_report_idx').on(t.reportId, t.createdAt)],
);

// ------------------------------------------------------------------ operations

/**
 * Per-minute counters of rare events for the admin dashboard (see ops.ts): `bucket` is the minute (epoch ms) and
 * every room and request adds to the same row. Kept for OPS_RETENTION_MS by the daily housekeeping.
 */
export const opsMetrics = sqliteTable(
  'ops_metrics',
  {
    bucket: integer('bucket').notNull(),
    metric: text('metric').notNull(),
    n: integer('n').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.bucket, t.metric] })],
);

/**
 * The realtime outbox (realtime-outbox.ts, apps/api/src/lib/realtime.ts): one row per platform event for the members'
 * pages, written in the same D1 batch as the change it reports, so a committed change always has its event and an
 * event never tells of a change that was rolled back. The api sends it at once after the commit; the minute cron sends
 * again what that could not deliver, until `expires_at`. `id` is the event's eventId: a page that gets it twice (a send
 * repeated after a lost answer) handles it once. Only what the event already says is kept here (types, ids, counters),
 * never a message's text. Kept REALTIME_OUTBOX_RETENTION_MS after it is done.
 */
export const realtimeOutbox = sqliteTable(
  'realtime_outbox',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    /** JSON array of member ids (a personal event), or NULL: every hub (a public event). */
    recipients: text('recipients'),
    /** The event as the pages get it (RealtimeEvent JSON). */
    event: text('event').notNull(),
    status: text('status', { enum: ['pending', 'sent', 'failed', 'expired'] }).notNull().default('pending'),
    /** Sends tried (the first one after the commit included). */
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    /** While the cron's sender holds it. */
    leaseUntil: integer('lease_until'),
    expiresAt: integer('expires_at').notNull(),
    /** Why the last send failed (an error code or status, never a payload). */
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    /** When a hub took it everywhere it goes (status sent), or when it was given up (failed, expired). */
    doneAt: integer('done_at'),
  },
  (t) => [index('realtime_outbox_due_idx').on(t.status, t.nextAttemptAt), index('realtime_outbox_done_idx').on(t.doneAt)],
);

/**
 * The control center's alerts that outlive a page (apps/api/src/lib/ops-watch.ts, docs/CONTROL_CENTER.md): what the
 * minute cron found wrong, one row per problem from when it was first confirmed until it was gone. `dedupe_key` is the
 * problem (its code and table, or `-` for one of the whole service): a problem seen again while open is the same row,
 * counted. A row with `confirmed_at` NULL is a sighting not yet counted as an alert (a transient state is counted only
 * once seen twice in a row); it is deleted when the next check does not see it. Only codes, ids, counts and times are
 * kept here: never a player's name, a card or a request's payload. Kept OPS_LOG_RETENTION_MS after it was resolved.
 */
export const opsAlerts = sqliteTable(
  'ops_alerts',
  {
    id: text('id').primaryKey(),
    dedupeKey: text('dedupe_key').notNull(),
    code: text('code').notNull(),
    severity: text('severity', { enum: ['info', 'warning', 'error', 'critical'] }).notNull(),
    tableId: text('table_id'),
    /** A short English line from the code and the numbers (the console words it from `code` and `detail`). */
    summary: text('summary').notNull(),
    /** JSON of numbers and codes (a metric's count, the room's issue), never free text. */
    detail: text('detail'),
    firstSeenAt: integer('first_seen_at').notNull(),
    confirmedAt: integer('confirmed_at'),
    lastSeenAt: integer('last_seen_at').notNull(),
    seen: integer('seen').notNull().default(1),
    resolvedAt: integer('resolved_at'),
    /** An administrator's note on it: new, acknowledged, being looked into, or set aside. It changes nothing else. */
    handling: text('handling', { enum: ['new', 'ack', 'investigating', 'dismissed'] }).notNull().default('new'),
    handledAt: integer('handled_at'),
  },
  (t) => [
    // One unresolved row per problem: the cron's insert of a new one meets this if another run got there first.
    uniqueIndex('ops_alerts_open_uq').on(t.dedupeKey).where(sql`resolved_at IS NULL`),
    index('ops_alerts_resolved_idx').on(t.resolvedAt),
    index('ops_alerts_table_idx').on(t.tableId, t.firstSeenAt),
    index('ops_alerts_seen_idx').on(t.firstSeenAt),
  ],
);

/**
 * The persistent operations log the control center searches (docs/CONTROL_CENTER.md): an alert opened, raised,
 * resolved or noted by an administrator, and an administrator's table control. Append only. `alert_id` ties a line to
 * its alert, `correlation_id` an administrator's control to its admin_audit_log row (which names who did it and why;
 * this log does not). Never a card, a player's name, a reason's text or a request's payload; not every action of a hand
 * (those are the hand records). Kept OPS_LOG_RETENTION_MS.
 */
export const opsEvents = sqliteTable(
  'ops_events',
  {
    id: text('id').primaryKey(),
    at: integer('at').notNull(),
    kind: text('kind', { enum: ['alert_opened', 'alert_raised', 'alert_resolved', 'alert_handled', 'admin_control'] }).notNull(),
    code: text('code').notNull(),
    severity: text('severity', { enum: ['info', 'warning', 'error', 'critical'] }).notNull(),
    tableId: text('table_id'),
    summary: text('summary').notNull(),
    alertId: text('alert_id'),
    correlationId: text('correlation_id'),
  },
  (t) => [index('ops_events_at_idx').on(t.at), index('ops_events_table_idx').on(t.tableId, t.at), index('ops_events_alert_idx').on(t.alertId)],
);

/**
 * The minute check's last run (one row, id 1): when it finished and what it could see, so the console tells a quiet
 * service from a check that stopped running (no alert is not "all well" when nothing looked).
 */
export const opsWatch = sqliteTable('ops_watch', {
  id: integer('id').primaryKey(),
  checkedAt: integer('checked_at').notNull(),
  tookMs: integer('took_ms').notNull(),
  /** Rooms asked, and how many of those did not answer. */
  rooms: integer('rooms').notNull(),
  unanswered: integer('unanswered').notNull(),
  /** Tables in play left unasked this time (more than OPS_WATCH_ROOMS_MAX). */
  skipped: integer('skipped').notNull(),
});

/**
 * How far the minute check has compared the ledger (one row, id 1; apps/api/src/lib/ledger-watch.ts): `seq` is the rowid
 * of the last chip_ledger row added into `table_chips`, `compared_at` the last check that compared the closed sessions with
 * their cash-outs and stored what it found (null: none yet).
 */
export const ledgerWatch = sqliteTable('ledger_watch', {
  id: integer('id').primaryKey(),
  seq: integer('seq').notNull(),
  comparedAt: integer('compared_at'),
});

/** Closed sessions whose cash-out is not as in the ledger: every one, looked at in each check until it is right. */
export const ledgerUnlike = sqliteTable('ledger_unlike', {
  sessionId: text('session_id').primaryKey(),
});

/**
 * The chips each table has by the ledger: what went to it less what came back, as far as `ledger_watch.seq`. A running
 * total for the comparison with the rooms, no source for anything else; a table with none has no row. An operator may
 * put a known difference into it (docs/CONTROL_CENTER.md '원장과 다르다는 경고가 열렸을 때').
 */
export const tableChips = sqliteTable('table_chips', {
  tableId: text('table_id').primaryKey(),
  chips: integer('chips').notNull(),
});

/**
 * Days on which a member used the service (see stats.ts): the day and the member, nothing else. Kept for
 * ACTIVE_DAYS_RETENTION days by the daily housekeeping; deleted with the account.
 */
export const activeDays = sqliteTable(
  'active_days',
  {
    day: integer('day').notNull(),
    userId: text('user_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.userId] })],
);

/** Daily operations statistics, one number per day and metric (see stats.ts). Day 0 holds markers. */
export const dailyStats = sqliteTable(
  'daily_stats',
  {
    day: integer('day').notNull(),
    metric: text('metric').notNull(),
    n: integer('n').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.metric] })],
);

/**
 * Service-wide notices shown as a banner on every page between starts_at and ends_at (open-ended when null), in the
 * reader's language. A notice can also be pinned on the board (post_id). Deleting is soft so the audit trail stays readable.
 */
export const serviceNotices = sqliteTable(
  'service_notices',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ['general', 'urgent', 'maintenance'] }).notNull(),
    titleKo: text('title_ko').notNull(),
    titleEn: text('title_en').notNull(),
    bodyKo: text('body_ko'),
    bodyEn: text('body_en'),
    startsAt: integer('starts_at').notNull(),
    endsAt: integer('ends_at'),
    postId: text('post_id'),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
    deletedAt: integer('deleted_at'),
  },
  (t) => [index('service_notices_live_idx').on(t.deletedAt, t.startsAt)],
);

/**
 * Scheduled maintenance. Between starts_at and ends_at no new seat is taken and no new hand is dealt anywhere (a hand
 * already running plays out); with block_login, players other than staff cannot sign in or sign up. It never touches
 * a table's own pause / entry block / close flags, so those stay as they were when it ends. ended_at is a manual early
 * end, cancelled_at a cancel before it began. At most one window is unfinished at a time.
 */
export const maintenanceWindows = sqliteTable(
  'maintenance_windows',
  {
    id: text('id').primaryKey(),
    startsAt: integer('starts_at').notNull(),
    endsAt: integer('ends_at').notNull(),
    blockLogin: integer('block_login', { mode: 'boolean' }).notNull().default(false),
    messageKo: text('message_ko'),
    messageEn: text('message_en'),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
    endedAt: integer('ended_at'),
    cancelledAt: integer('cancelled_at'),
  },
  (t) => [index('maintenance_windows_ends_idx').on(t.endsAt)],
);

/**
 * Free chip refill policy (apps/api/src/lib/refill.ts), one row per version and never changed: the newest row is the
 * policy in force. A member whose wallet and table chips together are below `below` may claim `amount` chips once per
 * `cooldown_ms`. `paused` is the emergency stop (new claims only). No row at all means the refill is off.
 */
export const refillPolicies = sqliteTable('refill_policies', {
  version: integer('version').primaryKey(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
  below: integer('below').notNull(),
  amount: integer('amount').notNull(),
  cooldownMs: integer('cooldown_ms').notNull(),
  /** What made this version: the first policy, a policy edit, an emergency pause or a resume. */
  change: text('change', { enum: ['seed', 'policy', 'pause', 'resume'] }).notNull(),
  actorId: text('actor_id'),
  reason: text('reason'),
  createdAt: integer('created_at').notNull().default(now),
});

/**
 * Free chip refills paid, one row per chip_ledger row of type free_refill (same id), written in the same batch and
 * never changed or deleted: what the member held when it was decided, the policy version applied, and the earliest
 * next claim (fixed when paid, so a later policy change never shortens or lengthens a wait already running).
 */
export const refillClaims = sqliteTable(
  'refill_claims',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    /** 1, 2, … per member: the claim's idempotency key is `refill:<user>:<seq>`. */
    seq: integer('seq').notNull(),
    policyVersion: integer('policy_version').notNull(),
    amount: integer('amount').notNull(),
    /** Wallet and chips on tables when the claim was decided. */
    wallet: integer('wallet').notNull(),
    tableChips: integer('table_chips').notNull(),
    nextAt: integer('next_at').notNull(),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('refill_claims_user_seq_uq').on(t.userId, t.seq), index('refill_claims_created_idx').on(t.createdAt)],
);
/**
 * Table bot policy (apps/game-worker/src/bots.ts), one row per version and never changed: the newest row is in force.
 * Off, no bot joins a table and seated bots leave after their hand. `fund_limit` caps what the fund has out
 * (bot_fund.issued: chips it issued less what bots gave back standing up); `max_bots` caps the bots seated across all
 * tables at once.
 */
export const botPolicies = sqliteTable('bot_policies', {
  version: integer('version').primaryKey(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  fundLimit: integer('fund_limit').notNull(),
  maxBots: integer('max_bots').notNull(),
  change: text('change', { enum: ['seed', 'policy'] }).notNull(),
  actorId: text('actor_id'),
  reason: text('reason'),
  createdAt: integer('created_at').notNull().default(now),
});

/**
 * The bot fund's one row (id 1): the chips it has out with bot accounts. Each chip_ledger row of type bot_fund moves it
 * in the same batch (and only when that row was written), so it always equals their sum: a buy-in's issue raises it, a
 * bot standing up gives its wallet back and lowers it, never below 0 (game-worker bots.ts botCashOut).
 */
export const botFund = sqliteTable('bot_fund', {
  id: integer('id').primaryKey(),
  issued: integer('issued').notNull().default(0),
  updatedAt: integer('updated_at').notNull().default(now),
});

/**
 * One bot account's own level, style and buy-in, set by an administrator (PUT /api/admin/bots/:id/profile). A null
 * level or style, or no row at all, follows the table the bot sits at (tables.bot_level / bot_style); see botPlayOf in
 * @jc/types. A null buy-in sits down with the default (botBuyInOf). Kept apart from users so a bot setting never touches
 * the account's login, wallet or ledger.
 */
export const botProfiles = sqliteTable('bot_profiles', {
  botId: text('bot_id')
    .primaryKey()
    .references(() => users.id),
  level: text('level', { enum: ['easy', 'normal', 'hard', 'expert'] }),
  style: text('style', { enum: ['balanced', 'tag', 'lag', 'tight-passive', 'loose-passive', 'casual'] }),
  /** Big blinds it sits down with, BOT_BUY_IN_BB.min to max; brought within each table's buy-in range. */
  buyInBb: integer('buy_in_bb'),
  updatedBy: text('updated_by').references(() => users.id),
  updatedAt: integer('updated_at').notNull().default(now),
});

/** What table bots did that an operator may need to see: joins, leaves, an empty fund, a failed decision or write. */
export const botEvents = sqliteTable(
  'bot_events',
  {
    id: text('id').primaryKey(),
    tableId: text('table_id').notNull(),
    botId: text('bot_id'),
    kind: text('kind', { enum: ['join', 'leave', 'fund_exhausted', 'join_failed', 'action_failed'] }).notNull(),
    /** An error code or reason, never cards. */
    code: text('code'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('bot_events_created_idx').on(t.createdAt), index('bot_events_table_idx').on(t.tableId, t.createdAt)],
);

/**
 * Time bank policy (packages/types/src/timebank.ts), one row per version and never changed: the newest row is in force.
 * A room reads it with the table and applies it from its next hand; members' banks live in the room, never here (no
 * one edits a member's time). Times in ms, whole seconds. No row at all means the time bank is off.
 */
export const timeBankPolicies = sqliteTable('time_bank_policies', {
  version: integer('version').primaryKey(),
  /** On at official tables; `member_rooms` also turns it on in member rooms. */
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  memberRooms: integer('member_rooms', { mode: 'boolean' }).notNull(),
  initialMs: integer('initial_ms').notNull(),
  maxMs: integer('max_ms').notNull(),
  unitMs: integer('unit_ms').notNull(),
  refillHands: integer('refill_hands').notNull(),
  refillMs: integer('refill_ms').notNull(),
  change: text('change', { enum: ['seed', 'policy'] }).notNull(),
  actorId: text('actor_id'),
  reason: text('reason'),
  createdAt: integer('created_at').notNull().default(now),
});

/**
 * Social policy (packages/types/src/social.ts SocialSettings), one row per version and never changed: the newest row is
 * in force. Quick reactions (on, and how fast one seated player may send them) and which staff roles carry their badge
 * next to their name. Rooms read it with the table; the api reads it when a reply would show a staff role. No row at
 * all means what the service did before it existed (SOCIAL_DEFAULTS: reactions on at the old limits, both badges shown).
 */
export const socialPolicies = sqliteTable('social_policies', {
  version: integer('version').primaryKey(),
  reactionsEnabled: integer('reactions_enabled', { mode: 'boolean' }).notNull(),
  reactionCooldownMs: integer('reaction_cooldown_ms').notNull(),
  reactionBurstMax: integer('reaction_burst_max').notNull(),
  reactionBurstWindowMs: integer('reaction_burst_window_ms').notNull(),
  showSuperAdmin: integer('show_super_admin', { mode: 'boolean' }).notNull(),
  showAdmin: integer('show_admin', { mode: 'boolean' }).notNull(),
  change: text('change', { enum: ['seed', 'policy'] }).notNull(),
  actorId: text('actor_id'),
  reason: text('reason'),
  createdAt: integer('created_at').notNull().default(now),
});

/**
 * Referral rewards policy (apps/api/src/lib/referral.ts), one row per version and never changed: the newest row is in
 * force. A signup with a code is accepted under the version in force then (its amounts and conditions are copied onto
 * the referral); `paused` holds payouts without closing anything; the caps are read when a referrer side is paid.
 */
export const referralPolicies = sqliteTable('referral_policies', {
  version: integer('version').primaryKey(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
  /** Chips for the member who shared the code, and for the new member who used it. */
  referrerAmount: integer('referrer_amount').notNull(),
  inviteeAmount: integer('invitee_amount').notNull(),
  /** Referrer rewards one member may receive per KST day, and in total. */
  dailyCap: integer('daily_cap').notNull(),
  totalCap: integer('total_cap').notNull(),
  /** Hands the new member must finish before either side is paid (0: paid at signup). */
  minHands: integer('min_hands').notNull(),
  /** Signups for one referrer from one network within 24 hours from which new ones wait for review. */
  burstLimit: integer('burst_limit').notNull(),
  change: text('change', { enum: ['seed', 'policy', 'pause', 'resume'] }).notNull(),
  actorId: text('actor_id'),
  reason: text('reason'),
  createdAt: integer('created_at').notNull().default(now),
});

/** A member's own referral code, made the first time they open it; removed when the member withdraws. */
export const referralCodes = sqliteTable('referral_codes', {
  userId: text('user_id').primaryKey(),
  code: text('code').notNull().unique(),
  createdAt: integer('created_at').notNull().default(now),
});

/**
 * One signup made with a referral code (at most one per new member). Each side is paid at most once through
 * chip_ledger type 'referral' with the key `referral:<id>:invitee` / `referral:<id>:referrer`; the side's status and
 * ledger id are written in the same batch, and only when that ledger row was written. Kept when either member
 * withdraws, under the tombstoned account, so a rejoin with the same email is recognised (docs/PRIVACY_OPERATIONS.md).
 */
export const referrals = sqliteTable(
  'referrals',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull(),
    referrerId: text('referrer_id').notNull(),
    inviteeId: text('invitee_id').notNull().unique(),
    /** pending: waiting to pay; review: held for an operator; settled: both sides final; unpaid: closed without pay. */
    status: text('status', { enum: ['pending', 'review', 'settled', 'unpaid'] }).notNull(),
    referrerStatus: text('referrer_status', { enum: ['pending', 'paid', 'capped', 'skipped', 'unpaid'] }).notNull(),
    inviteeStatus: text('invitee_status', { enum: ['pending', 'paid', 'capped', 'skipped', 'unpaid'] }).notNull(),
    /** The policy in force at signup and what it promised. */
    policyVersion: integer('policy_version').notNull(),
    referrerAmount: integer('referrer_amount').notNull(),
    inviteeAmount: integer('invitee_amount').notNull(),
    minHands: integer('min_hands').notNull(),
    referrerLedgerId: text('referrer_ledger_id'),
    inviteeLedgerId: text('invitee_ledger_id'),
    referrerPaidAt: integer('referrer_paid_at'),
    inviteePaidAt: integer('invitee_paid_at'),
    /** SHA-256 of the normalised email (lower case, no +tag, no Gmail dots): the same inbox signing up again. */
    emailHash: text('email_hash').notNull(),
    /** Keyed hash of the signup network, cleared after 30 days; only ever a signal, never a verdict on its own. */
    ipHash: text('ip_hash'),
    sameIp: integer('same_ip', { mode: 'boolean' }).notNull().default(false),
    emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
    /** Why it is waiting or was not paid (lib/referral.ts REFERRAL_FAILURES). */
    failureCode: text('failure_code'),
    reviewedBy: text('reviewed_by'),
    reviewReason: text('review_reason'),
    reviewedAt: integer('reviewed_at'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [
    index('referrals_referrer_idx').on(t.referrerId, t.createdAt),
    index('referrals_status_idx').on(t.status, t.createdAt),
    index('referrals_email_idx').on(t.emailHash),
  ],
);

/**
 * A tournament template (docs/TOURNAMENT.md): the structure a super admin sets, from which operators open tournaments.
 * A tournament copies it when it is opened, so a template edited or archived later changes no tournament already open.
 * `levels` is a JSON array of {sb, bb}; times in ms. `version` counts edits (two editors: the second is told).
 */
export const tournamentTemplates = sqliteTable(
  'tournament_templates',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    capacity: integer('capacity').notNull(),
    /** The fewest eligible players an operator's start needs (2 to capacity). */
    minPlayers: integer('min_players').notNull(),
    startStack: integer('start_stack').notNull(),
    levels: text('levels').notNull(),
    levelMs: integer('level_ms').notNull(),
    turnSeconds: integer('turn_seconds').notNull(),
    tbEnabled: integer('tb_enabled', { mode: 'boolean' }).notNull(),
    tbInitialMs: integer('tb_initial_ms').notNull(),
    tbMaxMs: integer('tb_max_ms').notNull(),
    tbUnitMs: integer('tb_unit_ms').notNull(),
    tbRefillHands: integer('tb_refill_hands').notNull(),
    tbRefillMs: integer('tb_refill_ms').notNull(),
    /** Registration conditions: hands played (any table) and a verified email. */
    minHands: integer('min_hands').notNull().default(0),
    requireVerified: integer('require_verified', { mode: 'boolean' }).notNull().default(false),
    /** Starts by itself when the last seat is taken. */
    autoStart: integer('auto_start', { mode: 'boolean' }).notNull().default(true),
    /** 'mtt': a multi-table tournament (docs/TOURNAMENT_MTT.md), opened only while MTT_ENABLED is on; `table_seats` 6 or 9. */
    format: text('format', { enum: ['sng', 'mtt'] }).notNull().default('sng'),
    tableSeats: integer('table_seats').notNull().default(0),
    status: text('status', { enum: ['active', 'archived'] }).notNull().default('active'),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [index('tournament_templates_status_idx').on(t.status, t.updatedAt)],
);

/**
 * One tournament (docs/TOURNAMENT.md "대회 상태"): the template's structure as copied when it was opened, its state, and
 * the progress its table's room writes back after each hand (level, clock, hands, players left: a mirror for the lists
 * and the admin; the room's own storage is the authority while it runs). `version` rises with every change an admin
 * sees (status, pause request); `roster` with every registration change. Never deleted.
 */
export const tournaments = sqliteTable(
  'tournaments',
  {
    id: text('id').primaryKey(),
    templateId: text('template_id'),
    name: text('name').notNull(),
    status: text('status', { enum: ['registering', 'closed', 'running', 'finished', 'cancelled', 'aborted'] }).notNull(),
    capacity: integer('capacity').notNull(),
    minPlayers: integer('min_players').notNull(),
    startStack: integer('start_stack').notNull(),
    levels: text('levels').notNull(),
    levelMs: integer('level_ms').notNull(),
    turnSeconds: integer('turn_seconds').notNull(),
    /** The background music of the tournament's tables, copied to each as it is made. */
    bgmId: text('bgm_id').notNull().default('black-table-rhythm'),
    tbEnabled: integer('tb_enabled', { mode: 'boolean' }).notNull(),
    tbInitialMs: integer('tb_initial_ms').notNull(),
    tbMaxMs: integer('tb_max_ms').notNull(),
    tbUnitMs: integer('tb_unit_ms').notNull(),
    tbRefillHands: integer('tb_refill_hands').notNull(),
    tbRefillMs: integer('tb_refill_ms').notNull(),
    minHands: integer('min_hands').notNull(),
    requireVerified: integer('require_verified', { mode: 'boolean' }).notNull(),
    autoStart: integer('auto_start', { mode: 'boolean' }).notNull(),
    /**
     * 'mtt': played at several tables (tables.tournament_id), seated by its coordinator; `table_seats` at each, and
     * `tables_left` the open ones as the coordinator last wrote. A Sit & Go has one table (`table_id`) and 0 here.
     */
    format: text('format', { enum: ['sng', 'mtt'] }).notNull().default('sng'),
    tableSeats: integer('table_seats').notNull().default(0),
    tablesLeft: integer('tables_left'),
    /**
     * A members' private Sit & Go (docs/TOURNAMENT.md "비공개 대회"): opened by `host_id`, not listed, and open only to
     * the host, the friends they invited and whoever has the code. Only the code's SHA-256 is kept (cleared once it ends).
     */
    isPrivate: integer('is_private', { mode: 'boolean' }).notNull().default(false),
    hostId: text('host_id'),
    joinCodeHash: text('join_code_hash'),
    version: integer('version').notNull().default(1),
    roster: integer('roster').notNull().default(0),
    /** The table opened at the start (tables.room_type 'tournament'); a multi-table tournament's is NULL. */
    tableId: text('table_id'),
    /** Progress as the room last wrote it: level index, when it ends (running clock) or what was left (stopped clock). */
    level: integer('level').notNull().default(0),
    levelEndsAt: integer('level_ends_at'),
    levelLeftMs: integer('level_left_ms'),
    /**
     * An admin asked for a pause from the next hand (and when that request last changed; NULL once the room has read a
     * resume); `paused_at`: the clock stopped.
     */
    pauseRequested: integer('pause_requested', { mode: 'boolean' }).notNull().default(false),
    pauseChangedAt: integer('pause_changed_at'),
    pausedAt: integer('paused_at'),
    playersLeft: integer('players_left'),
    hands: integer('hands').notNull().default(0),
    /**
     * Whether its hands are recorded (hand history, replay, tournament statistics): fixed when it is opened, from
     * TOURNAMENT_HANDS_ENABLED, so a tournament is recorded whole or not at all.
     */
    recordHands: integer('record_hands', { mode: 'boolean' }).notNull().default(false),
    /** When the room last wrote its progress (a silent room is shown as needing recovery). */
    roomSeenAt: integer('room_seen_at'),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
    cancelledAt: integer('cancelled_at'),
    abortedAt: integer('aborted_at'),
    winnerId: text('winner_id'),
    /** completed (one player left), cancelled, aborted. */
    endReason: text('end_reason', { enum: ['completed', 'cancelled', 'aborted'] }),
    /** The operator's reason for a cancel or an abort (staff only). */
    endNote: text('end_note'),
    endedBy: text('ended_by'),
    createdBy: text('created_by'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [
    index('tournaments_status_idx').on(t.status, t.createdAt),
    uniqueIndex('tournaments_table_idx').on(t.tableId),
    index('tournaments_host_idx').on(t.hostId, t.status).where(sql`host_id IS NOT NULL`),
    uniqueIndex('tournaments_code_idx').on(t.joinCodeHash).where(sql`join_code_hash IS NOT NULL`),
  ],
);

/**
 * A member's entry in a tournament (docs/TOURNAMENT.md "참가자 상태"). `stack` mirrors the room's after each hand
 * (tournament chips, never wallet chips); `place` is final once set.
 */
export const tournamentEntries = sqliteTable(
  'tournament_entries',
  {
    tournamentId: text('tournament_id').notNull(),
    userId: text('user_id').notNull(),
    status: text('status', { enum: ['registered', 'unregistered', 'dropped', 'playing', 'eliminated', 'won', 'stopped'] }).notNull(),
    seatIndex: integer('seat_index'),
    stack: integer('stack'),
    place: integer('place'),
    registeredAt: integer('registered_at').notNull(),
    eliminatedAt: integer('eliminated_at'),
    /** The room's hand number in which the player busted. */
    eliminatedHand: integer('eliminated_hand'),
    /** A multi-table tournament's table the player sits at, as its coordinator last wrote (seat_index is the seat there). */
    tableId: text('table_id'),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.tournamentId, t.userId] }), index('tournament_entries_user_idx').on(t.userId, t.status)],
);

/**
 * A member's push notification choices (apps/api/src/lib/notify.ts, packages/types/src/notifications.ts), the account's
 * and never a device's. No row: nothing agreed (service and night off, every type on once service is). `version` goes up
 * with every change and a change must name the version it was made from, so a device that has not seen a withdrawal
 * cannot turn it back on. Removed when the member withdraws.
 */
export const notificationSettings = sqliteTable('notification_settings', {
  userId: text('user_id').primaryKey(),
  /** "[선택] 서비스 푸시 알림 수신 동의". */
  service: integer('service', { mode: 'boolean' }).notNull().default(false),
  /** "[선택] 야간 서비스 푸시 알림 수신 동의": 21:00–08:00 Korean time as well. */
  night: integer('night', { mode: 'boolean' }).notNull().default(false),
  dm: integer('dm', { mode: 'boolean' }).notNull().default(true),
  invite: integer('invite', { mode: 'boolean' }).notNull().default(true),
  friendRequest: integer('friend_request', { mode: 'boolean' }).notNull().default(true),
  friendAccepted: integer('friend_accepted', { mode: 'boolean' }).notNull().default(true),
  tournamentStart: integer('tournament_start', { mode: 'boolean' }).notNull().default(true),
  tournamentCancel: integer('tournament_cancel', { mode: 'boolean' }).notNull().default(true),
  tournamentResult: integer('tournament_result', { mode: 'boolean' }).notNull().default(true),
  version: integer('version').notNull().default(0),
  /** When service and night consent were last changed (server clock). */
  serviceAt: integer('service_at'),
  nightAt: integer('night_at'),
  updatedAt: integer('updated_at').notNull().default(now),
});

/**
 * Every change of the two push consents, as the record of what was agreed when (server clock): never an IP address,
 * device or browser. Kept under the pseudonymous id when the member withdraws (docs/PRIVACY_OPERATIONS.md).
 */
export const notificationConsents = sqliteTable(
  'notification_consents',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    kind: text('kind', { enum: ['service', 'night'] }).notNull(),
    agreed: integer('agreed', { mode: 'boolean' }).notNull(),
    /** NOTIFICATION_CONSENT_VERSION of the wording shown. */
    policyVersion: text('policy_version').notNull(),
    source: text('source', { enum: ['signup', 'settings'] }).notNull(),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('notification_consents_user_idx').on(t.userId, t.createdAt)],
);

/**
 * A browser's Web Push subscription, for the member signed in there and that sign-in only: a push goes out only while
 * `session_id` is a live session of `user_id` (so signing out, signing out everywhere, a password change, a suspension or
 * a withdrawal stop it at once). The endpoint is a secret of the push service: it is never logged or sent back, and
 * `endpoint_hash` (SHA-256) is what finds it again; the same browser signing in to another account takes the row over.
 */
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    sessionId: text('session_id').notNull(),
    endpoint: text('endpoint').notNull(),
    endpointHash: text('endpoint_hash').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    /** Coarse device name for the member's list ("Chrome · Android"), from the browser's own description. */
    label: text('label'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
    lastSuccessAt: integer('last_success_at'),
    lastFailureAt: integer('last_failure_at'),
    /** Failed sends in a row (a success resets it). */
    failures: integer('failures').notNull().default(0),
    /** The push service said it is gone (404/410), or it failed too often: never used again. */
    disabledAt: integer('disabled_at'),
  },
  (t) => [
    uniqueIndex('push_subscriptions_endpoint_uq').on(t.endpointHash),
    index('push_subscriptions_user_idx').on(t.userId),
    index('push_subscriptions_session_idx').on(t.sessionId),
  ],
);

/**
 * The push outbox: one row per notification a member should get (written after the action it reports, never in its
 * way). `dedupe_key` makes it once per event. Sent at once by the api, or by the minute cron (retries, and events the
 * game worker wrote); whether it may go is decided again when it is sent (consent, the type, the night, a live session).
 * Kept NOTIFY_EVENT_RETENTION_MS.
 */
export const notificationEvents = sqliteTable(
  'notification_events',
  {
    id: text('id').primaryKey(),
    dedupeKey: text('dedupe_key').notNull(),
    userId: text('user_id').notNull(),
    type: text('type', { enum: ['dm', 'invite', 'friend_request', 'friend_accepted', 'tournament_start', 'tournament_cancel', 'tournament_result'] }).notNull(),
    /** Where a click goes: an internal path only. */
    url: text('url').notNull(),
    /** Events with the same key replace each other on the device and share a cooldown ("dm:<sender>"). */
    coalesceKey: text('coalesce_key'),
    status: text('status', { enum: ['pending', 'sending', 'sent', 'skipped', 'failed', 'expired'] }).notNull().default('pending'),
    /** Why it was skipped or failed (night, consent, type_off, read, viewing, cooldown, no_device, …). */
    reason: text('reason'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    /** While one sender holds it (status sending). */
    leaseUntil: integer('lease_until'),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull().default(now),
    sentAt: integer('sent_at'),
  },
  (t) => [
    uniqueIndex('notification_events_dedupe_uq').on(t.dedupeKey),
    index('notification_events_due_idx').on(t.status, t.nextAttemptAt),
    index('notification_events_user_idx').on(t.userId, t.createdAt),
    // A member's pushes of the last hour, by when they went out (the hourly cap and the cooldown).
    index('notification_events_sent_idx').on(t.userId, t.status, t.sentAt),
  ],
);

/**
 * The notification inbox (packages/types/src/inbox.ts): one member's item, written in the batch of the change it reports
 * (packages/db/src/inbox.ts). `key` is the item's identity for the member: the same thing again (another message from
 * one friend) updates that item (count + 1, unread again, newest time) instead of adding one. Everyone's notices are not
 * copied here: a row with `kind` notice/maintenance and `key` `notice:<id>` only records that the member read it.
 * Kept until `expires_at` (30 days after its last update, security 90), and deleted with the account.
 */
export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    kind: text('kind', {
      enum: [
        'friend_request',
        'friend_accepted',
        'dm',
        'invite',
        'friend_table',
        'message',
        'tournament_start',
        'tournament_cancel',
        'tournament_result',
        'tournament_invite',
        'vip',
        'security',
        'notice',
        'maintenance',
      ],
    }).notNull(),
    key: text('key').notNull(),
    /** The member who caused it (a friend), if any. */
    actorId: text('actor_id'),
    /** What it is about (a table, a tournament, a notice), if anything. */
    ref: text('ref'),
    /** JSON object of small public facts (InboxItemDto.params), never a message's text. */
    params: text('params'),
    count: integer('count').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    readAt: integer('read_at'),
    expiresAt: integer('expires_at').notNull(),
  },
  (t) => [
    uniqueIndex('notifications_key_uq').on(t.userId, t.key),
    index('notifications_user_idx').on(t.userId, t.updatedAt),
    index('notifications_expires_idx').on(t.expiresAt),
  ],
);
