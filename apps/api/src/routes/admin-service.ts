/**
 * Service notices (a banner on every page, in Korean and English, shown between two times) and maintenance windows
 * (no new seats or hands anywhere, optionally no member sign-in). Mounted inside the admin router: an admin session
 * and the admin origin are already required; maintenance changes also need the password confirmed recently.
 */
import { IF_CHANGED, realtimeOutboxStatement, schema } from '@jc/db';
import { NOTICE_KINDS } from '@jc/types';
import { and, desc, eq, gt, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { auditStatement, type AuditRecord } from '../lib/audit';
import { fail, parseBody } from '../lib/http';
import { outboxToAll, realtimeOutboxSend, spreadFor } from '../lib/realtime';
import { SERVICE_REV_SQL, tellRoomsAboutMaintenance, type RoomFanOut } from '../lib/service';
import { audit } from './admin-auth';

const ReasonSchema = z.string().trim().min(2).max(200);
const Title = z.string().trim().min(2).max(100);
/** Optional text: empty means none. */
const Text = z
  .string()
  .trim()
  .max(2000)
  .nullish()
  .transform((v) => v || null);
/** Epoch ms up to the year 2100. */
const When = z.number().int().min(0).max(4_102_444_800_000);

const NoticeFields = {
  kind: z.enum(NOTICE_KINDS),
  titleKo: Title,
  titleEn: Title,
  bodyKo: Text,
  bodyEn: Text,
  /** Defaults to now. */
  startsAt: When.optional(),
  /** Null or left out: shown until an admin ends it. */
  endsAt: When.nullish(),
};
const NoticeCreateSchema = z.object({
  ...NoticeFields,
  /** The notice's id, made by the page when its form opens: a create sent again with it is the same notice. */
  id: z.uuid().optional(),
  /** Also pin it on the board right away (Korean first, English below). */
  postToBoard: z.boolean().optional(),
  /** Also send it to every member's inbox right away, in their language. */
  sendInbox: z.boolean().optional(),
});
const NoticePatchSchema = z.object(NoticeFields).partial();

/** Longest maintenance window, and how far ahead one can be planned. */
const MAX_MAINTENANCE_MS = 48 * 3600_000;
const MAX_LEAD_MS = 90 * 24 * 3600_000;

const MaintenanceSchema = z.object({
  /** Clamped to now: a start in the past begins it at once. */
  startsAt: When,
  endsAt: When,
  blockLogin: z.boolean().optional(),
  messageKo: Text,
  messageEn: Text,
  reason: ReasonSchema,
});
const MaintenancePatchSchema = z.object({
  /** Only before it begins. */
  startsAt: When.optional(),
  endsAt: When.optional(),
  blockLogin: z.boolean().optional(),
  messageKo: Text.optional(),
  messageEn: Text.optional(),
  reason: ReasonSchema,
});
const StopSchema = z.object({ reason: ReasonSchema });

const page = (c: Context<AppEnv>) => ({
  limit: Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 200),
  offset: Math.max(Number(c.req.query('offset') ?? 0) || 0, 0),
});

type NoticeRow = typeof schema.serviceNotices.$inferSelect;
type WindowRow = typeof schema.maintenanceWindows.$inferSelect;

function noticeState(n: NoticeRow, now: number) {
  if (n.deletedAt) return 'deleted';
  if (n.endsAt !== null && n.endsAt <= now) return 'ended';
  return n.startsAt <= now ? 'live' : 'scheduled';
}

function windowState(w: WindowRow, now: number) {
  if (w.cancelledAt) return 'cancelled';
  if (w.endedAt) return 'ended_early';
  if (w.endsAt <= now) return 'finished';
  return w.startsAt <= now ? 'active' : 'scheduled';
}

function checkNoticeWindow(startsAt: number, endsAt: number | null | undefined, now: number) {
  if (endsAt == null) return;
  if (endsAt <= startsAt) fail(400, 'bad_request', 'the end must come after the start');
  if (endsAt <= now) fail(400, 'bad_request', 'the end has already passed');
}

