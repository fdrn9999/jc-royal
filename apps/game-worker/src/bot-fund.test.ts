// The bot fund's books (bots.ts botBuyIn / botCashOut, migration 0047): the fund issues what a bot's wallet is short of
// a buy-in, and takes the wallet back, up to what it has out, when the bot stands up. `bot_fund.issued` is what it has
// out, its policy limit caps that, and members' wallets + bots' wallets − issued never changes.
import { applyLedger, findLedgerMismatches } from '@jc/db';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyMigration, d1Of, loadSqlite, migratedDb, type SqliteDb } from '../../api/src/lib/test-sqlite';
import { botBuyIn, botCashOut, pickBot, type BotAccount } from './bots';

const TABLE = 't-1';
const one = <T,>(db: SqliteDb, sql: string) => db.prepare(sql).all()[0] as T;
const issued = (db: SqliteDb) => one<{ i: number }>(db, 'SELECT issued AS i FROM bot_fund WHERE id = 1').i;
const wallet = (db: SqliteDb, id: string) => one<{ b: number }>(db, `SELECT balance AS b FROM users WHERE id = '${id}'`).b;
const returns = (db: SqliteDb) =>
  db.prepare(`SELECT user_id AS bot, amount, balance_after AS after, idempotency_key AS key, memo FROM chip_ledger WHERE idempotency_key GLOB 'botreturn:*' ORDER BY rowid`).all();
function setLimit(db: SqliteDb, fundLimit: number) {
  db.exec(`INSERT INTO bot_policies (version, enabled, fund_limit, max_bots, change, reason)
    SELECT version + 1, 1, ${fundLimit}, 20, 'policy', 'test' FROM bot_policies ORDER BY version DESC LIMIT 1`);
}

describe('the bot fund', () => {
  let db: SqliteDb;
  let d1: D1Database;
  let n = 0;
  /** Seats the richest idle bot (but `exclude`) with `amount` chips at a new session. */
  async function sit(amount: number, exclude: string[] = []) {
    const bot: BotAccount = await pickBot(d1, exclude);
    const sid = `s-${++n}`;
    const r = await botBuyIn(d1, { bot, tableId: TABLE, tableSessionId: sid, seatIndex: 0, amount });
    return { bot: bot.id, sid, r };
  }
  const stand = (bot: string, sid: string, amount: number) => botCashOut(d1, { botId: bot, tableId: TABLE, tableSessionId: sid, amount });

  beforeAll(loadSqlite);
  beforeEach(() => {
    db = migratedDb();
    d1 = d1Of(db);
    n = 0;
    db.exec(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in) VALUES ('${TABLE}', 't', 6, 5, 10, 200, 1000)`);
  });

  it('takes a winning bot’s wallet back up to what it has out; the winnings stay in the wallet and are played first', async () => {
    setLimit(db, 1000);
    const a = await sit(500);
    expect(a.r).toEqual({ ok: true, funded: 500 });
    expect(issued(db)).toBe(500);

    await stand(a.bot, a.sid, 700);
    expect(wallet(db, a.bot)).toBe(200);
    expect(issued(db)).toBe(0);
    expect(returns(db)).toEqual([{ bot: a.bot, amount: -500, after: 200, key: `botreturn:${a.sid}`, memo: 'bot return' }]);
    // A retry finds the cash-out and the return done.
    await stand(a.bot, a.sid, 700);
    expect([wallet(db, a.bot), issued(db), returns(db).length]).toEqual([200, 0, 1]);

    // The same bot sits again on its 200 first: the fund issues 300, and takes back only those.
    const b = await sit(500);
    expect(b.bot).toBe(a.bot);
    expect(b.r).toEqual({ ok: true, funded: 300 });
    await stand(b.bot, b.sid, 500);
    expect([wallet(db, a.bot), issued(db)]).toEqual([200, 0]);
    expect(await findLedgerMismatches(d1)).toEqual([]);
  });

  it('takes back what a losing bot has left; what members won stays out, and the limit counts only what is out', async () => {
    setLimit(db, 800);
    const a = await sit(500);
    await stand(a.bot, a.sid, 300);
    expect([wallet(db, a.bot), issued(db)]).toEqual([0, 200]);
    expect(returns(db)).toEqual([{ bot: a.bot, amount: -300, after: 0, key: `botreturn:${a.sid}`, memo: 'bot return' }]);

    // 1000 issued in all is past the limit of 800, but only 700 is out.
    const b = await sit(500);
    expect(b.r).toEqual({ ok: true, funded: 500 });
    expect(issued(db)).toBe(700);
    // Out of chips: nothing to give back.
    await stand(b.bot, b.sid, 0);
    expect([wallet(db, b.bot), issued(db), returns(db).length]).toEqual([0, 700, 1]);
    expect(one<{ s: string }>(db, `SELECT status AS s FROM table_sessions WHERE id = '${b.sid}'`).s).toBe('closed');

    // 200 more would pass the limit.
    const c = await sit(200);
    expect(c.r).toEqual({ ok: false, code: 'fund_exhausted' });
    expect(issued(db)).toBe(700);
    expect(await findLedgerMismatches(d1)).toEqual([]);
  });

  it('gives nothing back while the bot is still seated elsewhere', async () => {
    setLimit(db, 1000);
    const a = await sit(500);
    db.exec(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in) VALUES ('t-2', 't2', 6, 5, 10, 200, 1000);
      INSERT INTO table_sessions (id, user_id, table_id, seat_index, buy_in, status) VALUES ('elsewhere', '${a.bot}', 't-2', 0, 0, 'seated')`);
    await stand(a.bot, a.sid, 500);
    expect([wallet(db, a.bot), issued(db), returns(db).length]).toEqual([500, 500, 0]);
  });

  // A cash-out whose D1 call failed is paid again by the room's retry alarm, even when the first one committed; by then
  // the bot is idle and the fund may have chips out again. Only the transaction that closed the session gives back.
  it('gives nothing back on a retry of a cash-out that gave nothing back, after the fund went out again', async () => {
    setLimit(db, 2000);
    const a = await sit(500);
    await stand(a.bot, a.sid, 1000);
    expect([wallet(db, a.bot), issued(db)]).toEqual([500, 0]);
    // It sits on its own 500 and stands up with 600, the fund having nothing out: nothing goes back.
    const a2 = await sit(500);
    expect(a2).toMatchObject({ bot: a.bot, r: { ok: true, funded: 0 } });
    await stand(a.bot, a2.sid, 600);
    expect([wallet(db, a.bot), issued(db), returns(db).length]).toEqual([600, 0, 1]);
    // Another bot is funded and seated, then the first cash-out is paid again.
    const b = await sit(500, [a.bot]);
    expect(b.r).toEqual({ ok: true, funded: 500 });
    await stand(a.bot, a2.sid, 600);
    expect([wallet(db, a.bot), issued(db), returns(db).length]).toEqual([600, 500, 1]);
    expect(await findLedgerMismatches(d1)).toEqual([]);
  });

  it('gives nothing back on a retry of a bust, after the fund topped the idle bot up for its next buy-in', async () => {
    setLimit(db, 2000);
    const a = await sit(500);
    await stand(a.bot, a.sid, 0);
    expect([wallet(db, a.bot), issued(db), returns(db).length]).toEqual([0, 500, 0]);
    // Another table issues its next buy-in (botBuyIn's first transaction; the buy-in itself is the second).
    await applyLedger(d1, { userId: a.bot, type: 'bot_fund', amount: 500, idempotencyKey: 'botfund:next', memo: 'bot fund' }, (id) => [
      d1.prepare(`UPDATE bot_fund SET issued = issued + 500 WHERE id = 1 AND EXISTS (SELECT 1 FROM chip_ledger WHERE id = ?1)`).bind(id),
    ]);
    await stand(a.bot, a.sid, 0);
    expect([wallet(db, a.bot), issued(db), returns(db).length]).toEqual([500, 1000, 0]);
    const next = await sit(500);
    expect(next).toMatchObject({ bot: a.bot, r: { ok: true, funded: 0 } });
    expect(await findLedgerMismatches(d1)).toEqual([]);
  });
});

