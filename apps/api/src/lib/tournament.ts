/**
 * Sit & Go tournaments on the api side (docs/TOURNAMENT.md): what members and operators read, the eligibility check and
 * the start, which the members' registration (an automatic start when the last seat is taken) and an operator's start
 * share. Tournament chips are numbers in `tournament_entries`: nothing here reaches a wallet, the chip ledger or a table
 * session.
 *
 * Every change is one conditional statement (or one batch whose statements are conditional on the first), so two
 * requests at once can never start a tournament twice, take a seat over the capacity, or start from a roster that
 * changed meanwhile: `version` changes with the tournament's status and settings, `roster` with every registration.
 */
import {
  type BlindLevel,
  type EntryStatus,
  type TournamentIneligible,
  type TournamentStatus,
  type TournamentSummaryDto,
  type TournamentTimeBank,
  type Rand,
  isKstNight,
  mttDeal,
  mttTableCount,
  shownVip,
  shuffledWith,
  tournamentSeats,
  TOURNAMENT_STATUSES,
} from '@jc/types';
import { IF_CHANGED, outboxForEntries, realtimeOutboxForMembers, realtimeOutboxStatement, type RealtimeOutboxRow } from '@jc/db';
import type { Env } from '../env';
import { adminTournamentChanged } from './admin-monitor';
import { fail } from './http';
import { errorText } from './log';
import { notices } from './notices';
import { queuePush } from './notify';
import { outboxToAll, outboxToUsers, sendOutboxNow } from './realtime';
import { notBlocked } from '../routes/social';
import { INTERNAL_HEADER } from '../routes/tables';
import { roomCallEnv } from './room';
import { currentMaintenance } from './service';

/** A tournament id as made by newTournamentId (route parameters are checked against it before any query). */
export const TOURNAMENT_ID = /^[a-z0-9]{12}$/;
export function newTournamentId(): string {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const r = new Uint8Array(12);
  crypto.getRandomValues(r);
  return Array.from(r, (b) => a[b % a.length]).join('');
}

/** An entry that holds a member: still to be played, or being played. */
export const HOLDING_ENTRY = `('registered', 'playing')`;
export const ACTIVE_TOURNAMENT = `('registering', 'closed', 'running')`;

/** Whether the member `?2` holds a seat in another tournament still to be played or being played (than `?1`). */
export const ELSEWHERE_SQL = (user: string) => `EXISTS (SELECT 1 FROM tournament_entries o JOIN tournaments ot ON ot.id = o.tournament_id
  WHERE o.user_id = ${user} AND o.tournament_id != ?1 AND o.status IN ${HOLDING_ENTRY} AND ot.status IN ${ACTIVE_TOURNAMENT})`;

/**
 * Cash hands the member has played, counted up to `limit` (an index range on hp_user_idx, never the whole history).
 * A recorded tournament hand does not count: the entry condition is about play at the cash tables, as before.
 */
export const HANDS_SQL = (user: string, limit: string) => `CASE WHEN ${limit} > 0 THEN (SELECT COUNT(*) FROM (SELECT 1 FROM hand_players h WHERE h.user_id = ${user} AND h.tournament_id IS NULL LIMIT ${limit})) ELSE 0 END`;

export const parseLevels = (raw: unknown): BlindLevel[] => {
  try {
    const v = JSON.parse(String(raw)) as unknown;
    return Array.isArray(v) ? v.filter((l): l is BlindLevel => Number.isSafeInteger(l?.sb) && Number.isSafeInteger(l?.bb)) : [];
  } catch {
    return [];
  }
};

export const isStatus = (v: unknown): v is TournamentStatus => TOURNAMENT_STATUSES.includes(v as TournamentStatus);