function checkMaintenanceWindow(startsAt: number, endsAt: number, now: number) {
  if (endsAt <= startsAt || endsAt <= now) fail(400, 'bad_request', 'the end must come after the start and after now');
  if (endsAt - startsAt > MAX_MAINTENANCE_MS) fail(400, 'bad_request', 'maintenance lasts at most 48 hours');
  if (startsAt - now > MAX_LEAD_MS) fail(400, 'bad_request', 'maintenance can be planned at most 90 days ahead');
}

/** A notice as it stands, with what its creation recorded: the board post, the send and how many messages went out. */
interface StoredNotice {
  id: string;
  kind: string;
  title_ko: string;
  title_en: string;
  body_ko: string | null;
  body_en: string | null;
  starts_at: number;
  ends_at: number | null;
  created_at: number;
  deleted_at: number | null;
  post_id: string | null;
  batch_id: string | null;
  sent: number;
}

/**
 * What the create did is read from its audit row, written in the same batch: the messages themselves go with the
 * members who leave, so counting them later would give another answer than the first one.
 */
const storedNotice = (db: D1Database, id: string) =>
  db
    .prepare(
      `SELECT n.id, n.kind, n.title_ko, n.title_en, n.body_ko, n.body_en, n.starts_at, n.ends_at, n.created_at, n.deleted_at,
              json_extract(a.detail, '$.postId') AS post_id, json_extract(a.detail, '$.batchId') AS batch_id,
              COALESCE(json_extract(a.detail, '$.sent'), 0) AS sent
       FROM service_notices n
       LEFT JOIN admin_audit_log a ON a.target_type = 'notice' AND a.target_id = n.id AND a.action = 'service.notice.create' AND a.outcome = 'ok'
       WHERE n.id = ?1`,
    )
    .bind(id)
    .first<StoredNotice>();

/** Whether the notice is still what this create asked for: then the create only came a second time. */
const isSameNotice = (n: StoredNotice, body: z.infer<typeof NoticeCreateSchema>) =>
  n.deleted_at === null &&
  n.kind === body.kind &&
  n.title_ko === body.titleKo &&
  n.title_en === body.titleEn &&
  n.body_ko === body.bodyKo &&
  n.body_en === body.bodyEn &&
  n.starts_at === Math.max(body.startsAt ?? n.created_at, n.created_at) &&
  n.ends_at === (body.endsAt ?? null) &&
  !!n.post_id === !!body.postToBoard &&
  !!n.batch_id === !!body.sendInbox;

/** The answer to a create, the same however often it comes. */
const createdNotice = (n: StoredNotice) => ({ id: n.id, postId: n.post_id, batchId: n.sent ? n.batch_id : null, sent: n.sent });

/**
 * A notice or a maintenance window changes: `change`, the one statement that changes it, in a batch with what tells every
 * page to read GET /api/service/status again (`service.changed`), unless it holds the `rev` the change leaves already,
 * after a random wait sized like an announcement to every member (spreadFor), so the reads come at a steady rate. The
 * event's outbox row is written right after the change (IF_CHANGED), with that `rev` read in the batch, so it is there
 * exactly when the change is, whatever happens after the commit; it is sent at once, in the background, and a hub that
 * misses it is sent it again. `record`: the change's audit row, right after it in the same batch; `before`: what is
 * written with it, first. Returns the change's result.
 */
