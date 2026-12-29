/**
 * The notification inbox's rows (schema `notifications`, packages/types/src/inbox.ts): written in the batch of the change
 * an item reports, so the item is there exactly when the change is. The api reads them (apps/api/src/routes/inbox.ts).
 */
import type { OutboxGuard } from './realtime-outbox';

/** A member's own items (InboxKind in @jc/types without everyone's notice and maintenance). */
export type InboxRowKind =
  | 'friend_request'
  | 'friend_accepted'
  | 'dm'
  | 'invite'
  | 'friend_table'
  | 'message'
  | 'tournament_start'
  | 'tournament_cancel'
  | 'tournament_result'
  | 'tournament_invite'
  | 'vip'
  | 'security';

/** How long an item is kept after its last update (then the daily housekeeping deletes it, read or not). */
export const INBOX_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** Account security items are kept longer, and the member cannot remove them earlier. */
export const INBOX_SECURITY_RETENTION_MS = 90 * 24 * 60 * 60_000;

export interface InboxRow {
  kind: InboxRowKind;
  /** The item's identity for the member: the same key again updates the item (see notifications in schema.ts). */
  key: string;
  actorId?: string | null;
  ref?: string | null;
  params?: Record<string, string | number | boolean | null> | null;
  now: number;
}

const expiry = (r: InboxRow) => r.now + (r.kind === 'security' ? INBOX_SECURITY_RETENTION_MS : INBOX_RETENTION_MS);

/**
 * The same key again: one more of it while unread (1 again once it was read), unread, the newest time, actor and facts.
 * The time always moves on, by 1 ms at least: a row is marked read only as of the time it was read back at (apps/api
 * inboxMarkRead), so it is the row's version, and a write in the same millisecond must not keep it.
 * SQLite needs a WHERE in an INSERT … SELECT before ON CONFLICT (else it reads ON as a join's), so there always is one.
 */
const UPSERT = `ON CONFLICT (user_id, key) DO UPDATE SET
      count = CASE WHEN notifications.read_at IS NULL THEN notifications.count + 1 ELSE 1 END,
      actor_id = excluded.actor_id, ref = excluded.ref, params = excluded.params,
      updated_at = MAX(excluded.updated_at, notifications.updated_at + 1), read_at = NULL, expires_at = excluded.expires_at`;

const values = (r: InboxRow) => [r.kind, r.key, r.actorId ?? null, r.ref ?? null, r.params ? JSON.stringify(r.params) : null, r.now, expiry(r)] as const;

/**
 * An item's facts as they are written: one that names a room (`ref`) takes the name from the room itself, as the one the
 * caller read may have been taken away since (a withdrawal, apps/api lib/withdrawal.ts).
 */
const PARAMS = `COALESCE((SELECT json_set(?5, CASE ?1 WHEN 'invite' THEN '$.table' ELSE '$.name' END, t.name)
                         FROM tables t WHERE t.id = ?4 AND ?1 IN ('invite', 'friend_table')), ?5)`;

/**
 * One member's item, for the batch of the change it reports; `guard`: written only when it holds (IF_CHANGED: the
 * statement right before it changed a row). `meta.changes` is 1 when it was written.
 */
export function inboxStatement(d1: D1Database, userId: string, row: InboxRow, guard?: OutboxGuard): D1PreparedStatement {
  return d1
    .prepare(
      `INSERT INTO notifications (id, user_id, kind, key, actor_id, ref, params, count, created_at, updated_at, read_at, expires_at)
       SELECT lower(hex(randomblob(16))), ?8, ?1, ?2, ?3, ?4, ${PARAMS}, 1, ?6, ?6, NULL, ?7 WHERE (${guard?.sql ?? '1'})
       ${UPSERT}`,
    )
    .bind(...values(row), userId, ...(guard?.params ?? []));
}

/**
 * The item for every member a query in the batch finds (`members`: one `user_id` column, run after the change, its
 * values numbered after the row's): the entrants of a tournament, the recipients of a message.
 */
export function inboxForMembers(d1: D1Database, row: InboxRow, members: OutboxGuard): D1PreparedStatement {
  return d1
    .prepare(
      `INSERT INTO notifications (id, user_id, kind, key, actor_id, ref, params, count, created_at, updated_at, read_at, expires_at)
       SELECT lower(hex(randomblob(16))), m.user_id, ?1, ?2, ?3, ?4, ${PARAMS}, 1, ?6, ?6, NULL, ?7 FROM (${members.sql}) m WHERE m.user_id IS NOT NULL
       ${UPSERT}`,
    )
    .bind(...values(row), ...(members.params ?? []));
}

/**
 * The member's items with these keys are read: the thing they are about was opened or answered where it lives (the
 * conversation, the request); `guard`: only when it holds (nothing unread left there).
 */
export function inboxReadStatement(d1: D1Database, userId: string, keys: readonly string[], now: number, guard?: OutboxGuard): D1PreparedStatement {
  return d1
    .prepare(
      `UPDATE notifications SET read_at = ?2 WHERE user_id = ?1 AND read_at IS NULL AND key IN (${keys.map((_, i) => `?${i + 3}`).join(', ')})${guard ? ` AND (${guard.sql})` : ''}`,
    )
    .bind(userId, now, ...keys, ...(guard?.params ?? []));
}