/** A tournament's time bank from its `tb_*` columns (read as tbEnabled, tbInitialMs, ...). */
export const timeBankOf = (r: Record<string, unknown>): TournamentTimeBank => ({
  enabled: Number(r.tbEnabled) === 1,
  initialMs: Number(r.tbInitialMs),
  maxMs: Number(r.tbMaxMs),
  unitMs: Number(r.tbUnitMs),
  refillHands: Number(r.tbRefillHands),
  refillMs: Number(r.tbRefillMs),
});
export const TB_COLUMNS = (a: string) =>
  `${a}.tb_enabled AS tbEnabled, ${a}.tb_initial_ms AS tbInitialMs, ${a}.tb_max_ms AS tbMaxMs, ${a}.tb_unit_ms AS tbUnitMs, ${a}.tb_refill_hands AS tbRefillHands, ${a}.tb_refill_ms AS tbRefillMs`;

/** The members' list row (`?1`: the viewer). */
export const SUMMARY_COLUMNS = `tn.id, tn.name, tn.status, tn.capacity, tn.min_players AS minPlayers, tn.start_stack AS startStack, tn.levels,
  tn.level_ms AS levelMs, tn.turn_seconds AS turnSeconds, tn.level, tn.players_left AS playersLeft, tn.auto_start AS autoStart,
  tn.min_hands AS minHands, tn.require_verified AS requireVerified, tn.table_id AS tableId, tn.created_at AS createdAt,
  tn.started_at AS startedAt, COALESCE(tn.finished_at, tn.aborted_at, tn.cancelled_at) AS endedAt,
  (SELECT COUNT(*) FROM tournament_entries e WHERE e.tournament_id = tn.id AND e.status NOT IN ('unregistered', 'dropped')) AS registered,
  w.nickname AS winner, w.role AS winnerRole, w.status AS winnerStatus, w.is_bot AS winnerBot, w.vip_color AS winnerVipColor,
  me.status AS meStatus, me.place AS mePlace, me.table_id AS meTableId, tn.format, tn.table_seats AS tableSeats, tn.tables_left AS tablesLeft,
  tn.is_private AS isPrivate, h.nickname AS host, tn.host_id = ?1 AS hostMine`;
export const SUMMARY_FROM = `tournaments tn LEFT JOIN users w ON w.id = tn.winner_id
  LEFT JOIN tournament_entries me ON me.tournament_id = tn.id AND me.user_id = ?1 LEFT JOIN users h ON h.id = tn.host_id`;

/** The inbox key of a private tournament's invite (one per tournament: the host's, the only one who invites to it). */
export const privateInviteKey = (id: string) => `tournament_private:${id}`;

/**
 * Whether member `user` may see (and register for) tournament `tn`: any public one; a private one only as its host,
 * with an entry in it (registered with the code or an invite once, whatever came after), or with its host's invite in
 * their inbox while neither blocks the other. The server's only test of a private tournament's access: the list, the
 * page and registering use it, and the inbox for whether an invite still opens anything.
 */
export const visibleSql = (tn: string, user: string) => `(${tn}.is_private = 0 OR ${tn}.host_id = ${user}
  OR EXISTS (SELECT 1 FROM tournament_entries v WHERE v.tournament_id = ${tn}.id AND v.user_id = ${user})
  OR EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = ${user} AND n.key = 'tournament_private:' || ${tn}.id AND n.actor_id = ${tn}.host_id
       AND ${notBlocked(user, `${tn}.host_id`)}))`;

