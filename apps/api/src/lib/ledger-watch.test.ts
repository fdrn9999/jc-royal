// The chips the ledger says are at a table against the chips its room holds, and each closed session against its
// cash-out row (lib/ledger-watch.ts), through the minute check on SQLite with the real migrations. Chips move as the
// room moves them (applyLedger with the session's own write in the same batch); the rooms' answers are stand-ins. A real
// room is in tests/integration/ops-log.test.ts.
import { applyLedger } from '@jc/db';
import type { MonitorRoom, MonitorSeat, OpsAlertDetail } from '@jc/types';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Env } from '../env';
import { LEDGER_COUNT_MAX } from './ledger-watch';
import { watchOps } from './ops-watch';
import { applyMigration, d1Of, loadSqlite, migratedDb } from './test-sqlite';

beforeAll(loadSqlite);

const NOW = Date.parse('2026-11-02T03:00:00Z');
const MIN = 60_000;
const T1 = 'tmoney000001';
const T2 = 'tmoney000002';

type Seat = Pick<MonitorSeat, 'stack'> & Partial<Pick<MonitorSeat, 'phase' | 'topUp'>>;
/** A room between hands with these stacks, and whatever else it says of itself. */
const holds = (stacks: (number | Seat)[], more: Partial<MonitorRoom> = {}) =>
  ({
    status: 'waiting',
    tournament: null,
    issues: [],
    seats: stacks.map((s, seatIndex) => ({ seatIndex, phase: null, topUp: null, ...(typeof s === 'number' ? { stack: s } : s) })),
    ...more,
  }) as unknown as MonitorRoom;

type Answer = MonitorRoom | null | Error | (() => Promise<MonitorRoom>);

