import type { MonitorRoom, OpsAlertDetail } from '@jc/types';
import type { Observation, OpenAlert } from './ops-watch';

/**
 * Whether the ledger and the tables tell the same story (docs/CONTROL_CENTER.md '지속 경고와 운영 기록', code
 * `ledger_mismatch`), looked at by the minute check. Read only for everything that is money: it never writes a wallet, a
 * ledger row, a session or a room, and corrects nothing. Two things are compared:
 *
 * - A table's chips. What went to the table less what came back, by the ledger, is what its room holds. Chips only change
 *   hands during a hand, so between hands the two are equal to the chip. A table nobody sits at has none.
 * - A closed session's cash-out and its ledger row: the same amount, or no chips and no row.
 *
 * What the ledger says a table has is kept as a running total (table_chips), because a table's history only grows: each
 * ledger row is added once, in the order of its rowid (rows are only ever added), and `ledger_watch.seq` is the last one
 * in it. Migration 0049 started both from the tables open then; its two INSERTs, after emptying both, count again. An
 * operator accepts a known difference by adding it to the table's total (see the document); nothing here does.
 *
 * A room is compared only when its answer to the check says that it is between hands with nothing outstanding, and only
 * when the ledger did not move at its table from before the rooms were asked until after: a buy-in, top-up or cash-out is
 * in D1 before or after the room knows it. What is not compared is left as it was, neither well nor wrong. A difference
 * is an alert once two comparisons in a row found the same one.
 *
 * Each closed session is compared for its first minutes. A wrong one is kept in ledger_unlike, every one of them, and
 * looked at until it is right. How far this got (`ledger_watch.compared_at`) moves in the transaction that stores what
 * was found, so what closed during checks that did not run, or could not compare, is looked at by the next that can.
 */

/** Ledger rows added to the totals per check at most. Nothing is compared while older ones are still to be added. */
export const LEDGER_COUNT_MAX = 10_000;
/** Closed sessions are looked at in every check for this long, and at least since they were last compared. */
export const LEDGER_SESSIONS_MS = 10 * 60_000;
/** Session ids an alert names, of all it counts (`n`). */
const SESSIONS_NAMED = 10;

/**
 * The ledger rows that move chips between a wallet and a table: buy_in, top_up (rebuys too), cash_out, and whatever type
 * a correction at a table may get. The bot fund's rows name the table as well, but go between the fund and the wallet.
 */
const AT_TABLE = `table_id IS NOT NULL AND type <> 'bot_fund'`;

const failed = (e: unknown) => console.error('ledger watch failed', e instanceof Error ? e.message : String(e));

/**
 * Adds the ledger rows written since the last check to the tables' totals. Returns the last row in them, or null when
 * there are more (the check did not run for long) or it failed: nothing to compare with then. One transaction, so a
 * check that overlaps another adds no row twice.
 */
export async function countLedger(d1: D1Database): Promise<number | null> {
  try {
    const seq = `(SELECT seq FROM ledger_watch WHERE id = 1)`;
    const [, , moved] = await d1.batch<{ seq: number; last: number }>([
      d1.prepare(
        `INSERT INTO table_chips (table_id, chips)
         SELECT table_id, -SUM(amount) FROM chip_ledger WHERE rowid > ${seq} AND rowid <= ${seq} + ${LEDGER_COUNT_MAX} AND ${AT_TABLE} GROUP BY table_id
         ON CONFLICT (table_id) DO UPDATE SET chips = chips + excluded.chips`,
      ),
      d1.prepare(`DELETE FROM table_chips WHERE chips = 0`),
      d1.prepare(
        `UPDATE ledger_watch SET seq = MIN(seq + ${LEDGER_COUNT_MAX}, (SELECT COALESCE(MAX(rowid), 0) FROM chip_ledger)) WHERE id = 1
         RETURNING seq, (SELECT COALESCE(MAX(rowid), 0) FROM chip_ledger) AS last`,
      ),
    ]);
    const r = moved?.results[0];
    return r && r.seq === r.last ? r.seq : null;
  } catch (e) {
    failed(e);
    return null;
  }
}

/** The chips a room holds, or null when they cannot be told from its answer: a hand, a tournament, anything outstanding. */
export function roomChips(room: MonitorRoom): number | null {
  if (room.tournament || room.status !== 'waiting' || room.issues.length > 0) return null;
  if (room.seats.some((s) => s.phase !== null || s.topUp !== null)) return null;
  return room.seats.reduce((sum, s) => sum + s.stack, 0);
}

const detailOf = (r: OpenAlert): OpsAlertDetail => {
  try {
    return JSON.parse(r.detail ?? '{}') as OpsAlertDetail;
  } catch {
    return {};
  }
};

/**
 * Whether a first sighting is seen again unchanged: the same number of chips too many or missing (the totals themselves
 * move as members come and go), or the same sessions. An alert only then; another difference is a first sighting again.
 */
export function sameMismatch(o: Pick<Observation, 'detail'>, first: OpenAlert): boolean {
  const a = o.detail;
  const b = detailOf(first);
  const chips = a.ledger !== undefined && b.ledger !== undefined && a.room! - a.ledger === b.room! - b.ledger;
  return chips || (a.sessions !== undefined && a.sessions === b.sessions);
}

/** `counted`: what countLedger returned before the rooms were asked; `rooms`: their answers; `open`: the open alerts. */
export interface LedgerInput {
  now: number;
  counted: number | null;
  rooms: ReadonlyMap<string, MonitorRoom | null>;
  open: readonly OpenAlert[];
}

