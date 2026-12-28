/**
 * A member's own notes about other players (player_notes): a colour, a memo, or both. Only the member who wrote one
 * reads it: every query is keyed by the signed-in member, no admin route, room message or player card reads the table,
 * and nothing here logs a note. A note may be about any member, one either side blocked or a suspended one too (they
 * may sit at one table), and no answer tells that they are. The row goes when both parts are empty, and with either
 * account (routes/auth.ts).
 */
import { PLAYER_NOTES_MAX, type NoteColor, type PlayerMarkDto, type PlayerNoteDto, type PlayerNoteInput, type PlayerNoteQuery } from '@jc/types';
import { containsSql } from './search';

interface NoteRow {
  color: NoteColor | null;
  memo: string | null;
  rev: number;
  updated_at: number;
}
const EMPTY: PlayerNoteDto = { color: null, memo: null, rev: 0, updatedAt: null };
const toNote = (r: NoteRow | null | undefined): PlayerNoteDto =>
  r && (r.color !== null || r.memo !== null) ? { color: r.color, memo: r.memo, rev: r.rev, updatedAt: r.updated_at } : EMPTY;

const NOTE_SELECT = 'SELECT color, memo, rev, updated_at FROM player_notes WHERE user_id = ?1 AND subject_id = ?2';

export async function readPlayerNote(db: D1Database, userId: string, subjectId: string): Promise<PlayerNoteDto> {
  return toNote(await db.prepare(NOTE_SELECT).bind(userId, subjectId).first<NoteRow>());
}

export type PlayerNoteSave =
  | { ok: true; note: PlayerNoteDto }
  | { ok: false; code: 'player_not_found' | 'note_limit' }
  | { ok: false; code: 'note_conflict'; note: PlayerNoteDto };

/** A memo's revision: a random number of 48 bits, never 0. Only ever compared for being the same. */
function newRev(): number {
  const [a = 0, b = 0] = crypto.getRandomValues(new Uint32Array(2));
  return (a % 2 ** 16) * 2 ** 32 + b + 1;
}

/**
 * Saves what `input` changes, in one statement: the colour as sent, the memo only over the revision it was written on.
 * Every memo gets a new random revision, so an editor left open on a deleted note never matches one written after it,
 * however soon. A note left with neither part is deleted in the same batch.
 */
