/**
 * Wallet ledger operations shared by the API worker and the table room.
 *
 * Every balance change is one D1 batch (executed as a single transaction):
 *   1. insert a chip_ledger row computed from the current balance, guarded by
 *      the unique idempotency key and by "balance stays >= 0";
 *   2. update users.balance only if *this* ledger row was inserted.
 * Re-running the same operation (same idempotency key) is a no-op that reports
 * the original row, so retries can never grant, debit or refund twice.
 */

/**
 * `top_up` adds chips to an open table session (a player's top-up or automatic rebuy); `free_refill` is the free chip
 * refill a member with few chips left claims (apps/api/src/lib/refill.ts); `bot_fund` issues a table bot the chips for
 * its buy-in (apps/game-worker/src/bots.ts); eferral is a referral reward to either member (apps/api/src/lib/referral.ts).
 */
export type LedgerType = 'signup_grant' | 'buy_in' | 'top_up' | 'cash_out' | 'admin_adjust' | 'reconcile' | 'free_refill' | 'bot_fund' | 'referral';

export interface LedgerOp {
  userId: string;
  type: LedgerType;
  /** Signed integer delta. */
  amount: number;
  idempotencyKey: string;
  tableId?: string | null;
  refId?: string | null;
  actorId?: string | null;
  memo?: string | null;
  /**
   * Only for an active account: a suspended (or deleted) member's buy-in or top-up is refused like a short wallet, in
   * the same statement, so a room that has not heard of the suspension yet still cannot take their chips. Never set on
   * a cash-out: chips on the table always go back to the wallet.
   */
  activeOnly?: boolean;
  /**
   * More conditions in the same statement, over the member's `users` row (its placeholders numbered from ?10, bound
   * from `params`): an operation decided from values read earlier is refused, like a short wallet, when any of them
   * changed meanwhile.
   */
  guard?: { sql: string; params: (string | number | null)[] };
}

export type LedgerResult =
  | { status: 'applied'; ledgerId: string; balanceAfter: number }
  /** `amount`: what the original row moved; 0 for an operation that was given up on (see settleLedger). */
  | { status: 'duplicate'; ledgerId: string; amount: number; balanceAfter: number }
  | { status: 'insufficient' };

/** Statement factory for extra writes that must commit atomically with the ledger row. */
export type GuardedStatements = (ledgerId: string) => D1PreparedStatement[];

export async function applyLedger(d1: D1Database, op: LedgerOp, extra?: GuardedStatements): Promise<LedgerResult> {
  if (!Number.isSafeInteger(op.amount) || op.amount === 0) throw new Error('ledger amount must be a non-zero integer');
  const ledgerId = crypto.randomUUID();
  const insert = d1
    .prepare(
      `INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, table_id, ref_id, idempotency_key, actor_id, memo)
       SELECT ?1, id, ?2, ?3, balance + ?3, ?4, ?5, ?6, ?7, ?8 FROM users
       WHERE id = ?9 AND balance + ?3 >= 0${op.activeOnly ? ` AND status = 'active'` : ''}${op.guard ? ` AND (${op.guard.sql})` : ''}
       ON CONFLICT(idempotency_key) DO NOTHING`,
    )
    .bind(ledgerId, op.type, op.amount, op.tableId ?? null, op.refId ?? null, op.idempotencyKey, op.actorId ?? null, op.memo ?? null, op.userId, ...(op.guard?.params ?? []));
  const update = d1
    .prepare(
      `UPDATE users SET balance = balance + ?1, updated_at = (unixepoch('subsec') * 1000)
       WHERE id = ?2 AND EXISTS (SELECT 1 FROM chip_ledger WHERE id = ?3)`,
    )
    .bind(op.amount, op.userId, ledgerId);
  const read = d1.prepare(`SELECT id, amount, balance_after FROM chip_ledger WHERE idempotency_key = ?1`).bind(op.idempotencyKey);

  const results = await d1.batch([insert, update, ...(extra ? extra(ledgerId) : []), read]);
  const row = (results[results.length - 1]!.results as { id: string; amount: number; balance_after: number }[])[0];
  if (!row) return { status: 'insufficient' };
  if (row.id === ledgerId) return { status: 'applied', ledgerId, balanceAfter: row.balance_after };
  return { status: 'duplicate', ledgerId: row.id, amount: row.amount, balanceAfter: row.balance_after };
}

/** The memo of a row that only takes the key of an operation given up on (its amount is 0). */
export const LEDGER_VOID_MEMO = 'not taken';

/**
 * What an operation whose outcome is unknown moved (its D1 call failed, or the caller died waiting for it), or null for
 * nothing. An operation the ledger does not have is given up on in the same statement: a row of 0 chips takes its key, so
 * a write of it still on its way to D1 finds the key taken and changes nothing (its other statements hang on its own
 * row). Asking without taking the key would leave that write free to land after the caller had acted on "nothing".
 */
export async function settleLedger(
  d1: D1Database,
  op: Pick<LedgerOp, 'userId' | 'type' | 'idempotencyKey' | 'tableId' | 'refId'>,
): Promise<number | null> {
  const [, read] = await d1.batch([
    d1
      .prepare(
        `INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, table_id, ref_id, idempotency_key, memo)
         SELECT ?1, id, ?2, 0, balance, ?3, ?4, ?5, ?6 FROM users WHERE id = ?7
         ON CONFLICT(idempotency_key) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), op.type, op.tableId ?? null, op.refId ?? null, op.idempotencyKey, LEDGER_VOID_MEMO, op.userId),
    d1.prepare(`SELECT amount FROM chip_ledger WHERE idempotency_key = ?1`).bind(op.idempotencyKey),
  ]);
  // (No row at all: the account is gone, and the ledger refuses an operation without one.)
  return (read!.results as { amount: number }[])[0]?.amount || null;
}

/** SQL guard to append to extra statements: only write if the ledger row exists. */
export const LEDGER_GUARD = `EXISTS (SELECT 1 FROM chip_ledger WHERE id = ?)`;

export interface LedgerMismatch {
  userId: string;
  balance: number;
  ledgerSum: number;
}

/** Users whose wallet balance differs from the sum of their ledger rows. */
export async function findLedgerMismatches(d1: D1Database): Promise<LedgerMismatch[]> {
  const { results } = await d1
    .prepare(
      `SELECT u.id AS userId, u.balance AS balance, COALESCE(SUM(l.amount), 0) AS ledgerSum
       FROM users u LEFT JOIN chip_ledger l ON l.user_id = u.id
       GROUP BY u.id HAVING u.balance <> COALESCE(SUM(l.amount), 0)`,
    )
    .all<LedgerMismatch>();
  return results;
}
