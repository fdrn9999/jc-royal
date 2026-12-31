/** Members' profile pictures, from our own address (docs/API.md). */
import { avatarPath } from '@jc/types';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env';
import { requireUserQuiet } from '../lib/auth';
import { hold, PictureCopies, pictureGetter, readPicture, release } from '../lib/avatar';
import { fail } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';

/** Pictures one member may have read from outside in a minute: more than the longest list has (MAX_BLOCKS). */
const READS_PER_MINUTE = 600;

export const avatarRoutes = new Hono<AppEnv>();

avatarRoutes.get('/:userId', requireUserQuiet, async (c) => {
  const userId = c.req.param('userId');
  const viewer = c.get('user')!.id;
  const row = await c.env.DB.prepare(`SELECT avatar_url AS address FROM users WHERE id = ?1 AND status = 'active'`).bind(userId).first<{ address: string | null }>();
  if (!row?.address) fail(404, 'not_found', 'no picture');
  const { address } = row;

  const own = new URL(c.req.url);
  const copies = await PictureCopies.of(address, own.origin);
  const copy = await copies.read();
  let picture: { type: string; body: BodyInit | null } | null = null;
  if (copy?.result === 'picture') picture = copy;
  // Its own member may have put it right since: they are not held to a failure that was kept.
  else if (!copy || viewer === userId) {
    await rateLimit(c, `avatar:${viewer}`, READS_PER_MINUTE, 60_000);
    const held = hold(viewer);
    let sending = false;
    try {
      const read = await readPicture(address, [own.hostname, ...ownHosts(c.env)], pictureGetter(c.env), held);
      if (read.result === 'busy') {
        c.header('Retry-After', '5');
        fail(429, 'rate_limited', 'too many pictures at once');
      }
      if (read.result === 'picture') await copies.write(read);
      // Sent from the copy, a slow viewer keeps nothing in our memory. A failure does not replace a picture that
      // another request has read meanwhile.
      const now = await copies.read();
      if (now?.result === 'picture') picture = now;
      else if (read.result === 'picture') {
        picture = { type: read.type, body: read.bytes };
        sending = true;
      } else await copies.write(read);
    } finally {
      // Without a copy it is still in our memory while it is being sent: that place is given back by its time limit.
      if (!sending) release(held);
    }
  }
  if (!picture) fail(404, 'not_found', 'picture not available');

  const current = `${own.pathname}${own.search}` === avatarPath(userId, address);
  c.set('browserCache', `private, max-age=${current ? 3600 : 60}`);
  return c.body(picture.body as ReadableStream, 200, {
    'Content-Type': picture.type,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
});

function ownHosts(env: Env): string[] {
  return [env.APP_ORIGIN, env.ADMIN_ORIGIN, ...(env.ALLOWED_ORIGINS ?? '').split(',')].flatMap((o) => (o && URL.canParse(o.trim()) ? [new URL(o.trim()).hostname] : []));
}
