import { IF_CHANGED, schema, type OutboxFill, type OutboxGuard } from '@jc/db';
import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env';
import { HttpError, isPreview } from './http';
import { errorText } from './log';
import { controlEvent } from './ops-watch';
import { matchedRoute } from './permissions';
import { clientIp } from './rate-limit';
import { containsSql } from './search';

type Target = { type: string; id: string };

const auditRow = (c: Context<AppEnv>, action: string, target: Target | undefined, detail: unknown, outcome: 'ok' | 'failed') => ({
  id: crypto.randomUUID(),
  actorId: c.var.user?.id ?? 'anonymous',
  action,
  targetType: target?.type ?? null,
  targetId: target?.id ?? null,
  detail: detail === undefined ? null : JSON.stringify(detail),
  ip: clientIp(c),
  outcome,
});

/**
 * One admin_audit_log row (its id is returned). `failed`: an attempt that was refused or broke off. A table control is
 * also a line of the control center's operations log (ops_events, lib/ops-watch.ts), pointing back at this row; a
 * failure to write that line changes nothing here.
 */
export async function audit(c: Context<AppEnv>, action: string, target?: Target, detail?: unknown, outcome: 'ok' | 'failed' = 'ok'): Promise<string> {
  const row = auditRow(c, action, target, detail, outcome);
  await c.var.db.insert(schema.adminAuditLog).values(row);
  c.set('audited', true);
  const line = controlEvent(action, target, detail, outcome);
  if (line) {
    try {
      await c.env.DB.prepare(`INSERT INTO ops_events (id, at, kind, code, severity, table_id, summary, correlation_id) VALUES (?1, ?2, 'admin_control', ?3, ?4, ?5, ?6, ?7)`)
        .bind(crypto.randomUUID(), Date.now(), line.code, line.severity, line.tableId, line.summary, row.id)
        .run();
    } catch (e) {
      console.error('ops log line not written', errorText(e));
    }
  }
  return row.id;
}

/** What a change's audit row says. `fills`: values of the detail that the batch itself reads. */
export interface AuditRecord {
  action: string;
  target?: Target;
  detail?: unknown;
  fills?: OutboxFill[];
}

/** A drizzle query as a statement for a D1 batch (its rows then have the columns' own names). */
type Query = { toSQL(): { sql: string; params: unknown[] } };
export function statementOf(c: Context<AppEnv>, query: D1PreparedStatement | Query): D1PreparedStatement {
  if (!('toSQL' in query)) return query;
  const { sql, params } = query.toSQL();
  return c.env.DB.prepare(sql).bind(...params);
}

/**
 * The audit row of a change, for the change's own batch: both are there or neither is. By default it goes right after
 * the change's statement and is written only when that one changed a row (`guard`). Not for a table control, whose
 * operations log line only `audit` writes.
 */
export function auditStatement(c: Context<AppEnv>, { action, target, detail, fills = [] }: AuditRecord, guard: OutboxGuard = IF_CHANGED): { id: string; statement: D1PreparedStatement } {
  const row = auditRow(c, action, target, detail, 'ok');
  const filled = fills.length ? `json_set(?8, ${fills.map((f) => `'${f.path}', (${f.sql})`).join(', ')})` : '?8';
  // The detail last: the plain `?` of the fills and of the guard are numbered from ?9 on, in the order they are written.
  const statement = c.env.DB.prepare(`INSERT INTO admin_audit_log (id, actor_id, action, target_type, target_id, ip, outcome, detail) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ${filled} WHERE (${guard.sql})`).bind(
    row.id,
    row.actorId,
    row.action,
    row.targetType,
    row.targetId,
    row.ip,
    row.outcome,
    row.detail,
    ...fills.flatMap((f) => f.params ?? []),
    ...(guard.params ?? []),
  );
  return { id: row.id, statement };
}

/**
 * A change of one statement with its audit row right after it, then the statements that depend on it (`after`; an
 * IF_CHANGED there holds exactly when the change was made), in one batch. `changed` false: nothing was changed, and
 * nothing recorded.
 */
export async function recorded<T = unknown>(c: Context<AppEnv>, change: D1PreparedStatement | Query, record: AuditRecord, after: D1PreparedStatement[] = []) {
  const { id, statement } = auditStatement(c, record);
  const [done] = await c.env.DB.batch<T>([statementOf(c, change), statement, ...after]);
  // A change with RETURNING is told by its rows.
  const changed = !!(done!.meta.changes || done!.results.length);
  if (changed) c.set('audited', true);
  return { changed, rows: done!.results, auditId: id };
}

/** The audit page counts matches up to this many (a count over the whole log would read all of it). */
export const AUDIT_COUNT_CAP = 10_000;

export interface AuditQuery {
  actor?: string;
  /** Exact, or `family.*` for every action starting `family.`. */
  action?: string;
  outcome?: 'ok' | 'failed';
  targetType?: string;
  targetId?: string;
  from?: number;
  to?: number;
  /** Text found in the detail, or a target id. */
  q?: string;
  /** Entries older than the last one shown: its time and id (entries can share a millisecond). */
  before?: number;
  beforeId?: string;
  limit: number;
  /** Count the matches (the first page). */
  count: boolean;
}

type AuditRow = {
  id: string;
  action: string;
  outcome: 'ok' | 'failed';
  actorId: string;
  actorNickname: string | null;
  actorRole: string | null;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  detail: string | null;
  ip: string | null;
  createdAt: number;
};

/**
 * One page of the audit log, newest first by (time, id). Each filter can use an index: actor (audit_actor_idx), action
 * (audit_action_idx), failed attempts (audit_failed_idx), target (audit_target_idx), time (audit_created_idx). An
 * action family is a range on audit_action_idx, so every row of the family is read and sorted; the text search reads
 * every row in the other filters' range. A member or table target is shown by its nickname or name.
 */