export async function savePlayerNote(db: D1Database, userId: string, subjectId: string, input: PlayerNoteInput, now = Date.now()): Promise<PlayerNoteSave> {
  const color = input.color ?? null;
  const memo = input.memo?.trim() || null;
  const rev = input.rev ?? 0;
  const [up, , cur] = await db.batch([
    db
      .prepare(
        `INSERT INTO player_notes (user_id, subject_id, color, memo, rev, created_at, updated_at)
         SELECT ?1, ?2, ?4, ?6, CASE WHEN ?6 IS NULL THEN 0 ELSE ?10 END, ?8, ?8
         WHERE ?1 != ?2
           -- A save that started before either account was withdrawn writes nothing after it.
           AND EXISTS (SELECT 1 FROM users WHERE id = ?1 AND status != 'deleted')
           AND EXISTS (SELECT 1 FROM users WHERE id = ?2 AND status != 'deleted' AND is_bot = 0)
           AND (EXISTS (SELECT 1 FROM player_notes WHERE user_id = ?1 AND subject_id = ?2)
             OR (?7 = 0 AND (?4 IS NOT NULL OR ?6 IS NOT NULL) AND (SELECT COUNT(*) FROM player_notes WHERE user_id = ?1) < ?9))
         ON CONFLICT (user_id, subject_id) DO UPDATE SET
           color = CASE WHEN ?3 = 1 THEN ?4 ELSE color END,
           memo = CASE WHEN ?5 = 1 THEN ?6 ELSE memo END,
           rev = CASE WHEN ?5 = 1 THEN ?10 ELSE rev END,
           updated_at = ?8
         WHERE ?5 = 0 OR rev = ?7
         RETURNING color, memo, rev, updated_at`,
      )
      .bind(userId, subjectId, input.color === undefined ? 0 : 1, color, input.memo === undefined ? 0 : 1, memo, rev, now, PLAYER_NOTES_MAX, newRev()),
    db.prepare('DELETE FROM player_notes WHERE user_id = ?1 AND subject_id = ?2 AND color IS NULL AND memo IS NULL').bind(userId, subjectId),
    db.prepare(NOTE_SELECT).bind(userId, subjectId),
  ]);
  const saved = (up!.results as NoteRow[])[0];
  if (saved) return { ok: true, note: toNote(saved) };
  const note = toNote((cur!.results as NoteRow[])[0]);
  if (note.updatedAt !== null) return { ok: false, code: 'note_conflict', note };
  // Clearing what is already gone.
  if (color === null && memo === null) return { ok: true, note };
  const why = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM users WHERE id = ?2 AND id != ?1 AND status != 'deleted' AND is_bot = 0) AS found,
              (SELECT COUNT(*) FROM player_notes WHERE user_id = ?1) AS n`,
    )
    .bind(userId, subjectId)
    .first<{ found: number; n: number }>();
  if (!why?.found) return { ok: false, code: 'player_not_found' };
  if (rev === 0 && why.n >= PLAYER_NOTES_MAX) return { ok: false, code: 'note_limit' };
  return { ok: false, code: 'note_conflict', note };
}

export async function deletePlayerNote(db: D1Database, userId: string, subjectId: string): Promise<void> {
  await db.prepare('DELETE FROM player_notes WHERE user_id = ?1 AND subject_id = ?2').bind(userId, subjectId).run();
}

/** Everyone the member has a note about, for the marks at a table: at most PLAYER_NOTES_MAX, without the memos. */
export async function playerMarks(db: D1Database, userId: string): Promise<PlayerMarkDto[]> {
  const { results } = await db.prepare('SELECT subject_id AS id, color FROM player_notes WHERE user_id = ?1').bind(userId).all<PlayerMarkDto>();
  return results.map((r) => ({ id: r.id, color: r.color }));
}

export interface PlayerNoteRow {
  id: string;
  nickname: string;
  avatarUrl: string | null;
  role: string;
  status: string;
  vipColor: string | null;
  note: PlayerNoteDto;
}

/** The member's notes, newest change first, with the players as they are now. */
export async function listPlayerNotes(db: D1Database, userId: string, q: PlayerNoteQuery): Promise<{ rows: PlayerNoteRow[]; more: boolean }> {
  const where = ['n.user_id = ?'];
  const args: unknown[] = [userId];
  if (q.q) {
    where.push(`(${containsSql('u.nickname')} OR ${containsSql('n.memo')})`);
    args.push(q.q, q.q);
  }
  if (q.color) {
    where.push('n.color = ?');
    args.push(q.color);
  }
  if (q.before !== undefined) {
    where.push('(n.updated_at < ? OR (n.updated_at = ? AND n.subject_id < ?))');
    args.push(q.before, q.before, q.beforeId ?? '');
  }
  const { results } = await db
    .prepare(
      `SELECT u.id, u.nickname, u.avatar_url AS avatarUrl, u.role, u.status, u.vip_color AS vipColor, n.color, n.memo, n.rev, n.updated_at
       FROM player_notes n JOIN users u ON u.id = n.subject_id
       WHERE ${where.join(' AND ')}
       ORDER BY n.updated_at DESC, n.subject_id DESC LIMIT ?`,
    )
    .bind(...args, q.limit + 1)
    .all<Omit<PlayerNoteRow, 'note'> & NoteRow>();
  const rows = results.slice(0, q.limit).map((r) => ({
    id: r.id,
    nickname: r.nickname,
    avatarUrl: r.avatarUrl,
    role: r.role,
    status: r.status,
    vipColor: r.vipColor,
    note: toNote(r),
  }));
  return { rows, more: results.length > q.limit };
}
