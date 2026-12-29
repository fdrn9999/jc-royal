/**
 * The member's own hands as a file (GET /api/me/hands/export): the hand list's filters, their own cards, result and notes.
 * No other player's name, cards or notes are read for it.
 */
import { HAND_EXPORT_MAX, type ExportedHand, type HandExportDto, type HandListQuery, type Position } from '@jc/types';
import { toCsv, type Cell } from './csv';
import { handQuery, tagList, tournamentOf } from './handNotes';

/** The big blind the hand was played at: counted with its statistics, or else from its record; NULL without either. */
const PLAYED_BB = `COALESCE(hp.big_blind, CASE WHEN json_valid(h.event_log) THEN json_extract(h.event_log, '$.blinds.bb') END)`;

interface Row {
  id: string;
  endedAt: number;
  tableName: string;
  handNumber: number;
  tournamentId: string | null;
  tournament: string | null;
  bigBlind: number | null;
  position: Position | null;
  holeCards: string;
  board: string;
  pot: number;
  won: number;
  net: number;
  rankClass: string | null;
  bookmarked: number | null;
  tags: number | null;
  memo: string | null;
}

/** The newest `max` hands that `q` asks for, and where the next file goes on when there are more. */
export async function exportHands(db: D1Database, userId: string, q: HandListQuery & { before?: number }, max = HAND_EXPORT_MAX): Promise<{ hands: ExportedHand[]; next: HandExportDto['next'] }> {
  const { sql, args, arg } = handQuery(userId, q);
  const { results } = await db
    .prepare(
      `SELECT hp.hand_id AS id, hp.ended_at AS endedAt, t.name AS tableName, h.hand_number AS handNumber, h.tournament_id AS tournamentId, h.tournament,
         ${PLAYED_BB} AS bigBlind, hp.position, hp.hole_cards AS holeCards, h.board, h.pot_total AS pot, hp.won, hp.net,
         hp.rank_class AS rankClass, n.bookmarked, n.tags, n.memo
       ${sql}
       LIMIT ${arg(max + 1)}`,
    )
    .bind(...args)
    .all<Row>();
  const rows = results.slice(0, max);
  const last = rows.at(-1);
  return { hands: rows.map(exported), next: last && results.length > max ? { before: last.endedAt, beforeId: last.id } : null };
}

function exported(r: Row): ExportedHand {
  const { tournament } = tournamentOf(r);
  return {
    handId: r.id,
    endedAt: new Date(r.endedAt).toISOString(),
    table: r.tableName,
    handNumber: r.handNumber,
    game: tournament?.format ?? 'cash',
    tournamentId: tournament?.id ?? null,
    level: tournament ? tournament.level + 1 : null,
    bigBlind: r.bigBlind,
    position: r.position,
    holeCards: JSON.parse(r.holeCards) as string[],
    board: JSON.parse(r.board) as string[],
    pot: r.pot,
    won: r.won,
    net: r.net,
    netBb: r.bigBlind ? Math.round((r.net / r.bigBlind) * 100) / 100 : null,
    bestHand: r.rankClass,
    bookmarked: r.bookmarked === 1,
    tags: tagList(r.tags ?? 0),
    memo: r.memo,
  };
}

/** The columns' names are the same in every language, so a member's own sheet or script goes on working. */
const COLUMNS: [string, (h: ExportedHand) => Cell][] = [
  ['hand_id', (h) => h.handId],
  ['ended_at_utc', (h) => h.endedAt],
  ['table', (h) => h.table],
  ['hand_number', (h) => h.handNumber],
  ['game', (h) => h.game],
  ['tournament_id', (h) => h.tournamentId],
  ['level', (h) => h.level],
  ['big_blind', (h) => h.bigBlind],
  ['position', (h) => h.position],
  ['hole_cards', (h) => h.holeCards.join(' ')],
  ['board', (h) => h.board.join(' ')],
  ['pot', (h) => h.pot],
  ['won', (h) => h.won],
  ['net', (h) => h.net],
  ['net_bb', (h) => h.netBb],
  ['best_hand', (h) => h.bestHand],
  ['bookmarked', (h) => (h.bookmarked ? 'yes' : '')],
  ['tags', (h) => h.tags.join(' ')],
  ['memo', (h) => h.memo],
];

export const handsCsv = (hands: ExportedHand[]) => toCsv([COLUMNS.map(([name]) => name), ...hands.map((h) => COLUMNS.map(([, cell]) => cell(h)))]);
export const handsJson = (hands: ExportedHand[]) => JSON.stringify({ hands }, null, 1);
