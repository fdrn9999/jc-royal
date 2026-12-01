import { inboxStatement } from '@jc/db';

/**
 * Gives a member a new password if what it was asked with still holds as it is written (a reset link still open, or the
 * password the request was checked against), and with it, in one batch: their other reset links end, so no link sent
 * before can replace it, the devices are signed out (but `keep`, the one it was changed on), and the bell keeps it (an
 * account security item: 90 days, not removable). False: overtaken meanwhile, nothing was changed.
 */
export async function setPassword(
  d1: D1Database,
  p: { userId: string; newHash: string; now: number; with: { resetHash: string } | { currentHash: string }; keep?: string },
): Promise<boolean> {
  const byLink = 'resetHash' in p.with;
  const holds = byLink ? 'EXISTS (SELECT 1 FROM password_resets WHERE token_hash = ?4 AND user_id = ?3 AND used_at IS NULL AND expires_at > ?2)' : 'password_hash = ?4';
  // The new hash carries its own salt: it is there only when the first statement of this batch wrote it.
  const written = (at: number) => `EXISTS (SELECT 1 FROM users WHERE id = ?${at} AND password_hash = ?${at + 1})`;
  const mine = [p.userId, p.newHash];
  const [set] = await d1.batch([
    d1.prepare(`UPDATE users SET password_hash = ?1, updated_at = ?2 WHERE id = ?3 AND ${holds}`).bind(p.newHash, p.now, p.userId, 'resetHash' in p.with ? p.with.resetHash : p.with.currentHash),
    d1.prepare(`UPDATE password_resets SET used_at = ?3 WHERE user_id = ?1 AND used_at IS NULL AND ${written(1)}`).bind(...mine, p.now),
    d1.prepare(`DELETE FROM sessions WHERE user_id = ?1 AND id IS NOT ?3 AND ${written(1)}`).bind(...mine, p.keep ?? null),
    inboxStatement(
      d1,
      p.userId,
      { kind: 'security', key: `security:password:${crypto.randomUUID()}`, params: { event: byLink ? 'password_reset' : 'password_change' }, now: p.now },
      { sql: written(9), params: mine },
    ),
  ]);
  return set!.meta.changes > 0;
}