/** `where`: which sessions to look at. A closed session and its cash-out row are written in one transaction. */
const unlike = (where: string) =>
  `SELECT s.id, s.table_id FROM table_sessions s LEFT JOIN chip_ledger l ON l.idempotency_key = 'cashout:' || s.id
   WHERE ${where} AND s.closed_at IS NOT NULL AND COALESCE(s.cash_out, 0) <> COALESCE(l.amount, 0)`;
const UNLIKE_KEPT = unlike(`s.id IN (SELECT session_id FROM ledger_unlike)`);

/**
 * What does not agree, at most one observation a table. Adds the tables it could compare to `checked` (scopeOf), so an
 * alert ends only by a check that saw its table in order. A failure compares nothing; the check's other alerts go on.
 * `save` belongs in the transaction that stores the observations: only then are these sessions done with.
 */
export async function watchLedger(d1: D1Database, input: LedgerInput, checked: Set<string>): Promise<{ seen: Observation[]; save: D1PreparedStatement[] }> {
  try {
    const { seen, looked, wrong } = await compare(d1, input);
    const save = [
      ...(wrong.length ? [d1.prepare(`INSERT OR IGNORE INTO ledger_unlike (session_id) SELECT value FROM json_each(?1)`).bind(JSON.stringify(wrong))] : []),
      d1.prepare(`DELETE FROM ledger_unlike WHERE session_id NOT IN (SELECT id FROM (${UNLIKE_KEPT}))`),
      // Two checks may overlap: the later one stands.
      d1.prepare(`UPDATE ledger_watch SET compared_at = MAX(COALESCE(compared_at, 0), ?1) WHERE id = 1`).bind(input.now),
    ];
    for (const id of looked) checked.add(`ledger:${id}`);
    return { seen, save };
  } catch (e) {
    failed(e);
    return { seen: [], save: [] };
  }
}

/** `wrong`: the sessions of the time looked at whose cash-out is not as in the ledger. */
async function compare(d1: D1Database, o: LedgerInput): Promise<{ seen: Observation[]; looked: string[]; wrong: string[] }> {
  const alerts = new Map(o.open.filter((r) => r.code === 'ledger_mismatch' && r.table_id).map((r) => [r.table_id!, { detail: detailOf(r), confirmed: r.confirmed_at !== null }]));
  const [recent, still, totals, since] = await d1.batch<Record<string, unknown>>([
    d1.prepare(unlike(`s.closed_at > MIN(?1, COALESCE((SELECT compared_at FROM ledger_watch WHERE id = 1), ?1))`)).bind(o.now - LEDGER_SESSIONS_MS),
    d1.prepare(UNLIKE_KEPT),
    ...(o.counted === null
      ? []
      : [
          // Every table with chips by the ledger, every room asked and every table with an alert.
          d1
            .prepare(
              `SELECT t.id, COALESCE(c.chips, 0) AS chips, EXISTS (SELECT 1 FROM table_sessions s WHERE s.table_id = t.id AND s.status = 'seated') AS seated
               FROM (SELECT table_id AS id FROM table_chips UNION SELECT value FROM json_each(?1)) t LEFT JOIN table_chips c ON c.table_id = t.id`,
            )
            .bind(JSON.stringify([...o.rooms.keys(), ...alerts.keys()])),
          d1.prepare(`SELECT DISTINCT table_id AS id FROM chip_ledger WHERE rowid > ?1 AND ${AT_TABLE}`).bind(o.counted),
        ]),
  ]);
  const sessions = new Map<string, Set<string>>();
  for (const r of [...recent!.results, ...still!.results]) {
    const id = String(r.table_id);
    sessions.set(id, (sessions.get(id) ?? new Set()).add(String(r.id)));
  }
  const moved = new Set((since?.results ?? []).map((r) => String(r.id)));
  const compared = new Map<string, { ledger: number; room: number }>();
  for (const r of totals?.results ?? []) {
    const id = String(r.id);
    const answer = o.rooms.get(id);
    // A room not asked, silent or closed says nothing of its chips; there are none when nobody is seated.
    const room = answer && answer.status !== 'closed' ? roomChips(answer) : Number(r.seated) ? null : 0;
    if (room !== null && !moved.has(id)) compared.set(id, { ledger: Number(r.chips), room });
  }

  const seen: Observation[] = [];
  const looked: string[] = [];
  for (const id of new Set([...compared.keys(), ...sessions.keys(), ...alerts.keys()])) {
    const now = compared.get(id);
    const alert = alerts.get(id);
    // An alert about sessions only ends with them; one about the table's chips only when those were compared.
    if (now || (alert && alert.detail.ledger === undefined)) looked.push(id);
    const differs = now && now.ledger !== now.room;
    const ids = [...(sessions.get(id) ?? [])].sort();
    if (!differs && !ids.length) continue;
    // Chips not compared this time are still what the open alert says of them.
    const chips = differs ? now : !now && alert?.confirmed && alert.detail.ledger !== undefined ? { ledger: alert.detail.ledger, room: alert.detail.room! } : {};
    seen.push({
      code: 'ledger_mismatch',
      severity: 'error',
      tableId: id,
      detail: { ...chips, ...(ids.length ? { sessions: ids.slice(0, SESSIONS_NAMED).join(','), n: ids.length } : {}) },
      confirm: true,
    });
  }
  return { seen, looked, wrong: recent!.results.map((r) => String(r.id)) };
}
