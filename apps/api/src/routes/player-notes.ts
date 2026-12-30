/**
 * The signed-in member's own notes about other players (lib/playerNotes.ts, docs/SOCIAL.md "플레이어 메모"). Every answer is
 * the writer's own; nothing written here is counted, logged or audited. An answer is the same whether or not the player
 * is blocked, blocks the member or is suspended.
 */
import { MEMBER_HEADER, PlayerNoteInputSchema, PlayerNoteQuerySchema, type PlayerNoteListDto } from '@jc/types';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { badgesFor } from '../lib/badges';
import { fail, parseBody } from '../lib/http';
import { deletePlayerNote, listPlayerNotes, playerMarks, readPlayerNote, savePlayerNote } from '../lib/playerNotes';
import { rateLimit } from '../lib/rate-limit';
import { toPublic } from './social';

export const playerNoteRoutes = new Hono<AppEnv>()
  .use('*', requireUser)
  // For the member whose page asks, not whoever this browser is signed in as by now (MEMBER_HEADER).
  .use('*', async (c, next) => {
    if (c.req.header(MEMBER_HEADER) !== c.var.user!.id) fail(409, 'account_changed', 'another member is signed in now');
    await next();
  })
  /** The notes, newest change first: a text looked for in name and memo, a colour, and the page after `before`/`beforeId`. */
  .get('/', async (c) => {
    const uid = c.var.user!.id;
    await rateLimit(c, `player-notes:${uid}`, 60, 60_000);
    const q = PlayerNoteQuerySchema.safeParse(c.req.query());
    if (!q.success) fail(400, 'bad_request', 'validation failed');
    const { rows, more } = await listPlayerNotes(c.env.DB, uid, q.data);
    const badge = await badgesFor(c, rows.map((r) => r.role));
    return c.json({ notes: rows.map(({ note, ...user }) => ({ user: toPublic(user, badge), note })), more } satisfies PlayerNoteListDto);
  })
  /** Who the member has a note about, with its colour: one read when a table opens. */
  .get('/marks', async (c) => c.json({ marks: await playerMarks(c.env.DB, c.var.user!.id) }))
  .get('/:id', async (c) => c.json(await readPlayerNote(c.env.DB, c.var.user!.id, c.req.param('id'))))
  /**
   * Saves the colour, the memo or both. 404 player_not_found for no such member, a table bot or the member themselves;
   * 409 note_conflict, with the saved note in details, when the memo changed since revision `rev`; 409 note_limit at
   * PLAYER_NOTES_MAX notes.
   */
  .put('/:id', async (c) => {
    const uid = c.var.user!.id;
    await rateLimit(c, `player-note:${uid}`, 60, 60_000);
    const input = await parseBody(c, PlayerNoteInputSchema);
    const r = await savePlayerNote(c.env.DB, uid, c.req.param('id'), input);
    if (r.ok) return c.json(r.note);
    if (r.code === 'note_conflict') return fail(409, 'note_conflict', 'the memo changed since it was opened', { note: r.note });
    if (r.code === 'note_limit') return fail(409, 'note_limit', 'too many notes about players');
    return fail(404, 'player_not_found', 'player not found');
  })
  .delete('/:id', async (c) => {
    const uid = c.var.user!.id;
    await rateLimit(c, `player-note:${uid}`, 60, 60_000);
    await deletePlayerNote(c.env.DB, uid, c.req.param('id'));
    return c.json({ ok: true });
  });