export function summaryOf(r: Record<string, unknown>): TournamentSummaryDto {
  const levels = parseLevels(r.levels);
  const winnerVip = r.winner ? shownVip({ role: r.winnerRole as string, status: r.winnerStatus as string, isBot: Number(r.winnerBot), vipColor: r.winnerVipColor as string | null }) : undefined;
  return {
    id: String(r.id),
    name: String(r.name),
    status: r.status as TournamentStatus,
    capacity: Number(r.capacity),
    minPlayers: Number(r.minPlayers),
    // A cancelled tournament keeps its registrations (they were never played); an ended one counts who took part.
    registered: Number(r.registered),
    startStack: Number(r.startStack),
    levelMinutes: Math.round(Number(r.levelMs) / 60_000),
    turnSeconds: Number(r.turnSeconds),
    firstLevel: levels[0] ?? { sb: 0, bb: 0 },
    levelCount: levels.length,
    level: Number(r.level ?? 0),
    playersLeft: r.playersLeft === null || r.playersLeft === undefined ? null : Number(r.playersLeft),
    autoStart: Number(r.autoStart) === 1,
    minHands: Number(r.minHands),
    requireVerified: Number(r.requireVerified) === 1,
    tableId: (r.tableId as string | null) ?? null,
    createdAt: Number(r.createdAt),
    startedAt: (r.startedAt as number | null) ?? null,
    endedAt: (r.endedAt as number | null) ?? null,
    winner: (r.winner as string | null) ?? null,
    ...(winnerVip ? { winnerVip } : {}),
    me: r.meStatus
      ? { status: r.meStatus as EntryStatus, place: (r.mePlace as number | null) ?? null, ...(r.format === 'mtt' ? { tableId: (r.meTableId as string | null) ?? null } : {}) }
      : null,
    ...(r.format === 'mtt' ? { mtt: { tableSeats: Number(r.tableSeats), tablesLeft: r.tablesLeft === null || r.tablesLeft === undefined ? null : Number(r.tablesLeft) } } : {}),
    ...(Number(r.isPrivate) === 1 ? { private: { host: String(r.host ?? ''), mine: Number(r.hostMine) === 1 } } : {}),
  };
}

export type Eligibility = { ok: true } | { ok: false; reason: TournamentIneligible | 'active_elsewhere' | 'full'; handsLeft?: number };

interface MemberFacts {
  status: string;
  isBot: number;
  verified: number;
  hands: number;
  elsewhere: number;
}

/** Why a member may not play (registration and the start's second look), or null. */
function ineligible(m: MemberFacts, t: { minHands: number; requireVerified: boolean }): { reason: TournamentIneligible | 'active_elsewhere'; handsLeft?: number } | null {
  if (m.status !== 'active') return { reason: 'suspended' };
  if (m.isBot) return { reason: 'bot' };
  if (t.requireVerified && !m.verified) return { reason: 'unverified' };
  if (t.minHands > 0 && m.hands < t.minHands) return { reason: 'min_hands', handsLeft: t.minHands - m.hands };
  if (m.elsewhere) return { reason: 'active_elsewhere' };
  return null;
}

/** Whether `userId` could register for the tournament now (registration open is checked by the caller). */
export async function eligibility(db: D1Database, t: { id: string; capacity: number; minHands: number; requireVerified: boolean }, userId: string): Promise<Eligibility> {
  const m = await db
    .prepare(
      `SELECT u.status, u.is_bot AS isBot, u.email_verified_at IS NOT NULL AS verified, ${HANDS_SQL('?2', '?3')} AS hands, ${ELSEWHERE_SQL('?2')} AS elsewhere,
              (SELECT COUNT(*) FROM tournament_entries x WHERE x.tournament_id = ?1 AND x.status = 'registered') AS registered
         FROM users u WHERE u.id = ?2`,
    )
    .bind(t.id, userId, t.minHands)
    .first<MemberFacts & { registered: number }>();
  if (!m) return { ok: false, reason: 'suspended' };
  const no = ineligible(m, t);
  if (no) return { ok: false, ...no };
  if (m.registered >= t.capacity) return { ok: false, reason: 'full' };
  return { ok: true };
}