async function changeService(c: Context<AppEnv>, change: D1PreparedStatement, now: number, record?: AuditRecord, before: D1PreparedStatement[] = []): Promise<D1Result> {
  const db = c.env.DB;
  const members = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND is_bot = 0`).first<{ n: number }>();
  const spreadMs = spreadFor(Number(members?.n ?? 0));
  const told = outboxToAll({ scope: 'service', type: 'service.changed', payload: { rev: 0, spreadMs } }, now);
  const results = await db.batch([
    ...before,
    change,
    ...(record ? [auditStatement(c, record).statement] : []),
    realtimeOutboxStatement(db, told, IF_CHANGED, { path: '$.payload.rev', sql: SERVICE_REV_SQL }),
    db.prepare(`SELECT ${SERVICE_REV_SQL} AS rev`),
  ]);
  const done = results[before.length]!;
  // A change with RETURNING is told by its rows.
  if (done.meta.changes || done.results.length) {
    if (record) c.set('audited', true);
    const rev = Number((results.at(-1)!.results[0] as { rev: number } | undefined)?.rev ?? 0);
    realtimeOutboxSend(c, [{ ...told, event: { ...told.event, payload: { rev, spreadMs } } as typeof told.event }]);
  }
  return done;
}

/** The board post: Korean first, the English version below it (the board has one language per post). */
function boardBody(n: { titleKo: string; titleEn: string; bodyKo: string | null; bodyEn: string | null }) {
  return `${n.bodyKo ?? n.titleKo}\n\n---\n\n[English] ${n.titleEn}${n.bodyEn ? `\n\n${n.bodyEn}` : ''}`;
}

/** What the fan-out found, for the audit log and the admin. */
const fanOutSummary = (r: RoomFanOut) => ({ tables: r.tables, reached: r.reached, unreached: r.unreached.length, truncated: r.truncated });

export const adminServiceRoutes = new Hono<AppEnv>()
  // ---------------------------------------------------------------- notices
  .get('/service/notices', async (c) => {
    const { limit, offset } = page(c);
    const now = Date.now();
    const N = schema.serviceNotices;
    const status = c.req.query('status');
    const where =
      status === 'live'
        ? and(isNull(N.deletedAt), lte(N.startsAt, now), or(isNull(N.endsAt), gt(N.endsAt, now)))
        : status === 'scheduled'
          ? and(isNull(N.deletedAt), gt(N.startsAt, now))
          : status === 'ended'
            ? and(isNull(N.deletedAt), isNotNull(N.endsAt), lte(N.endsAt, now))
            : status === 'deleted'
              ? isNotNull(N.deletedAt)
              : isNull(N.deletedAt);
    const rows = await c.var.db
      .select({ n: N, author: schema.users.nickname })
      .from(N)
      .leftJoin(schema.users, eq(schema.users.id, N.createdBy))
      .where(where)
      .orderBy(desc(N.startsAt), desc(N.createdAt))
      .limit(limit)
      .offset(offset);
    return c.json({ now, items: rows.map((r) => ({ ...r.n, author: r.author, state: noticeState(r.n, now) })) });
  })
  .post('/service/notices', async (c) => {
    const body = await parseBody(c, NoticeCreateSchema);
    const db = c.env.DB;
    // A create sent again is answered before its times are judged by the clock: the notice may have run out since.
    const posted = body.id ? await storedNotice(db, body.id) : null;
    if (posted) {
      if (!isSameNotice(posted, body)) fail(409, 'conflict', 'this notice was already posted');
      return c.json(createdNotice(posted), 201);
    }
    const now = Date.now();
    const startsAt = Math.max(body.startsAt ?? now, now);
    checkNoticeWindow(startsAt, body.endsAt, now);
    const me = c.var.user!.id;
    const id = body.id ?? crypto.randomUUID();
    // Everything is written in one batch, or nothing: the board post and the messages first, only while there is no
    // notice with this id, so a create sent again writes none of it a second time.
    const before: D1PreparedStatement[] = [];
    const postId = body.postToBoard ? crypto.randomUUID() : null;
    if (postId) {
      before.push(
        db
          .prepare(
            `INSERT INTO posts (id, author_id, title, body, is_notice, created_at, updated_at)
             SELECT ?1, ?2, ?3, ?4, 1, ?5, ?5 WHERE NOT EXISTS (SELECT 1 FROM service_notices WHERE id = ?6)`,
          )
          .bind(postId, me, body.titleKo, boardBody(body), now, id),
      );
    }
    let told: ReturnType<typeof outboxToAll> | null = null;
    if (body.sendInbox) {
      // Every member gets one: one event for every page, each reading its count after its own wait (no row per member
      // here), its outbox row written with the messages (none when there was no member). The wait is sized from the
      // members counted just before.
      const members = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND is_bot = 0`).first<{ n: number }>();
      told = outboxToAll({ scope: 'service', type: 'inbox.broadcast', payload: { spreadMs: spreadFor(Number(members?.n ?? 0)) } }, now);
      before.push(
        // One statement for every member, each in their own language (the inbox lists it as one send, named by the notice).
        db
          .prepare(
            `INSERT INTO messages (id, user_id, category, title, body, sender_id, batch_id, created_at)
             SELECT lower(hex(randomblob(16))), id, 'notice', CASE WHEN locale = 'en' THEN ?1 ELSE ?2 END,
                    CASE WHEN locale = 'en' THEN ?3 ELSE ?4 END, ?5, ?6, ?7
             FROM users WHERE status = 'active' AND is_bot = 0 AND NOT EXISTS (SELECT 1 FROM service_notices WHERE id = ?6)`,
          )
          .bind(body.titleEn, body.titleKo, body.bodyEn ?? body.titleEn, body.bodyKo ?? body.titleKo, me, id, now),
        realtimeOutboxStatement(db, told, IF_CHANGED),
      );
    }
    const made = await changeService(
      c,
      db
        .prepare(
          `INSERT INTO service_notices (id, kind, title_ko, title_en, body_ko, body_en, starts_at, ends_at, post_id, created_by, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11) ON CONFLICT (id) DO NOTHING`,
        )
        .bind(id, body.kind, body.titleKo, body.titleEn, body.bodyKo, body.bodyEn, startsAt, body.endsAt ?? null, postId, me, now),
      now,
      {
        action: 'service.notice.create',
        target: { type: 'notice', id },
        detail: { kind: body.kind, titleKo: body.titleKo, startsAt, endsAt: body.endsAt ?? null, postId, batchId: told && id, sent: 0 },
        fills: told ? [{ path: '$.sent', sql: 'SELECT COUNT(*) FROM messages WHERE batch_id = ?', params: [id] }] : [],
      },
      before,
    );
    const n = (await storedNotice(db, id))!;
    if (made.meta.changes) {
      if (told && n.sent) realtimeOutboxSend(c, [told]);
    } else if (!isSameNotice(n, body)) {
      fail(409, 'conflict', 'this notice was already posted');
    }
    return c.json(createdNotice(n), 201);
  })
  .patch('/service/notices/:id', async (c) => {
    const id = c.req.param('id');
    const body = await parseBody(c, NoticePatchSchema);
    const n = await c.var.db.query.serviceNotices.findFirst({ where: eq(schema.serviceNotices.id, id) });
    if (!n || n.deletedAt) fail(404, 'not_found', 'notice not found');
    const now = Date.now();
    const startsAt = body.startsAt ?? n.startsAt;
    const endsAt = body.endsAt === undefined ? n.endsAt : body.endsAt;
    if (body.startsAt !== undefined || body.endsAt !== undefined) checkNoticeWindow(startsAt, endsAt, now);
    const next = {
      kind: body.kind ?? n.kind,
      titleKo: body.titleKo ?? n.titleKo,
      titleEn: body.titleEn ?? n.titleEn,
      bodyKo: body.bodyKo === undefined ? n.bodyKo : body.bodyKo,
      bodyEn: body.bodyEn === undefined ? n.bodyEn : body.bodyEn,
      startsAt,
      endsAt,
    };
    // An ended notice stays ended: an edit opened before it was taken down does not put it back.
    const r = await changeService(
      c,
      c.env.DB.prepare(
        `UPDATE service_notices SET kind = ?2, title_ko = ?3, title_en = ?4, body_ko = ?5, body_en = ?6, starts_at = ?7, ends_at = ?8, updated_at = ?9
         WHERE id = ?1 AND deleted_at IS NULL AND (ends_at IS NULL OR ends_at > ?9)`,
      ).bind(
        id,
        next.kind,
        next.titleKo,
        next.titleEn,
        next.bodyKo,
        next.bodyEn,
        startsAt,
        endsAt,
        now,
      ),
      now,
      {
        action: 'service.notice.update',
        target: { type: 'notice', id },
        detail: { before: { titleKo: n.titleKo, startsAt: n.startsAt, endsAt: n.endsAt, kind: n.kind }, after: { titleKo: next.titleKo, startsAt, endsAt, kind: next.kind } },
      },
    );
    if (!r.meta.changes) fail(409, 'conflict', 'this notice has already ended');
    // The board post written with it follows the edit; an inbox message already sent stays as it was.
    if (n.postId) await c.var.db.update(schema.posts).set({ title: next.titleKo, body: boardBody(next), updatedAt: now }).where(eq(schema.posts.id, n.postId));
    return c.json({ ok: true });
  })
  /** Stops showing it now (it stays in the list as ended). */
  .post('/service/notices/:id/end', async (c) => {
    const id = c.req.param('id');
    const now = Date.now();
    const r = await changeService(
      c,
      c.env.DB.prepare(`UPDATE service_notices SET ends_at = ?2, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL AND (ends_at IS NULL OR ends_at > ?2)`).bind(id, now),
      now,
      { action: 'service.notice.end', target: { type: 'notice', id } },
    );
    if (!r.meta.changes) fail(409, 'conflict', 'this notice has already ended');
    return c.json({ ok: true });
  })
  /** Removes it from every list but the audit trail; the board post, if any, is moderated on the board. */
  .delete('/service/notices/:id', async (c) => {
    const id = c.req.param('id');
    const now = Date.now();
    const r = await changeService(
      c,
      c.env.DB.prepare(`UPDATE service_notices SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL`).bind(id, now),
      now,
      { action: 'service.notice.delete', target: { type: 'notice', id }, detail: {}, fills: [{ path: '$.titleKo', sql: 'SELECT title_ko FROM service_notices WHERE id = ?', params: [id] }] },
    );
    if (!r.meta.changes) fail(404, 'not_found', 'notice not found');
    return c.json({ ok: true });
  })
  // ---------------------------------------------------------------- maintenance
  /** Windows newest first, and how many tables still hold seats or a hand (a hand running when it begins plays out). */
  .get('/service/maintenance', async (c) => {
    const { limit, offset } = page(c);
    const now = Date.now();
    const W = schema.maintenanceWindows;
    const [rows, live] = await Promise.all([
      c.var.db.select({ w: W, author: schema.users.nickname }).from(W).leftJoin(schema.users, eq(schema.users.id, W.createdBy)).orderBy(desc(W.createdAt)).limit(limit).offset(offset),
      c.env.DB.prepare(
        `SELECT COALESCE(SUM(CASE WHEN live_playing = 1 THEN 1 ELSE 0 END), 0) AS playing, COALESCE(SUM(CASE WHEN live_seated > 0 THEN 1 ELSE 0 END), 0) AS seated,
                COALESCE(SUM(live_seated - live_bots), 0) AS players
         FROM tables WHERE status IN ('open', 'closing')`,
      ).first<{ playing: number; seated: number; players: number }>(),
    ]);
    return c.json({
      now,
      tables: { playing: live?.playing ?? 0, withSeats: live?.seated ?? 0, players: live?.players ?? 0 },
      items: rows.map((r) => ({ ...r.w, author: r.author, state: windowState(r.w, now) })),
    });
  })
  .post('/service/maintenance', async (c) => {
    const body = await parseBody(c, MaintenanceSchema);
    const now = Date.now();
    const startsAt = Math.max(body.startsAt, now);
    checkMaintenanceWindow(startsAt, body.endsAt, now);
    const id = crypto.randomUUID();
    // One statement, so two admins planning at once cannot both succeed.
    const r = await changeService(
      c,
      c.env.DB.prepare(
        `INSERT INTO maintenance_windows (id, starts_at, ends_at, block_login, message_ko, message_en, created_by, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8
         WHERE NOT EXISTS (SELECT 1 FROM maintenance_windows WHERE ended_at IS NULL AND cancelled_at IS NULL AND ends_at > ?8)`,
      ).bind(id, startsAt, body.endsAt, body.blockLogin ? 1 : 0, body.messageKo, body.messageEn, c.var.user!.id, now),
      now,
    );
    if (!r.meta.changes) fail(409, 'conflict', 'another maintenance window is planned or under way');
    const rooms = await tellRoomsAboutMaintenance(c.env);
    await audit(c, 'maintenance.schedule', { type: 'maintenance', id }, { startsAt, endsAt: body.endsAt, blockLogin: !!body.blockLogin, reason: body.reason, rooms: fanOutSummary(rooms) });
    return c.json({ id, startsAt, rooms }, 201);
  })
  /** Move a planned window, or extend / shorten one under way (its start stays). */
  .patch('/service/maintenance/:id', async (c) => {
    const id = c.req.param('id');
    const body = await parseBody(c, MaintenancePatchSchema);
    const W = schema.maintenanceWindows;
    const w = await c.var.db.query.maintenanceWindows.findFirst({ where: eq(W.id, id) });
    if (!w) fail(404, 'not_found', 'maintenance not found');
    const now = Date.now();
    if (windowState(w, now) !== 'active' && windowState(w, now) !== 'scheduled') fail(409, 'conflict', 'this maintenance is already over');
    const started = w.startsAt <= now;
    if (started && body.startsAt !== undefined && body.startsAt !== w.startsAt) fail(400, 'bad_request', 'maintenance under way keeps its start');
    const startsAt = started || body.startsAt === undefined ? w.startsAt : Math.max(body.startsAt, now);
    const endsAt = body.endsAt ?? w.endsAt;
    checkMaintenanceWindow(startsAt, endsAt, now);
    const next = {
      startsAt,
      endsAt,
      blockLogin: body.blockLogin ?? w.blockLogin,
      messageKo: body.messageKo === undefined ? w.messageKo : body.messageKo,
      messageEn: body.messageEn === undefined ? w.messageEn : body.messageEn,
    };
    // Only while it is still unfinished: an end or cancel that came first wins.
    const r = await changeService(
      c,
      c.env.DB.prepare(
        `UPDATE maintenance_windows SET starts_at = ?2, ends_at = ?3, block_login = ?4, message_ko = ?5, message_en = ?6, updated_at = ?7
          WHERE id = ?1 AND ended_at IS NULL AND cancelled_at IS NULL AND ends_at > ?7`,
      ).bind(id, startsAt, endsAt, next.blockLogin ? 1 : 0, next.messageKo, next.messageEn, now),
      now,
    );
    if (!r.meta.changes) fail(409, 'conflict', 'this maintenance is already over');
    const rooms = await tellRoomsAboutMaintenance(c.env);
    await audit(
      c,
      'maintenance.update',
      { type: 'maintenance', id },
      { before: { startsAt: w.startsAt, endsAt: w.endsAt, blockLogin: w.blockLogin }, after: { startsAt, endsAt, blockLogin: next.blockLogin }, reason: body.reason, rooms: fanOutSummary(rooms) },
    );
    return c.json({ ok: true, rooms });
  })
  /** Ends a window under way now, or cancels a planned one. Tables deal again as soon as they hear of it. */
  .post('/service/maintenance/:id/stop', async (c) => {
    const id = c.req.param('id');
    const body = await parseBody(c, StopSchema);
    const now = Date.now();
    const r = await changeService(
      c,
      c.env.DB.prepare(
        `UPDATE maintenance_windows SET ended_at = CASE WHEN starts_at <= ?2 THEN ?2 ELSE NULL END, cancelled_at = CASE WHEN starts_at <= ?2 THEN NULL ELSE ?2 END, updated_at = ?2
          WHERE id = ?1 AND ended_at IS NULL AND cancelled_at IS NULL AND ends_at > ?2
          RETURNING starts_at AS startsAt, ends_at AS endsAt`,
      ).bind(id, now),
      now,
    );
    const w = r.results[0] as { startsAt: number; endsAt: number } | undefined;
    if (!w) fail(409, 'conflict', 'this maintenance is already over');
    const action = w.startsAt <= now ? 'maintenance.end' : 'maintenance.cancel';
    const rooms = await tellRoomsAboutMaintenance(c.env);
    await audit(c, action, { type: 'maintenance', id }, { startsAt: w.startsAt, plannedEnd: w.endsAt, reason: body.reason, rooms: fanOutSummary(rooms) });
    return c.json({ ok: true, ended: action === 'maintenance.end', rooms });
  });