export async function searchAudit(DB: D1Database, f: AuditQuery) {
  const where: string[] = [];
  const binds: unknown[] = [];
  const add = (sql: string, ...v: unknown[]) => {
    where.push(sql);
    binds.push(...v);
  };
  if (f.actor) add('a.actor_id = ?', f.actor);
  if (f.action?.endsWith('.*')) {
    // `user.*`: from 'user.' up to 'user/' ('/' follows '.'), which an index reads as one range.
    const p = f.action.slice(0, -1);
    add('a.action >= ? AND a.action < ?', p, `${p.slice(0, -1)}/`);
  } else if (f.action) add('a.action = ?', f.action);
  // Written out (not bound), so the planner can use the partial index on failed attempts.
  if (f.outcome) where.push(`a.outcome = '${f.outcome === 'failed' ? 'failed' : 'ok'}'`);
  if (f.targetType) add('a.target_type = ?', f.targetType);
  if (f.targetId) add('a.target_id = ?', f.targetId);
  if (f.from) add('a.created_at >= ?', f.from);
  if (f.to) add('a.created_at < ?', f.to);
  if (f.q) add(`(${containsSql('a.detail')} OR a.target_id = ?)`, f.q, f.q);
  const filtered = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const page = f.before !== undefined ? '(a.created_at < ? OR (a.created_at = ? AND a.id < ?))' : null;
  const pageWhere = page ? (filtered ? `${filtered} AND ${page}` : `WHERE ${page}`) : filtered;
  const pageBinds = page ? [...binds, f.before, f.before, f.beforeId ?? ''] : binds;
  const stmts = [
    DB.prepare(
      `SELECT a.id, a.action, a.outcome, a.actor_id AS actorId, u.nickname AS actorNickname, u.role AS actorRole,
              a.target_type AS targetType, a.target_id AS targetId,
              CASE a.target_type WHEN 'user' THEN tu.nickname WHEN 'table' THEN tt.name WHEN 'tournament' THEN tn.name WHEN 'tournament_template' THEN tpl.name END AS targetLabel,
              a.detail, a.ip, a.created_at AS createdAt
         FROM admin_audit_log a
         LEFT JOIN users u ON u.id = a.actor_id
         LEFT JOIN users tu ON a.target_type = 'user' AND tu.id = a.target_id
         LEFT JOIN tables tt ON a.target_type = 'table' AND tt.id = a.target_id
         LEFT JOIN tournaments tn ON a.target_type = 'tournament' AND tn.id = a.target_id
         LEFT JOIN tournament_templates tpl ON a.target_type = 'tournament_template' AND tpl.id = a.target_id
         ${pageWhere}
        ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
    ).bind(...pageBinds, f.limit + 1),
  ];
  if (f.count) stmts.push(DB.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM admin_audit_log a ${filtered} LIMIT ${AUDIT_COUNT_CAP + 1})`).bind(...binds));
  const [list, counted] = await DB.batch(stmts);
  const rows = (list?.results ?? []) as AuditRow[];
  const items = rows.slice(0, f.limit).map((r) => {
    let detail: unknown = null;
    try {
      detail = r.detail ? JSON.parse(r.detail) : null;
    } catch {
      detail = r.detail;
    }
    return {
      id: r.id,
      action: r.action,
      outcome: r.outcome,
      createdAt: r.createdAt,
      actor: { id: r.actorId, nickname: r.actorNickname, role: r.actorRole },
      target: r.targetType ? { type: r.targetType, id: r.targetId, label: r.targetLabel } : null,
      detail,
      ip: r.ip,
    };
  });
  const last = rows.length > f.limit ? items[items.length - 1]! : null;
  const n = (counted?.results[0] as { n: number } | undefined)?.n;
  return {
    items,
    nextBefore: last?.createdAt ?? null,
    nextBeforeId: last?.id ?? null,
    ...(n === undefined ? {} : { total: Math.min(n, AUDIT_COUNT_CAP), totalCapped: n > AUDIT_COUNT_CAP }),
  };
}

/**
 * Records an administrator's attempt that did not go through, as `<action>.failed` (the action named by the route's
 * permission rule) with the status and error code: any refusal (403, including a member whose administrator role was
 * taken away: `admin.access_denied`), and any change that failed (a non-GET request answered 400 or above). Not
 * recorded: 401 (no session, or the password must be confirmed again, which the console then asks for), reads that
 * found nothing, and a request whose route already wrote its own row (e.g. `user.chips_refused`). The row keeps no
 * request body, only whether it was a preview. A failure to write the row never changes the response.
 *
 * Registered before requireAdmin, so it sees that guard's refusal too.
 */
export const auditFailures: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const status = c.res.status;
  if (!c.var.user || c.var.audited || status < 400 || status === 401) return;
  const read = c.req.method === 'GET' || c.req.method === 'HEAD';
  if (read && status !== 403) return;
  const m = matchedRoute(c);
  if (!m && status !== 403) return;
  const err = c.error instanceof HttpError ? c.error : null;
  const denied = !m?.rule || err?.message === 'not an administrator';
  const id = m?.rule?.target ? m.params.id : undefined;
  try {
    await audit(
      c,
      denied ? 'admin.access_denied' : `${m!.rule!.action}.failed`,
      m?.rule?.target && id ? { type: m.rule.target, id } : undefined,
      {
        status,
        code: err?.code ?? (status >= 500 ? 'internal' : null),
        message: err?.message ?? null,
        route: m?.key ?? `${c.req.method} ${c.req.path}`,
        ...(!read && (await isPreview(c)) ? { preview: true } : {}),
      },
      'failed',
    );
  } catch (e) {
    console.error('failure audit not written', errorText(e));
  }
};