/** A system message to entries of the tournament: one per tournament, member and kind (sending again sends nothing). */
export function tournamentNotice(
  db: D1Database,
  t: { id: string; name: string },
  kind: 'started' | 'cancelled' | 'aborted',
  entries: readonly EntryStatus[],
  /** The change this notice is for, as a condition on `tournaments tn` (so the notice goes only with it). */
  guard: string,
  now: number,
) {
  const key = kind === 'started' ? 'tournamentStarted' : kind === 'cancelled' ? 'tournamentCancelled' : 'tournamentAborted';
  const ko = notices('ko')[key](t.name);
  const en = notices('en')[key](t.name);
  return db
    .prepare(
      `INSERT OR IGNORE INTO messages (id, user_id, category, title, body, sender_id, created_at)
       SELECT 'tn:' || ?1 || ':' || ?2 || ':' || u.id, u.id, 'system', CASE WHEN u.locale = 'en' THEN ?3 ELSE ?4 END,
              CASE WHEN u.locale = 'en' THEN ?5 ELSE ?6 END, NULL, ?7
         FROM tournament_entries e JOIN users u ON u.id = e.user_id
        WHERE e.tournament_id = ?1 AND e.status IN (${entries.map((s) => `'${s}'`).join(', ')}) AND u.status != 'deleted' AND u.is_bot = 0
          AND EXISTS (SELECT 1 FROM tournaments tn WHERE tn.id = ?1 AND ${guard})
       RETURNING user_id AS userId`,
    )
    .bind(t.id, kind, en.title, ko.title, en.body, ko.body, now);
}

/**
 * The entries a tournamentNotice wrote to read their unread count: `statement` goes in the same batch, after the notice
 * (a row of the realtime outbox, for the members the notice was written to), and `send` sends it once the batch
 * committed, to the members the notice returned (without `ctx` the minute cron sends it).
 */
export function tournamentNoticeTold(db: D1Database, tournamentId: string, kind: 'started' | 'cancelled' | 'aborted', now: number) {
  const row = outboxToUsers([], { scope: 'user', type: 'message.changed' }, now);
  const prefix = `tn:${tournamentId}:${kind}`;
  return {
    statement: realtimeOutboxForMembers(db, row, { sql: 'SELECT user_id FROM messages WHERE id > ? AND id < ? AND created_at = ?', params: [`${prefix}:`, `${prefix};`, now] }),
    send(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'> | undefined, notice: D1Result | undefined) {
      const users = ((notice?.results ?? []) as { userId: string }[]).map((r) => r.userId);
      if (users.length) ctx?.waitUntil(sendOutboxNow(env, [{ ...row, users }]).catch((err) => console.warn('realtime tournament notice not sent', errorText(err))));
    },
  };
}

/**
 * Cancels a tournament before its start (an operator, or a private tournament's host as `hostId`): no result, its join
 * code gone, the registered members told by a system message and a push. One conditional statement (from `baseVersion`
 * when given): null when it changed nothing (already started or cancelled, another version, not the host's, or the host
 * withdrew meanwhile: the name in `t` may have been theirs).
 */
export async function cancelTournament(
  env: Env,
  t: { id: string; name: string },
  opts: { actorId: string; reason: string | null; baseVersion?: number; hostId?: string; ctx?: Pick<ExecutionContext, 'waitUntil'> },
): Promise<{ notified: number } | null> {
  const db = env.DB;
  const now = Date.now();
  const told = tournamentNoticeTold(db, t.id, 'cancelled', now);
  const changed = tournamentTold(db, t.id, now);
  const guard = `tn.status = 'cancelled' AND tn.cancelled_at = ${now}`;
  const [r, , sent] = await db.batch([
    db
      .prepare(
        `UPDATE tournaments SET status = 'cancelled', cancelled_at = ?2, end_reason = 'cancelled', end_note = ?3, ended_by = ?4, join_code_hash = NULL,
                version = version + 1, updated_at = ?2
          WHERE id = ?1 AND status IN ('registering', 'closed') AND (?5 IS NULL OR version = ?5) AND (?6 IS NULL OR (is_private = 1 AND host_id = ?6
                AND EXISTS (SELECT 1 FROM users u WHERE u.id = ?6 AND u.status = 'active')))`,
      )
      .bind(t.id, now, opts.reason, opts.actorId, opts.baseVersion ?? null, opts.hostId ?? null),
    changed.statement,
    tournamentNotice(db, t, 'cancelled', ['registered'], guard, now),
    told.statement,
  ]);
  if (!r?.meta.changes) return null;
  told.send(env, opts.ctx, sent);
  tournamentChanged(env, t.id, changed.row, opts.ctx);
  await queuePush(
    env,
    [outboxForEntries(db, { tournamentId: t.id, type: 'tournament_cancel', statuses: ['registered'], prefix: 'tournament_cancel', url: `/tournaments/${t.id}`, guard, now, night: isKstNight(now) })],
    opts.ctx,
  );
  return { notified: sent?.meta.changes ?? 0 };
}

