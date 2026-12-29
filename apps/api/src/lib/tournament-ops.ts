import { tournamentRecovery, type OpsSeverity, type TournamentRecoveryCode, type TournamentStatus } from '@jc/types';
import type { Env } from '../env';
import { errorText } from './log';
import type { Observation } from './ops-watch';
import { startTournament } from './tournament';

/**
 * What the minute cron does for tournaments: the persistent alerts of those that need an operator (docs/TOURNAMENT.md
 * "복구 필요 표시"), and the automatic starts that did not happen ("시작").
 */

/** The most tournaments one check reads. */
export const TOURNAMENT_SCAN_MAX = 500;

/**
 * How serious each state is. A clock that stands (as a rule everyone still in is away) and a table left open after the
 * end keep nobody from playing: warnings. In the others the tournament does not do what it should.
 */
const SEVERITY: Record<TournamentRecoveryCode, OpsSeverity> = {
  room_silent: 'error',
  pause_stuck: 'error',
  resume_stuck: 'error',
  stalled: 'warning',
  table_open: 'warning',
  start_stuck: 'error',
  table_stuck: 'error',
};

/**
 * For a running multi-table tournament `tn`: when the table that has waited longest finished its last hand. A hand changes
 * the stack of whoever won or lost it, and a player moved to a table is written then too, so the newest entry of each
 * table says when something last happened there; a pause's time does not count (coordinator.ts writes them at its end).
 */
export const TABLE_IDLE_SQL = `CASE WHEN tn.format = 'mtt' AND tn.status = 'running' THEN
  (SELECT MAX(e.updated_at) AS at FROM tournament_entries e WHERE e.tournament_id = tn.id AND e.status = 'playing' GROUP BY e.table_id ORDER BY at LIMIT 1) END`;

/**
 * The status of tournament `tn`'s table (`tt`, joined by tn.table_id). A multi-table one's row names no table, its tables
 * name it: the status of one that is not closed (null: all are).
 */
export const TABLE_STATUS_SQL = `CASE WHEN tn.format = 'mtt'
  THEN (SELECT t.status FROM tables t WHERE t.tournament_id = tn.id AND t.status != 'closed' LIMIT 1) ELSE tt.status END`;

interface Row {
  id: string;
  status: TournamentStatus;
  capacity: number;
  auto_start: number;
  pause_requested: number;
  pause_changed_at: number | null;
  paused_at: number | null;
  room_seen_at: number | null;
  started_at: number | null;
  ended_at: number | null;
  updated_at: number;
  table_status: string | null;
  registered: number;
  format: string;
  table_seats: number;
  turn_seconds: number;
  idle_since: number | null;
}

/**
 * The tournaments that need an operator now, for the minute check (ops-watch.ts): one problem for each tournament and
 * recovery code, by the rule that gives the console's list its codes (tournamentRecovery). Each names its tournament by
 * the id alone: the name of a private one is for its members.
 *
 * Read are the tournaments registering or running (by status) and those at a tournament table not closed yet (by table),
 * so one that is over costs nothing once its table is closed. The scope goes into `checked`, unless the read was cut at
 * its limit: the alerts of the tournaments it did not see are left open. In random order, so that with more of them than
 * that no tournament stays unread: another check takes others.
 */
