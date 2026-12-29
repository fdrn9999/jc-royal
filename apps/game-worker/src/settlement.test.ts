import { findLedgerMismatches } from '@jc/db';
import { HandEngine } from '@jc/poker-engine';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../../api/src/lib/test-sqlite';
import { buyIn, cashOut, committedTopUp, recordHand, settleBuyIn, settleTopUp, topUp } from './settlement';

/**
 * The room asks the ledger about a buy-in or top-up whose D1 call failed. The call may still be on its way then: what the
 * room was told has to stay true when it arrives.
 */
describe('a wallet movement whose outcome is unknown', () => {
  let db: SqliteDb;
  let d1: D1Database;
  const me = 'u-1';
  const seat = { userId: me, tableId: 't-1', tableSessionId: 's-1', seatIndex: 0, amount: 500 };
  const charge = { userId: me, tableId: 't-1', tableSessionId: 's-1', amount: 200, key: 'topup:s-1:req-1', memo: 'top-up' };

  const balance = () => (db.prepare('SELECT balance FROM users WHERE id = ?').all(me)[0] as { balance: number }).balance;
  const sessions = () => db.prepare('SELECT id, status, buy_in AS buyIn FROM table_sessions').all();
  const ledger = () => db.prepare('SELECT type, amount, balance_after AS after FROM chip_ledger ORDER BY rowid').all();

  beforeAll(loadSqlite);
  beforeEach(() => {
    db = migratedDb();
    d1 = d1Of(db);
    db.exec(`INSERT INTO users (id, email, password_hash, nickname, balance) VALUES ('${me}', 'a@x.dev', 'x', 'a', 1000);
      INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, idempotency_key) VALUES ('g', '${me}', 'signup_grant', 1000, 1000, 'signup:${me}');
      INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in) VALUES ('t-1', 't', 6, 5, 10, 200, 1000);`);
  });

  it('a buy-in that landed is confirmed, again and again', async () => {
    expect(await buyIn(d1, seat)).toMatchObject({ ok: true, balanceAfter: 500 });
    expect(await settleBuyIn(d1, seat)).toBe(true);
    expect(await settleBuyIn(d1, seat)).toBe(true);
    expect(balance()).toBe(500);
    expect(sessions()).toEqual([{ id: 's-1', status: 'seated', buyIn: 500 }]);
  });

  it('a buy-in given up on takes nothing when its write arrives after all', async () => {
    expect(await settleBuyIn(d1, seat)).toBe(false);
    // The batch that was on its way: the seat it was for is gone.
    await expect(buyIn(d1, seat)).rejects.toThrow('given up');
    expect(balance()).toBe(1000);
    expect(sessions()).toEqual([]);
    expect(await settleBuyIn(d1, seat)).toBe(false);
    expect(await findLedgerMismatches(d1)).toEqual([]);
    expect(ledger()).toEqual([
      { type: 'signup_grant', amount: 1000, after: 1000 },
      { type: 'buy_in', amount: 0, after: 1000 },
    ]);
    // The member sits down again: a new session.
    expect(await buyIn(d1, { ...seat, tableSessionId: 's-2' })).toMatchObject({ ok: true, balanceAfter: 500 });
    await cashOut(d1, { userId: me, tableId: 't-1', tableSessionId: 's-2', amount: 500 });
    expect(balance()).toBe(1000);
  });

  it('a top-up that landed is counted at what the ledger took', async () => {
    await buyIn(d1, seat);
    expect(await topUp(d1, charge)).toBe('applied');
    expect(await settleTopUp(d1, charge)).toBe(200);
    expect(await settleTopUp(d1, charge)).toBe(200);
    expect(balance()).toBe(300);
  });

  it('a top-up given up on takes nothing when its write arrives after all', async () => {
    await buyIn(d1, seat);
    expect(await settleTopUp(d1, charge)).toBeNull();
    await expect(topUp(d1, charge)).rejects.toThrow('given up');
    expect(balance()).toBe(500);
    expect(sessions()).toEqual([{ id: 's-1', status: 'seated', buyIn: 500 }]);
    expect(await settleTopUp(d1, charge)).toBeNull();
    expect(await findLedgerMismatches(d1)).toEqual([]);
    // Known from the ledger as an attempt that took nothing (null would be one never made).
    expect(await committedTopUp(d1, charge.key)).toBe(0);
    expect(await committedTopUp(d1, 'topup:s-1:other')).toBeNull();
  });

  it('an account that is gone took nothing', async () => {
    expect(await settleBuyIn(d1, { ...seat, userId: 'nobody' })).toBe(false);
    expect(await settleTopUp(d1, { ...charge, userId: 'nobody' })).toBeNull();
    expect(ledger()).toHaveLength(1);
  });
});

/** A finished hand stays after its players' accounts are gone: what is kept of it says who played by member id only. */
describe("a finished hand's record", () => {
  beforeAll(loadSqlite);

  it('keeps the whole engine log, and no nickname in it', async () => {
    const db = migratedDb();
    // The last one is also a word of the log itself.
    const players = { 'u-1': '바다거북', 'u-2': 'River_Queen', 'u-3': 'seats' };
    for (const [id, nickname] of Object.entries(players)) {
      db.prepare("INSERT INTO users (id, email, password_hash, nickname, balance) VALUES (?, ? || '@x.dev', 'x', ?, 0)").run(id, id, nickname);
    }
    db.exec("INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in) VALUES ('t-1', 't', 6, 5, 10, 200, 1000)");
    const hand = HandEngine.start({
      handId: 'h-1',
      rules: { maxSeats: 6, smallBlind: 5, bigBlind: 10, turnMs: 20_000 },
      seats: Object.entries(players).map(([playerId, displayName], seatIndex) => ({ playerId, displayName, seatIndex, stack: 1000 })),
      buttonSeat: 0,
      now: 1_000,
    });
    for (let i = 0; !hand.isSettled; i++) {
      const actor = hand.actorId()!;
      const type = hand.legalOptions(actor).some((o) => o.type === 'check') ? 'check' : 'call';
      expect((await hand.act(actor, { type }, `i${i}`, 2_000 + i)).ok).toBe(true);
    }
    const record = hand.record(3_000, new Set());
    await recordHand(d1Of(db), 't-1', 1, record, hand.persist());

    const { log } = db.prepare('SELECT event_log AS log FROM hands').all()[0] as { log: string };
    const packed = Uint8Array.from(atob(JSON.parse(log).engine), (ch) => ch.charCodeAt(0));
    const engineLog = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    // Nothing an audit needs is missing: the log alone plays the hand again, to the same cards, bets and result.
    expect(HandEngine.restore(JSON.parse(engineLog), 4_000).record(3_000, new Set())).toEqual(record);
    for (const name of ['displayName', '바다거북', 'River_Queen']) expect(log + engineLog).not.toContain(name);
  });
});