/** Asks the tournament's room to read D1 again (twice when it does not answer). Null: it did not answer. */
export async function reloadRoom(env: Env, tableId: string | null) {
  if (!tableId) return null;
  return (await roomCallEnv(env, tableId, 'reload')) ?? (await roomCallEnv(env, tableId, 'reload'));
}

/**
 * Calls a multi-table tournament's coordinator (game worker, docs/TOURNAMENT_MTT.md): `init` and `reload` read the
 * tournament in D1 again and wake its tables, `status` is the console's view. Null when it does not answer.
 */
export async function coordinatorCall(env: Env, id: string, op: 'init' | 'reload' | 'status'): Promise<Record<string, unknown> | null> {
  try {
    const stub = env.TOURNAMENTS.get(env.TOURNAMENTS.idFromName(id));
    const res = await stub.fetch(`https://mtt/${op}`, {
      method: 'POST',
      headers: { [INTERNAL_HEADER]: env.INTERNAL_SECRET, 'content-type': 'application/json' },
      body: JSON.stringify({ tournamentId: id }),
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Tells whoever plays the tournament to read D1 again: its room (a Sit & Go) or its coordinator (twice when it does not answer). */
export async function reloadTournament(env: Env, t: { id: string; format?: string | null; tableId: string | null }) {
  if (t.format === 'mtt') return (await coordinatorCall(env, t.id, 'reload')) ?? (await coordinatorCall(env, t.id, 'reload'));
  return reloadRoom(env, t.tableId);
}

/** Whether multi-table tournaments may be opened and started (MTT_ENABLED, off unless set). */
export const mttEnabled = (env: Pick<Env, 'MTT_ENABLED'>) => env.MTT_ENABLED === '1';

/**
 * What a tournament opened now gets as `record_hands` (TOURNAMENT_HANDS_ENABLED, off unless set): 1 or 0, safe to put
 * into SQL as it is. Fixed at opening so that a tournament's hands are recorded whole or not at all.
 */
export const recordHandsSql = (env: Pick<Env, 'TOURNAMENT_HANDS_ENABLED'>): '1' | '0' => (env.TOURNAMENT_HANDS_ENABLED === '1' ? '1' : '0');

/** A random whole number from 0 to n − 1 (crypto). */
const cryptoRand: Rand = (n) => {
  const r = new Uint32Array(1);
  crypto.getRandomValues(r);
  return r[0]! % n;
};

export interface StartOptions {
  /** The operator who started it (null: the automatic start). */
  actorId: string | null;
  /** The automatic start: never refuses (it reports why it did not start) and starts only an open registration with every seat taken. */
  auto: boolean;
  /** The version the operator was looking at: a change meanwhile is a conflict. */
  baseVersion?: number;
  /** The request's or the cron run's, to send the start's pushes in the background (without it the minute cron sends them). */
  ctx?: Pick<ExecutionContext, 'waitUntil'>;
}

export interface StartResult {
  started: boolean;
  /** Why an automatic start did not happen. */
  reason?: 'not_found' | 'state' | 'maintenance' | 'ineligible' | 'not_full' | 'busy';
  tableId: string | null;
  players: number;
  /** Registrations dropped because their member no longer qualified. */
  dropped: { userId: string; reason: string }[];
  /** The room answered the reload (when not, it seats the players the first time anyone opens it). */
  roomConfirmed: boolean;
}

/**
 * The tournament pages read a tournament again: its `tournament.changed` (public, the id alone), for the batch of the
 * change (opened, registration, a start, a cancel, a pause), written right after the statement that makes it (IF_CHANGED)
 * so it is there exactly when the change is, whatever happens after the commit.
 */
export function tournamentTold(db: D1Database, id: string, now: number) {
  const row = outboxToAll({ scope: 'lobby', type: 'tournament.changed', resourceId: id }, now);
  return { row, statement: realtimeOutboxStatement(db, row, IF_CHANGED) };
}

/**
 * A tournament change committed with its tournamentTold row: the row is sent now, in the background, never failing the
 * change (without `ctx`, or a hub that misses it, the minute cron sends it). The console's tournament pages hear of it
 * too, with its version (admin.monitor.changed).
 */
export function tournamentChanged(env: Env, id: string, told: RealtimeOutboxRow, ctx: Pick<ExecutionContext, 'waitUntil'> | undefined) {
  ctx?.waitUntil(sendOutboxNow(env, [told]).catch((err) => console.warn('realtime tournament change not sent', errorText(err))));
  ctx?.waitUntil(adminTournamentChanged(env, id).catch((err) => console.warn('admin monitor tournament publish failed', errorText(err))));
}

/** Tries before giving up on a roster that keeps changing (each registration changes it). */
const START_ATTEMPTS = 4;

interface StartRow {
  id: string;
  name: string;
  status: TournamentStatus;
  capacity: number;
  minPlayers: number;
  startStack: number;
  levels: string;
  turnSeconds: number;
  minHands: number;
  requireVerified: number;
  version: number;
  roster: number;
  format: string;
  tableSeats: number;
  isPrivate: number;
}

/**
 * Starts a tournament (docs/TOURNAMENT.md "시작"): reads every registration's eligibility from D1 again (dropping those
 * who lost it), checks the number of players, and in one batch moves the tournament to `running` — only from the version
 * and roster it read — opens its table, seats the players at random seats with the starting stack and sends each the
 * start notice. A second start, from any path, finds the tournament running and is refused (or, automatic, does
 * nothing). Then tells the room to read it; a room that does not answer seats them the first time it is opened.
 */
export async function startTournament(env: Env, id: string, opts: StartOptions): Promise<StartResult> {
  const db = env.DB;
  const dropped: StartResult['dropped'] = [];
  const no = (reason: NonNullable<StartResult['reason']>): StartResult => ({ started: false, reason, tableId: null, players: 0, dropped, roomConfirmed: false });
  // Ids are made here (newTournamentId); the table id below is written into the batch's conditions.
  if (!TOURNAMENT_ID.test(id)) {
    if (opts.auto) return no('not_found');
    fail(404, 'tournament_not_found', 'tournament not found');
  }
  for (let attempt = 0; attempt < START_ATTEMPTS; attempt++) {
    const now = Date.now();
    const t = await db
      .prepare(
        `SELECT id, name, status, capacity, min_players AS minPlayers, start_stack AS startStack, levels, turn_seconds AS turnSeconds,
                min_hands AS minHands, require_verified AS requireVerified, version, roster, format, table_seats AS tableSeats, is_private AS isPrivate
           FROM tournaments WHERE id = ?1`,
      )
      .bind(id)
      .first<StartRow>();
    if (!t) {
      if (opts.auto) return no('not_found');
      fail(404, 'tournament_not_found', 'tournament not found');
    }
    // One whose registration an operator closed is theirs to start.
    if (t.status !== 'registering' && (opts.auto || t.status !== 'closed')) {
      if (opts.auto) return no('state');
      if (t.status === 'cancelled') fail(409, 'tournament_state', 'the tournament was cancelled', { status: t.status });
      fail(409, 'tournament_started', 'the tournament has already started', { status: t.status });
    }
    if (opts.baseVersion !== undefined && t.version !== opts.baseVersion) fail(409, 'tournament_conflict', 'the tournament changed meanwhile', { version: t.version, status: t.status });
    const mtt = t.format === 'mtt';
    if (mtt && !mttEnabled(env)) {
      if (opts.auto) return no('state');
      fail(409, 'mtt_disabled', 'multi-table tournaments are not enabled');
    }
    const m = await currentMaintenance(db, now);
    if (m?.active) {
      if (opts.auto) return no('maintenance');
      fail(503, 'maintenance', 'service maintenance: no new games until it ends', { endsAt: m.endsAt });
    }
    const { results } = await db
      .prepare(
        `SELECT e.user_id AS userId, u.status, u.is_bot AS isBot, u.email_verified_at IS NOT NULL AS verified,
                ${HANDS_SQL('e.user_id', '?2')} AS hands, ${ELSEWHERE_SQL('e.user_id')} AS elsewhere
           FROM tournament_entries e JOIN users u ON u.id = e.user_id
          WHERE e.tournament_id = ?1 AND e.status = 'registered'
          ORDER BY e.registered_at, e.user_id`,
      )
      .bind(id, t.minHands)
      .all<MemberFacts & { userId: string }>();
    const rules = { minHands: t.minHands, requireVerified: t.requireVerified === 1 };
    const lost = results.flatMap((e) => {
      const why = ineligible(e, rules);
      return why ? [{ userId: e.userId, reason: why.reason }] : [];
    });
    if (lost.length > 0) {
      const open = `EXISTS (SELECT 1 FROM tournaments WHERE id = ?1 AND status IN ('registering', 'closed'))`;
      const changed = tournamentTold(db, id, now);
      const res = await db.batch([
        ...lost.map((l) =>
          db.prepare(`UPDATE tournament_entries SET status = 'dropped', updated_at = ?3 WHERE tournament_id = ?1 AND user_id = ?2 AND status = 'registered' AND ${open}`).bind(id, l.userId, now),
        ),
        db.prepare(`UPDATE tournaments SET roster = roster + 1, updated_at = ?2 WHERE id = ?1 AND status IN ('registering', 'closed')`).bind(id, now),
        changed.statement,
      ]);
      dropped.push(...lost);
      if (res.at(-2)?.meta.changes) tournamentChanged(env, id, changed.row, opts.ctx);
      // The automatic start keeps registration open for the seats this freed.
      if (opts.auto) return no('ineligible');
      continue;
    }
    const seatCount = mtt ? t.tableSeats : tournamentSeats(t.capacity);
    const players = results.slice(0, mtt ? t.capacity : Math.min(t.capacity, seatCount));
    if (opts.auto ? players.length < t.capacity : players.length < t.minPlayers) {
      if (opts.auto) return no('not_full');
      fail(409, 'tournament_not_ready', 'not enough eligible players', { eligible: players.length, minPlayers: t.minPlayers, dropped });
    }
    const levels = parseLevels(t.levels);
    const first = levels[0];
    if (!first) fail(500, 'tournament_structure_invalid', 'the tournament has no blind levels');
    // A Sit & Go plays at its one table (tournaments.table_id); a multi-table tournament at tables naming it
    // (tables.tournament_id), dealt round them in turn, its coordinator seating everyone from then on.
    const tableIds = mtt ? Array.from({ length: mttTableCount(players.length, seatCount) }, (_, k) => `mtt-${id}-${k + 1}`) : [`sng-${id}`];
    const tableId = mtt ? null : tableIds[0]!;
    const seating = mttDeal(
      shuffledWith(
        players.map((p) => p.userId),
        cryptoRand,
      ),
      seatCount,
      tableIds,
      cryptoRand,
    );
    const started = `tn.status = 'running' AND ${tableId ? `tn.table_id = '${tableId}'` : 'tn.table_id IS NULL'} AND tn.started_at = ${now}`;
    const mine = `EXISTS (SELECT 1 FROM tournaments tn WHERE tn.id = ?1 AND ${started})`;
    const told = tournamentNoticeTold(db, id, 'started', now);
    const changed = tournamentTold(db, id, now);
    // The players qualify when the batch commits, not only when they were read above: a suspension (or a seat taken in
    // another tournament, a verification taken back) in between changes neither the version nor the roster, so the
    // start is conditional on it too and looks again (dropping that player) when it no longer holds. Hands played only
    // grow, so they are not read again.
    const res = await db.batch([
      db
        .prepare(
          `UPDATE tournaments SET status = 'running', version = version + 1, table_id = ?2, started_at = ?3, level = 0, level_ends_at = NULL,
                  level_left_ms = CASE WHEN json_array_length(levels) > 1 THEN level_ms ELSE NULL END, paused_at = ?3, pause_requested = 0,
                  pause_changed_at = NULL, players_left = ?4, hands = 0, room_seen_at = NULL, tables_left = ?9, join_code_hash = NULL, updated_at = ?3
            WHERE id = ?1 AND status IN ('registering', 'closed') AND roster = ?5 AND version = ?6
              AND NOT EXISTS (SELECT 1 FROM json_each(?7) p LEFT JOIN users u ON u.id = p.value
                               WHERE u.id IS NULL OR u.status != 'active' OR u.is_bot != 0 OR (?8 = 1 AND u.email_verified_at IS NULL)
                                  OR ${ELSEWHERE_SQL('u.id')})`,
        )
        .bind(id, tableId, now, players.length, t.roster, t.version, JSON.stringify(players.map((p) => p.userId)), t.requireVerified, mtt ? tableIds.length : null),
      changed.statement,
      // A private tournament's table is private too: only its players watch it (the room checks it).
      ...tableIds.map((tid, k) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds, is_private, allow_spectators,
                    entry_blocked, room_type, bots_enabled, tournament_id, created_by, created_at, updated_at, bgm_id)
             SELECT ?2, ?3, ?10, ?4, ?5, ?6, ?6, ?7, ?11, 1, 1, 'tournament', 0, ?12, ?8, ?9, ?9, (SELECT bgm_id FROM tournaments WHERE id = ?1) WHERE ${mine}`,
          )
          .bind(id, tid, mtt ? `${t.name} #${k + 1}` : t.name, first.sb, first.bb, t.startStack, t.turnSeconds, opts.actorId, now, seatCount, t.isPrivate ? 1 : 0, mtt ? id : null),
      ),
      ...seating.map((p) =>
        db
          .prepare(
            `UPDATE tournament_entries SET status = 'playing', seat_index = ?3, stack = ?4, table_id = ?6, updated_at = ?5
              WHERE tournament_id = ?1 AND user_id = ?2 AND status = 'registered' AND ${mine}`,
          )
          .bind(id, p.userId, p.seat, t.startStack, now, mtt ? p.table : null),
      ),
      // Nobody else can be registered (the roster did not change); never leave a registration behind a started tournament.
      db.prepare(`UPDATE tournament_entries SET status = 'dropped', updated_at = ?2 WHERE tournament_id = ?1 AND status = 'registered' AND ${mine}`).bind(id, now),
      tournamentNotice(db, t, 'started', ['playing'], started, now),
      told.statement,
    ]);
    // The tournament changed (another start, a cancel, a registration closed or opened) or a registration came or went:
    // look again (a start that already happened is refused at the top).
    if (!res[0]?.meta.changes) continue;
    told.send(env, opts.ctx, res[res.length - 2]);
    tournamentChanged(env, id, changed.row, opts.ctx);
    // A multi-table tournament's coordinator first (it seats the tables from D1), then each table; a table that does
    // not answer calls the coordinator the first time it is opened.
    const live = mtt ? !!(await reloadTournament(env, { id, format: 'mtt', tableId: null })) && (await Promise.all(tableIds.map((tid) => reloadRoom(env, tid)))).every(Boolean) : !!(await reloadRoom(env, tableId));
    // After the start is saved, never with it: a push that can't be queued leaves the start as it is.
    await queuePush(
      env,
      [
        outboxForEntries(db, {
          tournamentId: id,
          type: 'tournament_start',
          statuses: ['playing'],
          prefix: 'tournament_start',
          url: tableId ? `/table/${tableId}` : `/tournaments/${id}`,
          guard: started,
          now,
          night: isKstNight(now),
        }),
      ],
      opts.ctx,
    );
    return { started: true, tableId, players: players.length, dropped, roomConfirmed: live };
  }
  if (opts.auto) return no('busy');
  fail(409, 'tournament_conflict', 'registrations kept changing; try again');
}
