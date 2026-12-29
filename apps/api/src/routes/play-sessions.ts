import { PLAY_SESSIONS_MAX, PLAY_SESSIONS_PAGE } from '@jc/types';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { fail } from '../lib/http';
import { listPlaySessions, playSessionReport } from '../lib/playSessions';
import { rateLimit } from '../lib/rate-limit';

/** /api/me/play-sessions: the member's own stays at cash tables (lib/playSessions.ts), and nobody else's. */
export const playSessionRoutes = new Hono<AppEnv>()
  .use('*', requireUser)
  .get('/', async (c) => {
    const uid = c.var.user!.id;
    await rateLimit(c, `play-sessions:${uid}`, 30, 60_000);
    const limit = Math.min(Math.max(Math.trunc(Number(c.req.query('limit'))) || PLAY_SESSIONS_PAGE, 1), PLAY_SESSIONS_MAX);
    return c.json(await listPlaySessions(c.env.DB, uid, { before: c.req.query('before') || undefined, limit }));
  })
  /** 404 not_found for any other id, another member's included. */
  .get('/:id', async (c) => {
    const uid = c.var.user!.id;
    await rateLimit(c, `play-session:${uid}`, 30, 60_000);
    const report = await playSessionReport(c.env.DB, uid, c.req.param('id'));
    if (!report) fail(404, 'not_found', 'session not found');
    return c.json(report);
  });