/** `before`: only the migrations before that one. */
function setup(before?: string) {
  const db = migratedDb(before);
  const d1 = d1Of(db);
  const env = { DB: d1 } as unknown as Env;
  for (const [id, bot] of [['ann', 0], ['ben', 0], ['cho', 0], ['bot1', 1]] as const) {
    db.prepare(`INSERT INTO users (id, email, nickname, password_hash, balance, is_bot) VALUES (?1, ?1 || '@test.dev', 'Nick ' || ?1, 'x', 100000, ?2)`).run(id, bot);
  }
  for (const id of [T1, T2]) {
    db.prepare(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status) VALUES (?1, ?1, 6, 5, 10, 200, 2000, 'open')`).run(id);
  }
  /** As a room does it: the ledger row and the session in one batch. */
  const sit = async (user: string, table: string, amount: number) => {
    const sid = `${table}-${user}`;
    const r = await applyLedger(d1, { userId: user, type: 'buy_in', amount: -amount, idempotencyKey: `buyin:${sid}`, tableId: table, refId: sid }, (id) => [
      d1
        .prepare(`INSERT INTO table_sessions (id, table_id, user_id, seat_index, buy_in, status) SELECT ?1, ?2, ?3, 0, ?4, 'seated' WHERE EXISTS (SELECT 1 FROM chip_ledger WHERE id = ?5)`)
        .bind(sid, table, user, amount, id),
      d1.prepare(`UPDATE tables SET live_seated = live_seated + 1 WHERE id = ?1`).bind(table),
    ]);
    expect(r.status).toBe('applied');
    return sid;
  };
  const topUp = (user: string, table: string, amount: number, key: string) =>
    applyLedger(d1, { userId: user, type: 'top_up', amount: -amount, idempotencyKey: `topup:${table}-${user}:${key}`, tableId: table, refId: `${table}-${user}` }, () => [
      d1.prepare(`UPDATE table_sessions SET buy_in = buy_in + ?1 WHERE id = ?2`).bind(amount, `${table}-${user}`),
    ]);
  const leave = async (user: string, table: string, amount: number, at = NOW) => {
    const sid = `${table}-${user}`;
    const close = [
      d1.prepare(`UPDATE table_sessions SET status = 'closed', cash_out = ?2, closed_at = ?3 WHERE id = ?1`).bind(sid, amount, at),
      d1.prepare(`UPDATE tables SET live_seated = live_seated - 1 WHERE id = ?1`).bind(table),
    ];
    if (amount <= 0) await d1.batch(close);
    else await applyLedger(d1, { userId: user, type: 'cash_out', amount, idempotencyKey: `cashout:${sid}`, tableId: table, refId: sid }, () => close);
  };
  const asked: string[] = [];
  const check = (at: number, answers: Record<string, Answer> = {}) => {
    asked.length = 0;
    return watchOps(env, at, async (id) => {
      asked.push(id);
      const a = answers[id];
      if (a instanceof Error) throw a;
      if (typeof a === 'function') return a();
      return a === undefined ? holds([]) : a;
    });
  };
  /** Every row of the monitor's, a first sighting included (`open: false`). */
  const found = () =>
    (
      db.prepare(`SELECT table_id, severity, detail, confirmed_at, seen FROM ops_alerts WHERE code = 'ledger_mismatch' AND resolved_at IS NULL ORDER BY table_id`).all() as {
        table_id: string;
        severity: string;
        detail: string;
        confirmed_at: number | null;
        seen: number;
      }[]
    ).map((r) => ({ table: r.table_id, open: r.confirmed_at !== null, severity: r.severity, detail: JSON.parse(r.detail) as OpsAlertDetail, seen: r.seen }));
  const log = () => (db.prepare(`SELECT kind, summary FROM ops_events WHERE code = 'ledger_mismatch' ORDER BY at, rowid`).all() as { kind: string; summary: string }[]).map((e) => [e.kind, e.summary]);
  return { db, d1, env, sit, topUp, leave, check, found, log, asked };
}

/** Ann won 300 from Ben at T1 and left with 1300; Ben still sits there with 700. Cho sits at T2 with 1000. */
async function played() {
  const s = setup();
  await s.sit('ann', T1, 1000);
  await s.sit('ben', T1, 1000);
  await s.sit('cho', T2, 1000);
  await s.leave('ann', T1, 1300);
  return { ...s, right: { [T1]: holds([700]), [T2]: holds([1000]) } };
}

describe('a wrong cash-out is found', () => {
  it('books in order: nothing is noted, not even a first sighting', async () => {
    const { check, found, log, right } = await played();
    for (let n = 0; n < 4; n++) await check(NOW + n * MIN, right);
    expect(found()).toEqual([]);
    expect(log()).toEqual([]);
  });

  it('a cash-out row of another amount than the seat was paid: one alert, from the second check, ended by the correction', async () => {
    const { db, check, found, log, right } = await played();
    db.prepare(`UPDATE chip_ledger SET amount = 3000, balance_after = balance_after + 1700 WHERE idempotency_key = 'cashout:${T1}-ann'`).run();
    db.prepare(`UPDATE users SET balance = balance + 1700 WHERE id = 'ann'`).run();

    await check(NOW, right);
    expect(found()).toMatchObject([{ table: T1, open: false }]);
    expect(log()).toEqual([]);
    await check(NOW + MIN, right);
    expect(found()).toEqual([{ table: T1, open: true, severity: 'error', detail: { ledger: -1000, room: 700, sessions: `${T1}-ann`, n: 1 }, seen: 2 }]);
    await check(NOW + 2 * MIN, right);
    expect(found()).toHaveLength(1);
    expect(log()).toEqual([['alert_opened', 'ledger -1000, table 700, cash-outs not as in the ledger 1']]);

    // Put right by hand (the running totals have read the row already, so they start again).
    db.prepare(`UPDATE chip_ledger SET amount = 1300 WHERE idempotency_key = 'cashout:${T1}-ann'`).run();
    db.exec(`DELETE FROM table_chips; UPDATE ledger_watch SET seq = 0`);
    await check(NOW + 3 * MIN, right);
    expect(found()).toEqual([]);
    expect(log().map((e) => e[0])).toEqual(['alert_opened', 'alert_resolved']);
  });

  it('a session closed with chips and no cash-out row: one alert, though its table is empty and its room is not asked', async () => {
    const { db, check, found, log, right, asked } = await played();
    db.prepare(`UPDATE table_sessions SET status = 'closed', cash_out = 1000, closed_at = ?1 WHERE id = '${T2}-cho'`).run(NOW);
    db.prepare(`UPDATE tables SET live_seated = 0 WHERE id = '${T2}'`).run();
    for (let n = 0; n < 3; n++) await check(NOW + n * MIN, { [T1]: right[T1]! });
    expect(asked).toEqual([T1]);
    expect(found()).toEqual([{ table: T2, open: true, severity: 'error', detail: { ledger: 1000, room: 0, sessions: `${T2}-cho`, n: 1 }, seen: 3 }]);
    expect(log()).toHaveLength(1);

    // Long after, the session is out of the window of the last ones closed: still wrong, still open.
    await check(NOW + 300 * MIN, { [T1]: right[T1]! });
    expect(found()).toMatchObject([{ table: T2, open: true, detail: { sessions: `${T2}-cho` } }]);
  });

  it('a session whose own record is wrong while the chips add up', async () => {
    const { db, check, found, right } = await played();
    db.prepare(`UPDATE table_sessions SET cash_out = 0 WHERE id = '${T1}-ann'`).run();
    await check(NOW, right);
    await check(NOW + MIN, right);
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { sessions: `${T1}-ann`, n: 1 } }]);
    expect(found()[0]!.detail).not.toHaveProperty('ledger');
    await check(NOW + 300 * MIN, right);
    expect(found()).toHaveLength(1);
    db.prepare(`UPDATE table_sessions SET cash_out = 1300 WHERE id = '${T1}-ann'`).run();
    await check(NOW + 301 * MIN, right);
    expect(found()).toEqual([]);
  });

  it('chips a room lost or made while every session and its row agree', async () => {
    const { check, found, right } = await played();
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { ...right, [T2]: holds([400, 500]) });
    expect(found()).toMatchObject([{ table: T2, open: true, detail: { ledger: 1000, room: 900 } }]);
    // The chips are there again: ended by itself.
    await check(NOW + 2 * MIN, right);
    expect(found()).toEqual([]);
  });

  it('chips left on an empty table, and more tables wrong than one: an alert each', async () => {
    const { leave, check, found, right } = await played();
    await leave('cho', T2, 600);
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { ...right, [T1]: holds([701]) });
    expect(found()).toMatchObject([
      { table: T1, open: true, detail: { ledger: 700, room: 701 } },
      { table: T2, open: true, detail: { ledger: 400, room: 0 } },
    ]);
  });

  it('more wrong sessions than an alert names: the rest are looked at too until they are right, however long ago they closed', async () => {
    const { db, check, found, right } = await played();
    for (let n = 0; n < 11; n++) {
      db.prepare(`INSERT INTO table_sessions (id, table_id, user_id, seat_index, buy_in, cash_out, status, closed_at) VALUES (?1, ?2, 'ann', 0, 100, 100, 'closed', ?3)`).run(`old-${n}`, T1, NOW);
    }
    const correct = (ids: string[]) => ids.forEach((id) => db.prepare(`UPDATE table_sessions SET cash_out = 0 WHERE id = ?1`).run(id));
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, right);
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { n: 11 } }]);

    // Long after they closed, the ten it names are corrected.
    for (let n = 30; n < 32; n++) await check(NOW + n * MIN, right);
    const named = found()[0]!.detail.sessions!.split(',');
    expect(named).toHaveLength(10);
    correct(named);
    await check(NOW + 32 * MIN, right);
    const last = Array.from({ length: 11 }, (_, n) => `old-${n}`).filter((id) => !named.includes(id));
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { sessions: last.join(), n: 1 } }]);
    correct(last);
    await check(NOW + 33 * MIN, right);
    expect(found()).toEqual([]);
  });

  it('a session closed while the checks stood still is found although the first check after it could not compare', async () => {
    const { db, d1, env, leave, check, found, right } = await played();
    await check(NOW, right);
    await leave('cho', T2, 1000, NOW + 5 * MIN);
    db.prepare(`UPDATE table_sessions SET cash_out = 900 WHERE id = '${T2}-cho'`).run();
    const after = { ...right, [T2]: holds([]) };

    // Only the reading of the cash-outs fails; the rest of the check goes on.
    let refused = 0;
    env.DB = {
      batch: d1.batch.bind(d1),
      prepare: (sql: string) => {
        if (!sql.includes(`'cashout:' ||`)) return d1.prepare(sql);
        refused++;
        throw new Error('D1_ERROR: internal error');
      },
    } as unknown as D1Database;
    await check(NOW + 20 * MIN, after);
    expect(refused).toBe(1);
    expect(db.prepare(`SELECT checked_at FROM ops_watch`).all()).toEqual([{ checked_at: NOW + 20 * MIN }]);

    env.DB = d1;
    for (let n = 21; n < 23; n++) await check(NOW + n * MIN, after);
    expect(found()).toMatchObject([{ table: T2, open: true, detail: { sessions: `${T2}-cho`, n: 1 } }]);
  });
});

describe('no false alarm', () => {
  // Each of these shows other chips than the ledger for a moment, or may: the table is not compared at all.
  const cases: [string, MonitorRoom | null | Error][] = [
    ['a hand is running (chips are in the pot)', holds([650], { status: 'playing' })],
    ['a cash-out was paid, and the seat is not free yet', holds([700, { stack: 1300, phase: 'cashing' }])],
    ['a cash-out is waiting for its retry', holds([700, { stack: 1300, phase: 'cashing' }], { issues: ['cashing_seat'] })],
    ['a buy-in is not in the ledger yet', holds([700, { stack: 500, phase: 'pending' }], { issues: ['pending_seat'] })],
    ['a top-up is on its way', holds([{ stack: 600, topUp: 'debiting' }], { issues: ['topup_debiting'] })],
    ['a top-up waits for the hand to end', holds([{ stack: 600, topUp: 'queued' }])],
    ['finished hands are not recorded yet', holds([650], { issues: ['unrecorded_hands'] })],
    ['the table is closing', holds([650], { status: 'closing' })],
    ['the room did not answer', null],
    ['the room failed', new Error('room_unavailable')],
    ['the table plays a tournament', holds([5000, 5000], { tournament: { id: 't' } as unknown as MonitorRoom['tournament'] })],
  ];
  for (const [name, answer] of cases) {
    it(`${name}: not compared, however often it is seen`, async () => {
      const { check, found, right } = await played();
      for (let n = 0; n < 3; n++) await check(NOW + n * MIN, { ...right, [T1]: answer });
      expect(found()).toEqual([]);
    });

    it(`${name}: an open alert is neither ended nor counted`, async () => {
      const { check, found, right } = await played();
      for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { ...right, [T1]: holds([900]) });
      const before = found();
      expect(before).toMatchObject([{ table: T1, open: true, seen: 2 }]);
      await check(NOW + 2 * MIN, { ...right, [T1]: answer });
      expect(found()).toEqual(before);
    });
  }

  it('a buy-in in the ledger whose seat is still pending', async () => {
    const { sit, check, found, right } = await played();
    await sit('ann', T2, 500);
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { ...right, [T2]: holds([1000, { stack: 500, phase: 'pending' }], { issues: ['pending_seat'] }) });
    expect(found()).toEqual([]);
    await check(NOW + 2 * MIN, { ...right, [T2]: holds([1000, 500]) });
    expect(found()).toEqual([]);
  });

  it('chips that moved while the rooms were being asked: every check, before or after the answer', async () => {
    const { sit, topUp, leave, check, found, right } = await played();
    // The room answers, then the member buys in: the ledger is ahead of the answer.
    await check(NOW, { ...right, [T2]: async () => (await sit('ann', T2, 500), holds([1000])) });
    expect(found()).toEqual([]);
    // It is counted from the next check on.
    await check(NOW + MIN, { ...right, [T2]: holds([1000, 500]) });
    await check(NOW + 2 * MIN, { ...right, [T2]: async () => (await topUp('ann', T2, 200, 'a'), holds([1000, 700])) });
    await check(NOW + 3 * MIN, { ...right, [T2]: async () => (await leave('ann', T2, 900, NOW + 3 * MIN), holds([800, 900])) });
    expect(found()).toEqual([]);
    // The last one leaves the table while the check runs.
    await check(NOW + 4 * MIN, { ...right, [T2]: async () => (await leave('cho', T2, 800, NOW + 4 * MIN), holds([800])) });
    expect(found()).toEqual([]);
    await check(NOW + 5 * MIN, right);
    expect(found()).toEqual([]);
  });

  it('a difference that is another one each time is not raised; the same one twice is, with a hand in between', async () => {
    const { check, found, log, right } = await played();
    await check(NOW, { ...right, [T1]: holds([710]) });
    await check(NOW + MIN, { ...right, [T1]: holds([720]) });
    await check(NOW + 2 * MIN, { ...right, [T1]: holds([730]) });
    expect(found()).toMatchObject([{ table: T1, open: false, detail: { room: 730 } }]);
    await check(NOW + 3 * MIN, { ...right, [T1]: holds([600], { status: 'playing' }) });
    expect(found()).toMatchObject([{ table: T1, open: false, detail: { room: 730 } }]);
    expect(log()).toEqual([]);
    await check(NOW + 4 * MIN, { ...right, [T1]: holds([730]) });
    expect(found()).toMatchObject([{ table: T1, open: true }]);
  });

  it('the same difference while chips come and go at the table is the same problem', async () => {
    const { sit, check, found, right } = await played();
    await check(NOW, { ...right, [T1]: holds([750]) });
    await sit('cho', T1, 400);
    await check(NOW + MIN, { ...right, [T1]: holds([750, 400]) });
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { ledger: 1100, room: 1150 } }]);
  });

  it('a first sighting that is gone leaves nothing', async () => {
    const { check, found, log, right } = await played();
    await check(NOW, { ...right, [T1]: holds([750]) });
    await check(NOW + MIN, right);
    expect(found()).toEqual([]);
    expect(log()).toEqual([]);
  });

  it("table bots: their chips count like a member's, the fund's rows do not", async () => {
    const { d1, sit, leave, check, found, right } = await played();
    await applyLedger(d1, { userId: 'bot1', type: 'bot_fund', amount: 1000, idempotencyKey: `botfund:${T1}-bot1`, tableId: T1, refId: `${T1}-bot1` });
    await sit('bot1', T1, 1000);
    await check(NOW, { ...right, [T1]: holds([900, 800]) });
    await leave('bot1', T1, 800);
    await applyLedger(d1, { userId: 'bot1', type: 'bot_fund', amount: -800, idempotencyKey: `botreturn:${T1}-bot1`, tableId: T1, refId: `${T1}-bot1` });
    await check(NOW + MIN, { ...right, [T1]: holds([900]) });
    expect(found()).toEqual([]);
    // One chip off at the bot's seat would show.
    await check(NOW + 2 * MIN, { ...right, [T1]: holds([899]) });
    expect(found()).toMatchObject([{ table: T1, detail: { ledger: 900, room: 899 } }]);
  });

  it('a member who leaves with nothing has no row to miss', async () => {
    const { sit, leave, check, found, right } = await played();
    await sit('ann', T2, 500);
    await leave('cho', T2, 0);
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { ...right, [T2]: holds([1500]) });
    expect(found()).toEqual([]);
  });

  it('a room with a hand running is not compared either when D1 has nobody at its table', async () => {
    const { db, leave, check, found, asked } = await played();
    await leave('cho', T2, 600);
    db.prepare(`UPDATE tables SET live_playing = 1 WHERE id = '${T2}'`).run();
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { [T1]: holds([700]), [T2]: holds([], { status: 'playing' }) });
    expect(asked).toContain(T2);
    expect(found()).toEqual([]);
  });

  it('starts from the ledger as it is: tables open then are compared, what a table closed long ago left behind is not', async () => {
    const { db, sit, leave, check, found } = setup('0049');
    await sit('ann', T1, 1000);
    await sit('ben', T1, 1000);
    await leave('ann', T1, 1300, NOW - 90 * MIN);
    // Closed long ago with 400 chips nobody was paid.
    await sit('cho', T2, 1000);
    await leave('cho', T2, 600, NOW - 90 * MIN);
    db.prepare(`UPDATE tables SET status = 'closed' WHERE id = '${T2}'`).run();
    // Closed, but a member is still seated: their cash-out is yet to come.
    db.prepare(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status) VALUES ('tmoney000003', 'T3', 6, 5, 10, 200, 2000, 'open')`).run();
    await sit('cho', 'tmoney000003', 800);
    db.prepare(`UPDATE tables SET status = 'closed' WHERE id = 'tmoney000003'`).run();
    applyMigration(db, '0049');
    await check(NOW, { [T1]: holds([700]) });
    await leave('cho', 'tmoney000003', 800, NOW + MIN);
    for (let n = 1; n < 3; n++) await check(NOW + n * MIN, { [T1]: holds([700]) });
    expect(found()).toEqual([]);
    for (let n = 3; n < 5; n++) await check(NOW + n * MIN, { [T1]: holds([701]) });
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { ledger: 700, room: 701 } }]);
  });

  it('a history longer than one check reads is counted over several, and nothing is compared before it is through', async () => {
    const { db, check, found, right } = await played();
    // Chips that went to T1 long ago and came back, in more rows than one check reads: half counted, they look wrong.
    db.exec(
      `INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, table_id, idempotency_key)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${2 * LEDGER_COUNT_MAX})
       SELECT 'old' || i, 'ann', 'top_up', CASE WHEN i <= ${LEDGER_COUNT_MAX} THEN -1 ELSE 1 END, 0, '${T1}', 'old' || i FROM n`,
    );
    const seq = () => Number(db.prepare(`SELECT seq FROM ledger_watch`).all()[0]!.seq);
    await check(NOW, right);
    expect(seq()).toBe(LEDGER_COUNT_MAX);
    await check(NOW + MIN, right);
    expect(found()).toEqual([]);
    await check(NOW + 2 * MIN, { ...right, [T1]: holds([701]) });
    expect(seq()).toBe(Number(db.prepare(`SELECT MAX(rowid) AS n FROM chip_ledger`).all()[0]!.n));
    expect(found()).toMatchObject([{ table: T1, detail: { ledger: 700, room: 701 } }]);
  });
});