export async function watchTournaments(d1: D1Database, now: number, checked: Set<string>): Promise<Observation[]> {
  const { results } = await d1
    .prepare(
      `SELECT tn.id, tn.status, tn.capacity, tn.auto_start, tn.pause_requested, tn.pause_changed_at, tn.paused_at, tn.room_seen_at, tn.started_at,
         COALESCE(tn.finished_at, tn.aborted_at) AS ended_at, tn.updated_at, ${TABLE_STATUS_SQL} AS table_status,
         CASE WHEN tn.status = 'registering' AND tn.auto_start = 1
           THEN (SELECT COUNT(*) FROM tournament_entries e WHERE e.tournament_id = tn.id AND e.status = 'registered') ELSE 0 END AS registered,
         tn.format, tn.table_seats, tn.turn_seconds, ${TABLE_IDLE_SQL} AS idle_since
       FROM tournaments tn LEFT JOIN tables tt ON tt.id = tn.table_id
       WHERE tn.status IN ('registering', 'running')
         OR tn.table_id IN (SELECT id FROM tables WHERE status IN ('open', 'closing') AND room_type = 'tournament')
         OR tn.id IN (SELECT tournament_id FROM tables WHERE status IN ('open', 'closing') AND room_type = 'tournament' AND tournament_id IS NOT NULL)
       ORDER BY random() LIMIT ${TOURNAMENT_SCAN_MAX}`,
    )
    .all<Row>();
  if (results.length < TOURNAMENT_SCAN_MAX) checked.add('tournaments');
  else console.warn(`tournament check cut at ${TOURNAMENT_SCAN_MAX} tournaments`);
  return results.flatMap((t) =>
    tournamentRecovery(
      {
        status: t.status,
        pauseRequested: t.pause_requested === 1,
        pauseChangedAt: t.pause_changed_at,
        pausedAt: t.paused_at,
        roomSeenAt: t.room_seen_at,
        startedAt: t.started_at,
        endedAt: t.ended_at,
        tableStatus: t.table_status,
        autoStart: t.auto_start === 1,
        registered: t.registered,
        capacity: t.capacity,
        updatedAt: t.updated_at,
        ...(t.format === 'mtt' ? { mtt: { idleSince: t.idle_since, tableSeats: t.table_seats, turnSeconds: t.turn_seconds } } : {}),
      },
      now,
    ).map((issue) => ({
      code: 'tournament_issue' as const,
      severity: SEVERITY[issue],
      tableId: null,
      detail: { issue, tournament: t.id },
      // A resume after a long pause, or the end of a long maintenance, leaves the clock standing until the next hand.
      confirm: issue === 'stalled',
    })),
  );
}

/** The most automatic starts one run makes up for. */
export const START_RETRY_MAX = 10;

/** The registration that takes the last seat starts the tournament itself: one that changed this lately is left to it. */
const START_RETRY_AFTER_MS = 10_000;

/**
 * And one whose last registration is longer ago than this is left to an operator (its start_stuck alert stays): those in it
 * have most likely gone, nobody can leave once it has started, and one with everybody away never ends. A later change of
 * the tournament (a new join code, its registration closed and opened again) does not say that they are back.
 */
const START_RETRY_FOR_MS = 6 * 60 * 60_000;

/**
 * Starts the full tournaments that did not start when their last seat was taken (D1 failed, the request was cut off, a
 * maintenance had begun), as that registration would have: the same start, which lets one of two at once through. It
 * goes by what D1 says each minute, so it tries again until the tournament has started, was closed or cancelled, has a
 * seat free, or START_RETRY_FOR_MS have passed since its last registration. In random order, so that those that cannot
 * start never keep the same others waiting. Returns the ids of those it started.
 */
export async function retryStarts(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, now = Date.now()): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT tn.id FROM tournaments tn
      WHERE tn.status = 'registering' AND tn.auto_start = 1 AND tn.updated_at < ?1
        AND (SELECT COUNT(*) >= tn.capacity AND MAX(e.registered_at) >= ?2 FROM tournament_entries e WHERE e.tournament_id = tn.id AND e.status = 'registered')
      ORDER BY random() LIMIT ${START_RETRY_MAX}`,
  )
    .bind(now - START_RETRY_AFTER_MS, now - START_RETRY_FOR_MS)
    .all<{ id: string }>();
  const started: string[] = [];
  for (const { id } of results) {
    try {
      if ((await startTournament(env, id, { actorId: null, auto: true, ctx })).started) started.push(id);
    } catch (err) {
      console.error('automatic tournament start failed', id, errorText(err));
    }
  }
  return started;
}
