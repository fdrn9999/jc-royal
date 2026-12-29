import {
  PLAY_SESSION_CURVE_MAX,
  PLAY_SESSIONS_PAGE,
  POSITIONS,
  type PlaySessionDto,
  type PlaySessionHandDto,
  type PlaySessionListDto,
  type PlaySessionReportDto,
  type PositionStatsDto,
} from '@jc/types';
import { PLAY_STATS_COLUMNS, playRatios, type PlayStatsRow } from './play-stats';

const SWINGS = 5;

/**
 * The FROM and WHERE of a stay's hands, `hp` and `h`; the arguments are SQL expressions, `to` NULL while seated. A hand
 * belongs to the stay it started in: whoever folds and stands up is cashed out before the hand ends. A table
 * plays one hand at a time, so that is the first one to end there after they left, however long it took. The range on
 * ended_at only lets hp_user_idx find them.
 */
const handsOf = (user: string, table: string, from: string, to: string) => `FROM hand_players hp CROSS JOIN hands h
  WHERE hp.user_id = ${user} AND hp.ended_at >= ${from}
    AND hp.ended_at <= IFNULL((SELECT e.ended_at FROM hands e WHERE e.table_id = ${table} AND e.ended_at >= ${to} ORDER BY e.ended_at LIMIT 1), IFNULL(${to}, 9007199254740991))
    AND hp.tournament_id IS NULL
    AND h.id = hp.hand_id AND h.table_id = ${table} AND h.started_at >= ${from} AND h.started_at < IFNULL(${to}, 9007199254740991)`;

const SESSION_SQL = `SELECT s.id, s.table_id AS tableId, t.name AS tableName, s.created_at AS startedAt, s.closed_at AS endedAt,
    s.buy_in AS buyIn, s.cash_out AS cashOut,
    (SELECT json_object('hands', COUNT(*), 'counted', COUNT(hp.big_blind), 'bbWon', SUM(hp.net * 1.0 / hp.big_blind),
        'minBigBlind', MIN(hp.big_blind), 'maxBigBlind', MAX(hp.big_blind))
      ${handsOf('s.user_id', 's.table_id', 's.created_at', 's.closed_at')}) AS played
  FROM table_sessions s JOIN tables t ON t.id = s.table_id`;

type SessionRow = Pick<PlaySessionDto, 'id' | 'tableId' | 'tableName' | 'startedAt' | 'endedAt' | 'buyIn' | 'cashOut'> & { played: string };

const round2 = (n: number) => Math.round(n * 100) / 100;

function sessionOf({ played, ...s }: SessionRow): PlaySessionDto {
  const p = JSON.parse(played) as Pick<PlaySessionDto, 'hands' | 'counted' | 'bbWon' | 'minBigBlind' | 'maxBigBlind'>;
  return { ...s, net: s.cashOut === null ? null : s.cashOut - s.buyIn, ...p, bbWon: p.bbWon === null ? null : round2(p.bbWon) };
}

/** The member's stays at cash tables, newest first; `before` is the last one of the page before. */
export async function listPlaySessions(db: D1Database, userId: string, q: { before?: string; limit?: number }): Promise<PlaySessionListDto> {
  const n = q.limit ?? PLAY_SESSIONS_PAGE;
  // tsess_user_idx keeps a member's rows in rowid order, the order they sat down in.
  const page = db
    .prepare(
      `${SESSION_SQL} WHERE s.user_id = ?1 ${q.before === undefined ? '' : 'AND s.rowid < (SELECT rowid FROM table_sessions WHERE id = ?2 AND user_id = ?1)'}
       ORDER BY s.rowid DESC LIMIT ?3`,
    )
    .bind(userId, q.before ?? null, n + 1);
  const rows = (await page.all<SessionRow>()).results;
  return { sessions: rows.slice(0, n).map(sessionOf), more: rows.length > n };
}