describe('a known difference is accepted by hand (docs/CONTROL_CENTER.md)', () => {
  /** The statement of the document: `by` is what the room has more (or less) than the ledger. Only the running total. */
  const accept = (db: ReturnType<typeof setup>['db'], table: string, by: number) =>
    db.prepare(`INSERT INTO table_chips (table_id, chips) VALUES (?1, ?2) ON CONFLICT (table_id) DO UPDATE SET chips = chips + excluded.chips`).run(table, by);
  /** Counts the ledger again as the document says. */
  const recount = (db: ReturnType<typeof setup>['db']) => {
    db.exec(`DROP TABLE table_chips; DROP TABLE ledger_watch; DROP TABLE ledger_unlike`);
    applyMigration(db, '0049');
  };

  it('an old difference at an open table stays until it is accepted; then the alert ends, and the next one is raised again', async () => {
    const { db, sit, leave, check, found, log } = setup('0049');
    await sit('ann', T1, 1000);
    await sit('ben', T1, 1000);
    await leave('ann', T1, 1300, NOW - 90 * MIN);
    applyMigration(db, '0049');
    // 50 chips went missing at this table long ago.
    for (let n = 0; n < 3; n++) await check(NOW + n * MIN, { [T1]: holds([650]) });
    recount(db);
    await check(NOW + 3 * MIN, { [T1]: holds([650]) });
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { ledger: 700, room: 650 }, seen: 4 }]);

    const books = () => JSON.stringify(['chip_ledger', 'users', 'table_sessions', 'bot_fund'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
    const before = books();
    accept(db, T1, 650 - 700);
    await check(NOW + 4 * MIN, { [T1]: holds([650]) });
    expect(found()).toEqual([]);
    expect(log().map((e) => e[0])).toEqual(['alert_opened', 'alert_resolved']);
    expect(books()).toBe(before);

    // Chips come and go: in order from here on.
    await sit('cho', T1, 400);
    await check(NOW + 5 * MIN, { [T1]: holds([600, 450]) });
    await leave('cho', T1, 450, NOW + 6 * MIN);
    await check(NOW + 6 * MIN, { [T1]: holds([600]) });
    expect(found()).toEqual([]);

    // Ten more go missing: a new alert, about these ten only.
    await check(NOW + 7 * MIN, { [T1]: holds([590]) });
    expect(found()).toMatchObject([{ table: T1, open: false }]);
    await check(NOW + 8 * MIN, { [T1]: holds([590]) });
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { ledger: 600, room: 590 }, seen: 2 }]);
    expect(log().map((e) => e[0])).toEqual(['alert_opened', 'alert_resolved', 'alert_opened']);

    // Counting again forgets what was accepted.
    recount(db);
    await check(NOW + 9 * MIN, { [T1]: holds([600]) });
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { ledger: 650, room: 600 } }]);
  });

  it('chips at a table the ledger has none for', async () => {
    const { db, check, found, right } = await played();
    const T3 = 'tmoney000003';
    db.prepare(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status, live_seated) VALUES (?1, 'T3', 6, 5, 10, 200, 2000, 'open', 1)`).run(T3);
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { ...right, [T3]: holds([40]) });
    expect(found()).toMatchObject([{ table: T3, open: true, detail: { ledger: 0, room: 40 } }]);
    accept(db, T3, 40);
    await check(NOW + 2 * MIN, { ...right, [T3]: holds([40]) });
    expect(found()).toEqual([]);
  });

  it('a cash-out that is not as in the ledger is not accepted this way', async () => {
    const { db, check, found, right } = await played();
    db.prepare(`UPDATE table_sessions SET cash_out = 1250 WHERE id = '${T1}-ann'`).run();
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { ...right, [T1]: holds([750]) });
    expect(found()).toMatchObject([{ table: T1, open: true, detail: { ledger: 700, room: 750, sessions: `${T1}-ann`, n: 1 } }]);
    accept(db, T1, 50);
    await check(NOW + 2 * MIN, { ...right, [T1]: holds([750]) });
    expect(found()).toEqual([{ table: T1, open: true, severity: 'error', detail: { sessions: `${T1}-ann`, n: 1 }, seen: 3 }]);
  });
});

describe('what the monitor does not do', () => {
  it('changes no chip, session or ledger row, and names no member', async () => {
    const { db, check, found, right } = await played();
    const books = () => JSON.stringify(['chip_ledger', 'users', 'table_sessions', 'bot_fund'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
    const before = books();
    for (let n = 0; n < 3; n++) await check(NOW + n * MIN, { ...right, [T1]: holds([1]) });
    expect(found()).toHaveLength(1);
    expect(books()).toBe(before);
    const kept = JSON.stringify([db.prepare(`SELECT * FROM ops_alerts`).all(), db.prepare(`SELECT * FROM ops_events`).all()]);
    expect(kept).not.toMatch(/Nick |test\.dev/);
  });

  it('asks no room the check did not ask anyway', async () => {
    const { db, check, asked, right } = await played();
    // Only bots at T2, no hand: not in play.
    db.prepare(`UPDATE tables SET live_bots = live_seated WHERE id = '${T2}'`).run();
    await check(NOW, right);
    expect(asked).toEqual([T1]);
  });

  it('when it cannot read its totals, the other alerts are raised all the same and its own stay as they are', async () => {
    const { db, check, found, right } = await played();
    for (let n = 0; n < 2; n++) await check(NOW + n * MIN, { ...right, [T1]: holds([1]) });
    const before = found();
    db.exec(`DROP TABLE table_chips`);
    db.prepare(`UPDATE tables SET status = 'closed' WHERE id = '${T2}'`).run();
    await check(NOW + 2 * MIN, right);
    expect(found()).toEqual(before);
    expect(db.prepare(`SELECT code FROM ops_alerts WHERE resolved_at IS NULL ORDER BY code`).all()).toEqual([{ code: 'ledger_mismatch' }, { code: 'seated_on_closed' }]);
  });
});