describe('migration 0047', () => {
  beforeAll(loadSqlite);

  it('gives back what bot wallets hold, bot by bot, until the fund has nothing out', () => {
    const db = migratedDb('0047');
    const bots = [
      ['b1', 50],
      ['b2', 70],
      ['b3', 0],
      ['b4', 30],
    ] as const;
    for (const [id, balance] of bots) {
      db.exec(`INSERT INTO users (id, email, password_hash, nickname, balance, is_bot) VALUES ('${id}', '${id}@bots.invalid', 'bot:no-sign-in', '${id}', ${balance}, 1);
        INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, idempotency_key, memo) VALUES ('f-${id}', '${id}', 'bot_fund', ${balance}, ${balance}, 'botfund:x-${id}', 'bot fund')`);
    }
    db.exec(`INSERT INTO users (id, email, password_hash, nickname, balance) VALUES ('m', 'm@x.dev', 'x', 'm', 1000);
      INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, idempotency_key) VALUES ('g', 'm', 'signup_grant', 1000, 1000, 'signup:m');
      UPDATE bot_fund SET issued = 100 WHERE id = 1`);
    const books = () => one<{ n: number }>(db, `SELECT (SELECT SUM(balance) FROM users) - (SELECT issued FROM bot_fund WHERE id = 1) AS n`).n;
    const before = books();

    applyMigration(db, '0047');
    expect(issued(db)).toBe(0);
    expect(db.prepare(`SELECT id, balance FROM users WHERE is_bot = 1 ORDER BY id`).all()).toEqual([
      { id: 'b1', balance: 0 },
      { id: 'b2', balance: 20 },
      { id: 'b3', balance: 0 },
      { id: 'b4', balance: 30 },
    ]);
    expect(returns(db)).toEqual([
      { bot: 'b1', amount: -50, after: 0, key: 'botreturn:0047:b1', memo: 'bot return' },
      { bot: 'b2', amount: -50, after: 20, key: 'botreturn:0047:b2', memo: 'bot return' },
    ]);
    expect(books()).toBe(before);
    const ledger = db.prepare(`SELECT u.id FROM users u LEFT JOIN chip_ledger l ON l.user_id = u.id GROUP BY u.id HAVING u.balance <> COALESCE(SUM(l.amount), 0)`).all();
    expect(ledger).toEqual([]);
  });

  it('gives back every wallet when the fund has more out than bots hold', () => {
    const db = migratedDb('0047');
    db.exec(`INSERT INTO users (id, email, password_hash, nickname, balance, is_bot) VALUES ('b1', 'b1@bots.invalid', 'bot:no-sign-in', 'b1', 40, 1);
      INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, idempotency_key, memo) VALUES ('f-b1', 'b1', 'bot_fund', 40, 40, 'botfund:x', 'bot fund');
      UPDATE bot_fund SET issued = 100 WHERE id = 1`);
    applyMigration(db, '0047');
    expect([wallet(db, 'b1'), issued(db)]).toEqual([0, 60]);
  });
});