/** One stay with its statistics, curve and largest hands; null when the member has no such stay. */
export async function playSessionReport(db: D1Database, userId: string, id: string): Promise<PlaySessionReportDto | null> {
  const row = await db.prepare(`${SESSION_SQL} WHERE s.id = ?1 AND s.user_id = ?2`).bind(id, userId).first<SessionRow>();
  if (!row) return null;
  const s = sessionOf(row);
  const hands = handsOf('?1', '?2', '?3', '?4');
  const read = (sql: string) => db.prepare(sql).bind(userId, s.tableId, s.startedAt, s.endedAt);
  const [sumR, posR, curveR, swingR] = await db.batch([
    read(`SELECT ${PLAY_STATS_COLUMNS}, COUNT(*) AS hands, COALESCE(SUM(net), 0) AS handsNet, SUM(net * 1.0 / big_blind) AS bbWon,
        MIN(big_blind) AS minBigBlind, MAX(big_blind) AS maxBigBlind, COUNT(pot_won) AS wonOf, COALESCE(SUM(pot_won > 0), 0) AS won ${hands}`),
    read(`SELECT position, COUNT(*) AS hands, COALESCE(SUM(vpip), 0) AS vpip, COALESCE(SUM(pfr), 0) AS pfr, SUM(net) AS net,
        COUNT(big_blind) AS counted, COALESCE(SUM(net * 1.0 / big_blind), 0) AS bbWon ${hands} AND position IS NOT NULL GROUP BY position`),
    // Every step-th hand counted back from the last one, so the curve ends where the session does.
    read(`SELECT hand, endedAt, net FROM (
        SELECT ROW_NUMBER() OVER played AS hand, hp.ended_at AS endedAt, SUM(hp.net) OVER played AS net, COUNT(*) OVER () AS n ${hands}
        WINDOW played AS (ORDER BY h.started_at, h.hand_number ROWS UNBOUNDED PRECEDING))
      WHERE (n - hand) % ((n + ${PLAY_SESSION_CURVE_MAX - 1}) / ${PLAY_SESSION_CURVE_MAX}) = 0 ORDER BY hand`),
    read(`SELECT h.id, h.hand_number AS handNumber, hp.ended_at AS endedAt, hp.net, hp.hole_cards AS holeCards, hp.position ${hands}
        AND hp.net <> 0 ORDER BY ABS(hp.net) DESC, h.started_at LIMIT ${SWINGS}`),
  ]);
  const sum = sumR!.results[0] as PlayStatsRow & Record<'hands' | 'handsNet' | 'wonOf' | 'won', number> & Pick<PlaySessionDto, 'bbWon' | 'minBigBlind' | 'maxBigBlind'>;
  const bb100 = (bbWon: number, counted: number) => (counted > 0 ? round2((bbWon / counted) * 100) : null);
  type PosRow = Omit<PositionStatsDto, 'bb100'> & { bbWon: number };
  const byPos = new Map((posR!.results as PosRow[]).map((r) => [r.position, r]));
  return {
    ...s,
    ...playRatios(sum),
    // One reading for everything the hands say: a hand may have ended since the row above was read.
    hands: sum.hands,
    bbWon: sum.bbWon === null ? null : round2(sum.bbWon),
    minBigBlind: sum.minBigBlind,
    maxBigBlind: sum.maxBigBlind,
    handsNet: sum.handsNet,
    won: { n: sum.won, of: sum.wonOf },
    bb100: bb100(sum.bbWon ?? 0, sum.counted),
    positions: POSITIONS.map((position) => {
      const { bbWon, ...r } = byPos.get(position) ?? { hands: 0, vpip: 0, pfr: 0, net: 0, counted: 0, bbWon: 0 };
      return { ...r, position, bb100: bb100(bbWon, r.counted) };
    }),
    curve: curveR!.results as PlaySessionReportDto['curve'],
    swings: (swingR!.results as (Omit<PlaySessionHandDto, 'holeCards'> & { holeCards: string })[]).map((h) => ({ ...h, holeCards: JSON.parse(h.holeCards) as string[] })),
  };
}
