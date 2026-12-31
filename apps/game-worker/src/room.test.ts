import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomToken, sha256 } from '../../api/src/lib/crypto';
import { loadSqlite } from '../../api/src/lib/test-sqlite';
import { challengeWindows } from '@jc/db';
import { HandEngine } from '@jc/poker-engine';
import { avatarPath } from '@jc/types';
import { mttAnswer, mttCall, mttClock, mttSeed, mttStale, type MttCall, type MttState } from './mtt';
import { flush, roomClock, RoomHarness, type Player } from './room-harness';
import { toTournamentRow, tournamentJson } from './tournament';

let h: RoomHarness;

beforeAll(loadSqlite);
beforeEach(async () => {
  roomClock();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  h = new RoomHarness({ turnSeconds: 20 });
  await h.wake();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What a tournament takes over from its template. */
const RULES = 'capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start';

const actor = (...ps: Player[]) => ps.find((p) => p.state.hand && p.state.hand.actorSeat === p.state.you.seatIndex)!;

describe('hands D1 did not take', () => {
  it('are written oldest first', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    const inD1 = () => h.db.prepare('SELECT hand_number AS n FROM hands ORDER BY rowid').all().map((r) => r.n);
    h.d1Refuses = (sql) => sql.includes('INTO hands ');
    for (let i = 0; i < 3; i++) {
      await h.alarm();
      await actor(a, b).act('fold');
    }
    expect(inD1()).toEqual([]);
    h.d1Refuses = null;
    await h.alarm();
    expect(inD1()).toEqual([1, 2, 3]);
  });
});

describe('a recorded hand whose statistics, achievements or challenges D1 refused', () => {
  const LATER = /SET three_bet|INTO user_badges|INTO challenge_completions/;
  const waiting = () => [...h.storage.map.keys()].filter((k) => k.startsWith('unrecorded:'));
  const hands = () => h.db.prepare('SELECT id, hand_number AS n FROM hands ORDER BY hand_number').all() as { id: string; n: number }[];
  /** Whether the hand's rows have their detail statistics (their big blind comes with them). */
  const counted = (id: string) => h.db.prepare('SELECT big_blind AS bb FROM hand_players WHERE hand_id = ?').all(id).map((r) => r.bb);
  const badges = () => h.db.prepare(`SELECT user_id AS u, badge, awarded_at AS at FROM user_badges WHERE badge = 'play:first_hand' ORDER BY user_id`).all();

  it('gets them with the next retry, as of the hand’s end, and is counted once', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    h.d1Refuses = (sql) => LATER.test(sql);
    await actor(a, b).act('fold');
    const [hand] = hands();
    expect([counted(hand!.id), badges()]).toEqual([[null, null], []]);

    h.d1Refuses = null;
    const endedAt = Date.now();
    await h.alarm(Date.now() + 1_000);
    expect(counted(hand!.id)).toEqual([10, 10]);
    expect(badges()).toEqual([
      { u: 'a', badge: 'play:first_hand', at: endedAt },
      { u: 'b', badge: 'play:first_hand', at: endedAt },
    ]);
    expect(waiting()).toEqual([]);
    expect(h.db.prepare('SELECT hands_played AS n FROM tables').all()).toEqual([{ n: 1 }]);
  });

  it('is not taken for a hand D1 does not have, also by a room that starts again', async () => {
    const unrecorded = async () => ((await (await h.internal('status')).json()) as { unrecordedHands: number }).unrecordedHands;
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    h.d1Refuses = (sql) => LATER.test(sql);
    await actor(a, b).act('fold');
    expect([waiting().length, await unrecorded()]).toEqual([1, 0]);

    // D1 refuses the whole write now, so the room only has what it kept to go by.
    h.d1Refuses = (sql) => sql.includes('INTO hands ');
    await h.wake();
    expect([waiting().length, await unrecorded()]).toEqual([1, 0]);
  });

  it('holds up no other hand, and is given up on after a few tries', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    const first = a.state.hand!.id;
    // Something about this one hand fails every time.
    h.d1Refuses = (sql, params) => LATER.test(sql) && params.includes(first);
    await actor(a, b).act('fold');
    await h.alarm();
    await actor(a, b).act('fold');
    expect([waiting().length, hands().map((x) => x.n)]).toEqual([1, [1, 2]]);
    expect(counted(hands()[1]!.id)).toEqual([10, 10]);
    for (let i = 0; i < 12; i++) await h.alarm();
    expect(waiting()).toEqual([]);
    expect(counted(first)).toEqual([null, null]);
    // The table's latest problem says so.
    expect(h.db.prepare('SELECT last_issue AS s FROM tables').all()[0]!.s).toContain('hand 1 not fully counted: detail stats, achievements, challenges');
  });

  it('holds up no other hand while D1 takes nothing of it either, which costs it no try', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    const first = a.state.hand!.id;
    h.d1Refuses = (sql) => LATER.test(sql);
    await actor(a, b).act('fold');
    h.d1Refuses = (_sql, params) => params.includes(first);
    await h.alarm();
    await actor(a, b).act('fold');
    expect(hands().map((x) => x.n)).toEqual([1, 2]);
    expect(counted(hands()[1]!.id)).toEqual([10, 10]);
    for (let i = 0; i < 6; i++) await h.alarm();
    expect([waiting().length, counted(first)]).toEqual([1, [null, null]]);

    h.d1Refuses = null;
    await h.alarm();
    expect([waiting(), counted(first)]).toEqual([[], [10, 10]]);
  });

  it('sets back the time of what later hands of another table had completed', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    const now = Date.now();
    const { day } = challengeWindows(now);
    h.db.exec('PRAGMA foreign_keys = OFF'); // the rows of `hands` are left out
    const hand = h.db.prepare(`INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, went_to_showdown, ended_at) VALUES (?1 || ?2, ?1, 0, '[]', 1, 1, 0, 0, 0, ?2)`);
    const completed = h.db.prepare(`INSERT INTO challenge_completions (user_id, code, period, points, completed_at) VALUES (?1, ?2, ?3, 1, ?4)`);
    const tenth = h.db.prepare(`INSERT INTO user_badges (user_id, badge, awarded_at) VALUES (?1, 'play:challenges_10', ?2)`);
    for (const u of ['a', 'b']) for (let i = 1; i <= 9; i++) completed.run(u, 'old', i, i);
    // a: this hand is the day's tenth, but D1 got the eleventh first.
    for (let i = 1; i <= 9; i++) hand.run('a', now - i * 1000);
    hand.run('a', now + 60_000);
    completed.run('a', 'd_hands_10', day.key, now + 60_000);
    tenth.run('a', now + 60_000);
    // b: D1 has more than ten, never counted; another challenge was completed after the tenth of them.
    for (let i = 11; i <= 20; i++) hand.run('b', now - i * 1000);
    completed.run('b', 'w_hands_100', 0, now - 5000);
    tenth.run('b', now - 5000);
    h.db.exec('PRAGMA foreign_keys = ON');

    await h.alarm();
    await actor(a, b).act('fold');
    const times = (sql: string) => h.db.prepare(sql).all().map((r) => [r.u, Number(r.at) - now]);
    const endedAt = Date.now() - now;
    expect(times(`SELECT user_id AS u, completed_at AS at FROM challenge_completions WHERE code = 'd_hands_10' ORDER BY 1`)).toEqual([['a', endedAt], ['b', -11_000]]);
    expect(times(`SELECT user_id AS u, awarded_at AS at FROM user_badges WHERE badge = 'play:challenges_10' ORDER BY 1`)).toEqual([['a', endedAt], ['b', -11_000]]);
  });

  it('gives nothing back to a member who withdrew in between', async () => {
    const given = () =>
      h.db
        .prepare('SELECT user_id AS u, badge AS what FROM user_badges UNION ALL SELECT user_id, code FROM challenge_completions ORDER BY 1, 2')
        .all()
        .map((r) => `${r.u} ${r.what}`);
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    // The tenth hand of a day completes a challenge.
    for (let n = 1; n <= 10; n++) {
      await h.alarm();
      if (n === 10) h.d1Refuses = (sql) => sql.includes('SET three_bet');
      await actor(a, b).act('fold');
    }
    const before = given();
    expect(before).toEqual(expect.arrayContaining(['a play:first_hand', 'a d_hands_10', 'b play:first_hand', 'b d_hands_10']));

    // Leaving, then what the withdrawal (POST /api/auth/me/delete) does to these rows.
    expect(await a.send({ t: 'leave', reqId: 'leave-request-1' })).toMatchObject({ t: 'ack' });
    h.db.exec(`UPDATE users SET status = 'deleted' WHERE id = 'a'; DELETE FROM user_badges WHERE user_id = 'a'; DELETE FROM challenge_completions WHERE user_id = 'a'`);
    expect(waiting()).toHaveLength(1);
    h.d1Refuses = null;
    await h.alarm(Date.now() + 1_000);
    expect(waiting()).toEqual([]);
    expect(given()).toEqual(before.filter((x) => x.startsWith('b ')));
  });
});

describe('the turn clock while D1 is slow', () => {
  it('an action that reached the room in time is played, although the room was waiting for D1 as the clock ran out', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    const hand1 = a.state.hand!.id;
    // The hand ends while D1 fails: its record is left to the retry.
    h.d1Gate = Promise.reject(new Error('D1 down'));
    h.d1Gate.catch(() => undefined);
    await actor(a, b).act('fold');
    while (a.state.hand?.id === hand1 || !a.state.hand) await h.alarm();
    const me = actor(a, b);
    const { id, seq, deadline } = me.state.hand!;

    // The retry starts with time left on the turn, and D1 does not answer it.
    let answer!: () => void;
    h.d1Gate = new Promise((r) => (answer = r));
    vi.setSystemTime(deadline! - 3_000);
    const retry = h.alarm(Date.now());
    await flush();
    vi.setSystemTime(deadline! - 2_000);
    const acted = me.act('call');
    await flush();
    vi.setSystemTime(deadline! + 1_000);
    h.d1Gate = null;
    answer();
    await retry;
    expect(await acted).toMatchObject({ t: 'ack' });
    expect(me.state.hand).toMatchObject({ id, stage: 'preflop', seq: seq + 1 });
    expect(me.state.seats[me.state.you.seatIndex!]!.lastAction).toMatchObject({ type: 'call' });
    // The hand whose record was late is recorded all the same.
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM hands').all()[0]!.n).toBe(1);
  });

  it('a turn that ran out is still timed out at once, also while D1 does not answer', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    const hand1 = a.state.hand!.id;
    h.d1Gate = Promise.reject(new Error('D1 down'));
    h.d1Gate.catch(() => undefined);
    await actor(a, b).act('fold');
    while (a.state.hand?.id === hand1 || !a.state.hand) await h.alarm();
    const me = actor(a, b);
    const { id, deadline } = me.state.hand!;
    let answer!: () => void;
    h.d1Gate = new Promise((r) => (answer = r));
    const late = h.alarm(deadline!);
    await flush();
    // Heads-up, the small blind's fold ends the hand: shown before D1 answers.
    expect(me.state.hand).toMatchObject({ id, stage: 'settled' });
    h.d1Gate = null;
    answer();
    await late;
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM hands').all()[0]!.n).toBe(2);
  });
});

describe('the alarm', () => {
  it('is set again when a run of it fails, and the table goes on', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    const put = vi.spyOn(h.storage, 'put').mockRejectedValue(new Error('storage'));
    await expect(h.alarm()).resolves.toBeUndefined();
    expect(h.storage.alarm).toBeGreaterThan(Date.now());
    put.mockRestore();
    for (let i = 0; i < 3 && !actor(a, b); i++) await h.alarm();
    expect(actor(a, b)).toBeDefined();
  });

  it('does not come back every moment for a table bot that cannot move: its clock decides', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    type Inside = { room: { seats: ({ userId: string; bot?: string } | null)[] }; hand: { act: () => unknown }; table: { bots: object } };
    const inside = h.room as unknown as Inside;
    Object.assign(inside.table.bots, { enabled: true, max: 1, fillTo: 2, minHumans: 1 });
    Object.assign(inside.table, { botPolicyOn: true, roomType: 'official' });
    await h.alarm();
    const me = actor(a, b);
    const { deadline } = me.state.hand!;
    const seat = me.state.you.seatIndex!;
    inside.room.seats[seat]!.bot = 'normal';
    const act = vi.spyOn(inside.hand, 'act').mockResolvedValue({ ok: false, code: 'illegal_action', reason: 'no' });
    await h.alarm(Date.now() + 5_000);
    expect(act).toHaveBeenCalled();
    expect(h.storage.alarm).toBe(deadline);
    act.mockRestore();
    await h.alarm();
    expect(me.state.hand?.actorSeat).not.toBe(seat);
  });
});

it("a seat carries its member's picture as an address of ours", async () => {
  const address = 'https://img.test/me.png';
  const me = h.member('a');
  me.ws.serializeAttachment({ ...(me.ws.deserializeAttachment() as object), avatarUrl: address });
  await me.send({ t: 'sit', seatIndex: 0, buyIn: 500, reqId: 'sit-with-picture-1' });
  const other = await h.seat('b', 1);
  for (const p of [me, other]) {
    expect(p.state.seats.map((s) => s.avatarUrl ?? null).slice(0, 2)).toEqual([avatarPath('a', address), null]);
    expect(JSON.stringify(p.ws.sent)).not.toContain('img.test');
  }
});

describe('a wallet movement whose answer was lost', () => {
  it('a top-up that landed reaches the seat by itself, also while no hand is dealt', async () => {
    const a = await h.seat('a', 0);
    h.d1Deaf = true;
    expect(await a.send({ t: 'topUp', amount: 200, reqId: 'top-up-request-1' })).toMatchObject({ t: 'error', code: 'internal' });
    h.d1Deaf = false;
    expect(h.balance('a')).toBe(10_000 - 700);
    expect(a.state.seats[0]!.stack).toBe(500);
    expect(h.storage.alarm).not.toBeNull();
    expect(h.storage.alarm! - Date.now()).toBeLessThanOrEqual(15_000);
    await h.alarm();
    expect(a.state.seats[0]!.stack).toBe(700);
    expect(h.balance('a')).toBe(10_000 - 700);
  });

  it('a buy-in that landed seats its player by itself: off the waitlist, and into the first hand', async () => {
    const a = await h.seat('a', 0);
    const b = h.member('b');
    await b.send({ t: 'waitlist', join: true, reqId: 'waitlist-request-1' });
    h.d1Deaf = true;
    expect(await b.send({ t: 'sit', seatIndex: 1, buyIn: 500, reqId: 'sit-request-1' })).toMatchObject({ t: 'error', code: 'internal' });
    h.d1Deaf = false;
    expect(h.balance('b')).toBe(10_000 - 500);
    expect(a.state.waitlist).toEqual(['b']);
    expect(h.storage.alarm! - Date.now()).toBeLessThanOrEqual(15_000);
    await h.alarm();
    expect(a.state.seats[1]).toMatchObject({ userId: 'b', stack: 500 });
    expect(a.state.waitlist).toEqual([]);
    expect(a.state.hand).toBeNull();
    await h.alarm();
    expect(a.state.hand).not.toBeNull();
    expect(h.balance('b')).toBe(10_000 - 500);
  });
});

describe('open seats while one is held for the head of the waitlist', () => {
  let left: Player[];
  /** A full table of six with `waiting` in line; then as many players leave as `open` says. */
  const freed = async (waiting: string[], open: number) => {
    const players = [];
    for (let i = 0; i < 6; i++) players.push(await h.seat(`p${i}`, i));
    const line = [];
    for (const id of waiting) {
      line.push(h.member(id));
      expect(await line.at(-1)!.send({ t: 'waitlist', join: true, reqId: `waitlist-${id}` })).toMatchObject({ t: 'ack' });
    }
    left = players.slice(0, open);
    for (const [i, p] of left.entries()) expect(await p.send({ t: 'leave', reqId: `leave-request-${i}` })).toMatchObject({ t: 'ack' });
    return line;
  };
  const sit = (p: Player, seatIndex: number) => p.send({ t: 'sit', seatIndex, buyIn: 500, reqId: `sit-request-${p.state.you.userId}-${seatIndex}` });
  const check = (userId: string) => (h.room as unknown as { seatCheck(id: string): unknown }).seatCheck(userId);
  /** The seat the control room marks as held. */
  const heldSeat = () => (h.room as unknown as { room: { reservation: { seatIndex: number } | null } }).room.reservation?.seatIndex;

  it('are for anyone once there are more than members waiting; the last one stays the head\'s', async () => {
    const [w] = await freed(['w'], 2);
    expect(w!.state.reservation).toMatchObject({ nickname: 'w' });
    const [n, m] = [h.member('n'), h.member('m')];
    for (const p of [n, m]) await p.send({ t: 'sync' });
    expect(n.state.you.canSit).toBe(true);
    expect(check('n')).toMatchObject({ ok: true });
    // Even the very seat the hold was made for: the head may take any open one, and the hold moves to one that is left.
    expect(heldSeat()).toBe(1);
    expect(await sit(n, 1)).toMatchObject({ t: 'ack' });
    expect(heldSeat()).toBe(0);
    expect(m.state.you.canSit).toBe(false);
    expect(check('m')).toEqual({ ok: false, code: 'seat_taken' });
    expect(await sit(m, 0)).toMatchObject({ t: 'error', code: 'seat_taken' });
    expect(w!.state).toMatchObject({ reservation: { nickname: 'w' }, waitlist: ['w'], you: { canSit: true } });
    expect(await sit(w!, 0)).toMatchObject({ t: 'ack' });
    expect(w!.state).toMatchObject({ reservation: null, waitlist: [] });
  });

  it('are for the next in line too, as far as they go', async () => {
    const [w, x, y] = await freed(['w', 'x', 'y'], 2);
    expect(w!.state.reservation).toMatchObject({ nickname: 'w' });
    expect([w!, x!, y!].map((p) => p.state.you.canSit)).toEqual([true, true, false]);
    expect(await sit(y!, 1)).toMatchObject({ t: 'error', code: 'seat_taken' });
    expect(await sit(x!, 1)).toMatchObject({ t: 'ack' });
    expect(w!.state).toMatchObject({ reservation: { nickname: 'w' }, waitlist: ['w', 'y'], you: { canSit: true } });
    expect(y!.state.you.canSit).toBe(false);
  });
});

describe('a room woken in the middle of a hand', () => {
  const down = () => {
    h.d1Gate = Promise.reject(new Error('D1 down'));
    h.d1Gate.catch(() => undefined);
  };

  it('plays the hand on while D1 fails, and deals no other before D1 answers', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    const first = a.state.hand!.id;
    down();
    await h.wake();
    expect(await actor(a, b).act('call')).toMatchObject({ t: 'ack' });
    expect(await actor(a, b).act('check')).toMatchObject({ t: 'ack' });
    expect(a.state.hand).toMatchObject({ id: first, stage: 'flop' });
    expect(await actor(a, b).act('check')).toMatchObject({ t: 'ack' });
    // A turn that runs out is timed out.
    const { deadline } = a.state.hand!;
    for (let i = 0; i < 5 && Date.now() < deadline!; i++) await h.alarm();
    expect(a.state.hand!.stage).not.toBe('flop');
    while (a.state.hand!.stage !== 'settled') expect(await actor(a, b).act('check')).toMatchObject({ t: 'ack' });

    // The hand is over: what an administrator changed meanwhile is read before another is dealt.
    h.db.exec(`UPDATE tables SET hands_paused = 1 WHERE id = 't-1'`);
    for (let i = 0; i < 4; i++) await h.alarm();
    expect(a.state.hand!.id).toBe(first);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM hands').all()[0]!.n).toBe(0);
    h.d1Gate = null;
    for (let i = 0; i < 3 && h.storage.alarm; i++) await h.alarm();
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM hands').all()[0]!.n).toBe(1);
    expect(a.state.hand === null || a.state.hand.id === first).toBe(true);
    expect(a.state.paused).toBe(true);
    expect(a.state.seats[0]!.stack + a.state.seats[1]!.stack).toBe(1000);
  });

  it('does not wait long for a D1 that does not answer', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    h.d1Gate = new Promise(() => undefined);
    await h.wake();
    expect(await actor(a, b).act('call')).toMatchObject({ t: 'ack' });
    // Asked at every move, each would wait: D1 is asked again later.
    void actor(a, b).act('check');
    await flush();
    expect(a.state.hand!.stage).toBe('flop');
  });

  it('reads the table again as soon as D1 answers', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    down();
    await h.wake();
    expect(await actor(a, b).act('call')).toMatchObject({ t: 'ack' });
    h.db.exec(`UPDATE tables SET hands_paused = 1 WHERE id = 't-1'`);
    h.d1Gate = null;
    vi.setSystemTime(Date.now() + 15_000);
    expect(await actor(a, b).act('check')).toMatchObject({ t: 'ack' });
    expect(a.state.paused).toBe(true);
    expect(a.state.hand!.stage).toBe('flop');
  });
});

describe('a hand whose chips do not add up after a move', () => {
  const stored = () => (h.storage.map.get('hand') as { session: { events: unknown[] } }).session.events.length;
  const chips = () => (h.storage.map.get('room') as { seats: ({ stack: number } | null)[] }).seats.reduce((n, s) => n + (s?.stack ?? 0), 0);
  const issue = () => h.db.prepare('SELECT last_issue AS s FROM tables').all()[0]!.s;
  const wrong = () => vi.spyOn(HandEngine.prototype, 'totalChips').mockReturnValue(1_100);

  it('refuses the move and keeps the turn; the same move sent again counts, for everyone', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    const me = actor(a, b);
    const count = wrong();
    expect(await me.act('call')).toMatchObject({ t: 'error', code: 'internal' });
    expect(issue()).toContain('command failed: chip conservation violated');
    count.mockRestore();
    // Saved meanwhile by somebody else's command: without the move.
    const other = me === a ? b : a;
    await other.send({ t: 'sitOut', reqId: 'sit-out-other' });
    expect([stored(), actor(a, b)]).toEqual([0, me]);

    expect(await me.act('call')).toMatchObject({ t: 'ack' });
    expect([stored(), actor(a, b)]).toEqual([1, other]);
    expect(await other.act('check')).toMatchObject({ t: 'ack' });
    expect(other.state.hand!.stage).toBe('flop');
  });

  it('is tried again by the alarm until it adds up, and pays out what was bet', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    const me = actor(a, b);
    const count = wrong();
    for (let i = 0; i < 3; i++) {
      await h.alarm();
      expect([actor(a, b), stored(), h.storage.alarm! - Date.now()]).toEqual([me, 0, 15_000]);
    }
    expect(issue()).toContain('alarm failed; will retry: chip conservation violated');
    count.mockRestore();
    await h.alarm();
    expect(actor(a, b)).not.toBe(me);
    for (let i = 0; i < 20 && a.state.hand?.stage !== 'settled'; i++) await h.alarm();
    expect([a.state.hand!.stage, chips()]).toEqual(['settled', 1_000]);
  });

  it('a run-out that failed goes on by itself too, and folds nobody', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    // The big blind can post only 3: nobody has anything to decide.
    (h.room as unknown as { room: { seats: { stack: number }[] } }).room.seats[1]!.stack = 3;
    const count = wrong();
    await h.alarm();
    expect(issue()).toContain('chip conservation violated');
    count.mockRestore();
    for (let i = 0; i < 3 && a.state.hand?.stage !== 'settled'; i++) await h.alarm();
    expect(b.state.hand?.stage).toBe('settled');
    expect(b.state.seats.map((s) => s.state)).not.toContain('folded');
    expect(chips()).toBe(503);
  });
});

describe('a finished hand D1 does not take', () => {
  it('is reported by the room and in its table row after the players left and the table closed, until D1 has it', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    h.db.exec(`CREATE TRIGGER no_hands BEFORE INSERT ON hands BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    await actor(a, b).act('fold');
    for (const p of [a, b]) expect(await p.send({ t: 'leave', reqId: `leave-request-${p.userId}` })).toMatchObject({ t: 'ack' });
    h.db.exec(`UPDATE tables SET status = 'closing' WHERE id = 't-1'`);
    await h.internal('close');
    const monitor = async () => (await (await h.internal('monitor')).json()) as { status: string; issues: string[] };
    for (let i = 0; i < 5; i++) await h.alarm();
    expect(await monitor()).toMatchObject({ status: 'closed', issues: ['unrecorded_hands'] });

    // The minute check (apps/api ops-watch.ts) asks the rooms whose row names a recent failure, its time first.
    const [row] = h.db.prepare(`SELECT status, live_seated, last_issue FROM tables WHERE id = 't-1'`).all();
    expect(row).toMatchObject({ status: 'closed', live_seated: 0 });
    expect(String(row!.last_issue)).toMatch(/^2026-11-30T12:\d\d:\d\d\.\d{3}Z recordHand failed/);
    expect(Date.now() - Date.parse(String(row!.last_issue).slice(0, 24))).toBeLessThan(60_000);
    expect(h.db.prepare(`SELECT SUM(n) AS n FROM ops_metrics WHERE metric = 'room_error'`).all()[0]!.n).toBeGreaterThan(1);

    h.db.exec('DROP TRIGGER no_hands');
    await h.alarm();
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM hands').all()[0]!.n).toBe(1);
    expect(await monitor()).toMatchObject({ status: 'closed', issues: [] });
  });
});

describe('what a command costs the table', () => {
  it('one that changes nothing is answered, and neither stored nor sent to everybody', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    const w = h.member('w');
    let n = 0;
    const ask = async (p: Player, msg: object) => expect(await p.send({ ...msg, reqId: `request-${++n}` } as never)).toMatchObject({ t: 'ack' });
    const commands: [Player, object][] = [
      [a, { t: 'sitOut' }],
      [w, { t: 'waitlist', join: true }],
      [w, { t: 'waitlist', join: false }],
      [a, { t: 'sitIn' }],
    ];
    for (const [p, msg] of commands) {
      await ask(p, msg);
      const [puts, sent] = [h.storage.puts, b.ws.sent.length];
      await ask(p, msg);
      expect([h.storage.puts, b.ws.sent.length], JSON.stringify(msg)).toEqual([puts, sent]);
    }
  });

  it('sitting out again does not start the sit-out over', async () => {
    const [a] = [await h.seat('a', 0), await h.seat('b', 1)];
    await a.send({ t: 'sitOut', reqId: 'request-1' });
    const inside = h.room as unknown as { room: { seats: ({ sitOutSince: number | null } | null)[] } };
    const since = inside.room.seats[0]!.sitOutSince;
    vi.setSystemTime(Date.now() + 60_000);
    await a.send({ t: 'sitOut', reqId: 'request-2' });
    expect(inside.room.seats[0]!.sitOutSince).toBe(since);
  });

  it('joining the waitlist again keeps the place in it', async () => {
    const [w, x] = [h.member('w'), h.member('x')];
    await w.send({ t: 'waitlist', join: true, reqId: 'request-1' });
    await x.send({ t: 'waitlist', join: true, reqId: 'request-2' });
    await w.send({ t: 'waitlist', join: true, reqId: 'request-3' });
    expect(w.state.waitlist).toEqual(['w', 'x']);
  });

  it('a pre-action kept already is not stored again', async () => {
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    await h.alarm();
    const waiting = actor(a, b) === a ? b : a;
    const hand = waiting.state.hand!;
    const pre = (reqId: string) => waiting.send({ t: 'preAction', reqId, handId: hand.id, stage: 'preflop', kind: 'check', toCall: 0 });
    expect(await pre('request-1')).toMatchObject({ t: 'ack' });
    expect(waiting.state.you.preAction).toBe('check');
    const puts = h.storage.puts;
    expect(await pre('request-2')).toMatchObject({ t: 'ack' });
    expect(h.storage.puts).toBe(puts);
    expect(waiting.state.you.preAction).toBe('check');
  });

  it("a closed connection's allowance is not kept", async () => {
    const a = await h.seat('a', 0);
    const inside = h.room as unknown as { buckets: Map<string, unknown> };
    expect(inside.buckets.size).toBe(1);
    a.ws.readyState = 3;
    await h.room.webSocketClose(a.ws as unknown as WebSocket, 1000);
    expect(inside.buckets.size).toBe(0);
  });
});

describe('a pre-action while the big blind is posted all in for less', () => {
  it('is measured against the full big blind: the small blind can keep a fold, not a check', async () => {
    h.db.exec(`UPDATE tables SET min_buy_in = 3 WHERE id = 't-1'`);
    await h.wake();
    // Button 0, small blind 1 (5), big blind 2 with 3 of its 10 in all; 3 is first to act.
    const [a, sb, , utg] = [await h.seat('a', 0), await h.seat('b', 1), await h.seat('c', 2, 3), await h.seat('d', 3)];
    await h.alarm();
    const hand = sb.state.hand!;
    expect(hand).toMatchObject({ bbSeat: 2, actorSeat: 3, potTotal: 8, betToMatch: 10 });
    const pre = (kind: 'check' | 'checkFold' | 'fold', toCall: number, reqId: string) => sb.send({ t: 'preAction', reqId, handId: hand.id, stage: 'preflop', kind, toCall });
    await pre('checkFold', 0, 'request-1');
    expect(sb.state.you.preAction).toBeNull();
    await pre('fold', 5, 'request-2');
    expect(sb.state.you.preAction).toBe('fold');
    expect(await utg.act('call')).toMatchObject({ t: 'ack' });
    expect(a.state.hand).toMatchObject({ actorSeat: 0, potTotal: 18 });
    // The call made the full blind the highest bet: nothing to tell any more.
    expect(a.state.hand).not.toHaveProperty('betToMatch');
    expect(await a.act('call')).toMatchObject({ t: 'ack' });
    expect(a.state.seats[1]!.state).toBe('folded');
  });
});

describe('ids of commands', () => {
  it("an action's id is its player's own: it never counts as a move the room makes, or as another's", async () => {
    const [a, b, c] = [await h.seat('a', 0), await h.seat('b', 1), await h.seat('c', 2)];
    await h.alarm();
    const first = actor(a, b, c);
    const { id: handId, seq } = first.state.hand!;
    // The id the room would use for a fold of whoever acts next.
    const intentId = `leave-fold-${seq + 1}`;
    expect(await first.send({ t: 'action', intentId, handId, seq, type: 'call' })).toMatchObject({ t: 'ack' });
    const next = actor(a, b, c);
    const turn = next.state.hand!.seq;
    expect(turn).toBe(seq + 1);
    // Another's action under that id is an action of its own.
    expect(await next.send({ t: 'action', intentId, handId, seq: turn, type: 'call' })).toMatchObject({ t: 'ack' });
    expect(next.state.hand!.seq).toBe(turn + 1);
    // Sent again by its own player, it counts once.
    expect(await first.send({ t: 'action', intentId, handId, seq, type: 'call' })).toMatchObject({ t: 'ack' });
    expect(first.state.hand!.seq).toBe(turn + 1);
  });

  it('a player who left folds at once when their turn comes, whatever ids the others used', async () => {
    const ps = [await h.seat('a', 0), await h.seat('b', 1), await h.seat('c', 2)];
    await h.alarm();
    const first = actor(...ps);
    const { id: handId, seq } = first.state.hand!;
    const i = ps.indexOf(first);
    await ps[(i + 1) % 3]!.send({ t: 'leave', reqId: 'leave-request-1' });
    await first.send({ t: 'action', intentId: `leave-fold-${seq + 1}`, handId, seq, type: 'call' });
    expect(first.state.hand!.actorSeat).toBe((i + 2) % 3);
  });
});

describe('a table without spectators', () => {
  it('tells someone who is not seated nothing of the hand', async () => {
    h.db.exec(`UPDATE tables SET allow_spectators = 0 WHERE id = 't-1'`);
    await h.wake();
    const [a, b] = [await h.seat('a', 0), await h.seat('b', 1)];
    const out = h.member('out');
    await h.alarm();
    await actor(a, b).act('call');
    await actor(a, b).act('check');
    expect(a.ws.sent.some((m) => m.t === 'state' && m.cues.some((q) => q.kind === 'street'))).toBe(true);
    expect(out.state.hand).toBeNull();
    expect(out.ws.sent.flatMap((m) => (m.t === 'state' ? m.cues : [])).map((q) => q.kind)).toEqual([]);
    // Who sits down is on the seats they see.
    await h.seat('c', 2);
    expect(out.ws.sent.flatMap((m) => (m.t === 'state' ? m.cues : [])).map((q) => q.kind)).toEqual(['seat']);
  });
});

describe('a sign-in that ended without the room being told', () => {
  const end = (id: string) => h.db.exec(`DELETE FROM sessions WHERE id = '${id}'`);

  it('takes no seat: nothing leaves the wallet, and the connection ends', async () => {
    const a = h.member('a');
    end(a.session);
    const r = await a.send({ t: 'sit', seatIndex: 0, buyIn: 500, reqId: 'sit-request-1' });
    expect(r?.t).not.toBe('ack');
    expect(a.ws.closed?.code).toBe(4005);
    expect(h.balance('a')).toBe(10_000);
    expect(h.db.prepare('SELECT id FROM table_sessions').all()).toEqual([]);
  });

  it('adds no chips, and sets no automatic purchase; turning one off goes through', async () => {
    const [a, b, c, d] = [await h.seat('a', 0), await h.seat('b', 1), await h.seat('c', 2), await h.seat('d', 3)];
    for (const x of [a, b, c, d]) end(x.session);
    const room = () => h.storage.map.get('room') as { seats: ({ autoBuy?: unknown } | null)[] };
    await a.send({ t: 'topUp', amount: 200, reqId: 'top-up-request-1' });
    await b.send({ t: 'autoRebuy', on: true, amount: 500, cap: 1_000, consent: true, reqId: 'rebuy-request-1' });
    await c.send({ t: 'autoBuy', policy: { mode: 'topup', target: 1_000, cap: 2_000, consent: true }, reqId: 'auto-request-1' });
    expect([a, b, c].map((x) => x.ws.closed?.code)).toEqual([4005, 4005, 4005]);
    expect(['a', 'b', 'c'].map((u) => h.balance(u))).toEqual([9_500, 9_500, 9_500]);
    expect(room().seats.map((s) => s?.autoBuy ?? null)).toEqual([null, null, null, null, null, null]);
    expect(await d.send({ t: 'autoBuy', policy: { mode: 'off' }, reqId: 'auto-request-2' })).toMatchObject({ t: 'ack' });
    expect(d.ws.closed).toBeNull();
  });

  it('one that is still there buys in as before', async () => {
    const a = h.member('a');
    expect(await a.send({ t: 'sit', seatIndex: 0, buyIn: 500, reqId: 'sit-request-1' })).toMatchObject({ t: 'ack' });
    expect(await a.send({ t: 'topUp', amount: 200, reqId: 'top-up-request-1' })).toMatchObject({ t: 'ack' });
    expect(h.balance('a')).toBe(9_300);
    expect(a.ws.closed).toBeNull();
  });

  it('a suspended account whose sign-in is still there is refused by the wallet, as before', async () => {
    const a = h.member('a');
    h.db.exec("UPDATE users SET status = 'suspended' WHERE id = 'a'");
    expect(await a.send({ t: 'sit', seatIndex: 0, buyIn: 500, reqId: 'sit-request-1' })).toMatchObject({ t: 'error', code: 'suspended' });
    expect(a.ws.closed).toBeNull();
    expect(h.balance('a')).toBe(10_000);
  });

  it('no chips are added while D1 cannot tell, and the connection stays to ask again', async () => {
    const a = await h.seat('a', 0);
    h.d1Gate = Promise.reject(new Error('D1 down'));
    h.d1Gate.catch(() => undefined);
    expect(await a.send({ t: 'topUp', amount: 200, reqId: 'top-up-request-1' })).toMatchObject({ t: 'error', code: 'internal' });
    expect(await a.send({ t: 'autoBuy', policy: { mode: 'topup', target: 1_000, cap: 2_000, consent: true }, reqId: 'auto-request-1' })).toMatchObject({ t: 'error', code: 'internal' });
    h.d1Gate = null;
    expect(a.ws.closed).toBeNull();
    expect(h.balance('a')).toBe(9_500);
    expect(await a.send({ t: 'topUp', amount: 200, reqId: 'top-up-request-1' })).toMatchObject({ t: 'ack' });
    expect(h.balance('a')).toBe(9_300);
  });
});

describe('a connection let in by an api that does not name its sign-in (one a deploy has yet to replace)', () => {
  const cookie = async (userId: string, o: { kind?: string; expiresAt?: number } = {}) => {
    const token = randomToken();
    h.db.prepare('INSERT INTO sessions (id, user_id, token_hash, kind, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)').run(`d-${userId}`, userId, await sha256(token), o.kind ?? 'user', o.expiresAt ?? Date.now() + 86_400_000);
    return { cookie: `theme=dark; jc_sid=${token}; jc_asid=x`, token };
  };
  const session = (ws: { deserializeAttachment(): unknown }) => (ws.deserializeAttachment() as { sessionId?: string } | null)?.sessionId;

  it('belongs to the sign-in of the cookie it came with', async () => {
    h.member('a');
    const { status, ws } = await h.handshake({ userId: 'a' }, { cookie: (await cookie('a')).cookie });
    expect([status, ws.taken, ws.closed, session(ws)]).toEqual([200, true, null, 'd-a']);
    // It ends as any other does: told by the api, or found gone.
    expect(await (await h.internal('sign-out', '?user=a&session=d-a')).json()).toEqual({ ok: true, sockets: 1 });
    expect(ws.closed?.code).toBe(4005);
  });

  it('reads the cookie as the api does', async () => {
    h.member('a');
    const { token } = await cookie('a');
    const coded = `%${token.charCodeAt(0).toString(16)}${token.slice(1)}`;
    for (const sent of [`jc_sid="${token}"`, `x=1;jc_sid = ${token} ;y=2`, `jc_sid=${coded}`, `xjc_sid=no; jc_sid=${token}; jc_sid=other`]) {
      const { ws } = await h.handshake({ userId: 'a' }, { cookie: sent });
      expect([sent, ws.closed, session(ws)]).toEqual([sent, null, 'd-a']);
    }
    const { ws } = await h.handshake({ userId: 'a' }, { cookie: 'jc_sid=%E0%A4%A' });
    expect(ws.closed?.code).toBe(4005);
  });

  it('is not taken for a sign-in that is over, an administrator’s, another member’s or none at all', async () => {
    for (const u of ['a', 'b', 'c', 'd']) h.member(u);
    const over = await cookie('a', { expiresAt: Date.now() - 1 });
    const console_ = await cookie('b', { kind: 'admin' });
    const other = await cookie('c');
    for (const [userId, headers] of [['a', over], ['b', console_], ['d', other], ['a', {}], ['a', { cookie: 'jc_sid=' }], ['a', { cookie: `jc_sid=${'x'.repeat(101)}` }]] as const) {
      const { ws } = await h.handshake({ userId }, 'cookie' in headers ? { cookie: headers.cookie } : {});
      expect([ws.taken, ws.closed?.code, session(ws)]).toEqual([false, 4005, undefined]);
    }
  });

  it('is not taken while D1 cannot tell whose it is', async () => {
    h.member('a');
    const { cookie: sent } = await cookie('a');
    h.d1Gate = Promise.reject(new Error('D1 down'));
    h.d1Gate.catch(() => undefined);
    expect((await h.handshake({ userId: 'a' }, { cookie: sent })).status).toBe(503);
  });

  it('reads no cookie where the api names the sign-in', async () => {
    h.member('a');
    await h.handshake({ userId: 'a', sessionId: 's-a' });
    const before = h.d1Calls;
    const { ws } = await h.handshake({ userId: 'a', sessionId: 's-a' }, { cookie: (await cookie('a')).cookie });
    expect([ws.taken, session(ws), h.d1Calls - before]).toEqual([true, 's-a', 0]);
  });

  it('takes nothing from the wallet if it carries no sign-in at all, and opens again', async () => {
    const [a, b] = [h.member('a'), await h.seat('b', 1)];
    for (const p of [a, b]) {
      const { sessionId: _, ...rest } = p.ws.deserializeAttachment() as Record<string, unknown>;
      p.ws.serializeAttachment(rest);
    }
    await a.send({ t: 'sit', seatIndex: 0, buyIn: 500, reqId: 'sit-request-1' });
    await b.send({ t: 'topUp', amount: 200, reqId: 'top-up-request-1' });
    expect([a, b].map((p) => p.ws.closed?.code)).toEqual([4005, 4005]);
    expect([h.balance('a'), h.balance('b')]).toEqual([10_000, 9_500]);
    expect(h.db.prepare(`SELECT user_id AS u FROM table_sessions`).all().map((r) => r.u)).toEqual(['b']);
  });
});

describe("a private tournament's table", () => {
  // Its host withdrew: the api took their nickname out of the names in D1 (lib/withdrawal.ts there).
  it.each(['told to read D1 again', 'woken without having been told'])('shows what the tournament is called now, %s', async (how) => {
    const players = [h.member('a'), h.member('b')];
    const rules = 'capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start';
    h.db.exec(`UPDATE tables SET room_type = 'tournament', name = 'a''s cup' WHERE id = 't-1';
      INSERT INTO tournaments (id, name, host_id, table_id, template_id, is_private, status, ${rules})
        SELECT 'tn-1', 'a''s cup', 'a', 't-1', id, 1, 'running', ${rules} FROM tournament_templates WHERE id = 'sng-6-default';
      INSERT INTO tournament_entries (tournament_id, user_id, status, seat_index, stack, registered_at) VALUES ('tn-1', 'a', 'playing', 0, 1500, 1), ('tn-1', 'b', 'playing', 1, 1500, 1)`);
    const called = () => players.map((p) => [p.state.table.name, p.state.tournament?.name]);
    await h.internal('reload');
    expect(called()).toEqual([["a's cup", "a's cup"], ["a's cup", "a's cup"]]);

    h.db.exec(`UPDATE tables SET name = 'cup'; UPDATE tournaments SET name = 'cup'`);
    if (how.startsWith('told')) await h.internal('reload');
    else await h.wake().then(() => h.alarm());
    expect(called()).toEqual([['cup', 'cup'], ['cup', 'cup']]);
  });
});

describe('a Sit & Go played at its table', () => {
  const PUSH = /INTO notification_events/;
  const BADGE = /INTO user_badges[^;]*tournament_win/;
  const winner = () => h.db.prepare('SELECT status, winner_id AS w, finished_at AS at FROM tournaments').all()[0] as { status: string; w: string; at: number };
  const wins = () => h.db.prepare(`SELECT user_id AS u, awarded_at AS at FROM user_badges WHERE badge = 'play:tournament_win'`).all();
  const pushes = () => h.db.prepare(`SELECT user_id AS u FROM notification_events WHERE type = 'tournament_result' ORDER BY 1`).all().map((r) => r.u);
  const tableStatus = () => h.db.prepare('SELECT status AS s FROM tables').all()[0]!.s;
  const lastIssue = () => h.db.prepare('SELECT last_issue AS s FROM tables').all()[0]!.s;
  const issues = async () => ((await (await h.internal('monitor')).json()) as { issues: string[] }).issues;

  /** Members who want every push, 1,500 chips each, at the table of a tournament everybody may see. */
  async function begin(...ids: string[]): Promise<Player[]> {
    const players = ids.map((id) => h.member(id));
    h.db.exec(`UPDATE tables SET room_type = 'tournament' WHERE id = 't-1';
      INSERT INTO tournaments (id, name, table_id, template_id, status, ${RULES})
        SELECT 'tn-1', 'cup', 't-1', id, 'running', ${RULES} FROM tournament_templates WHERE id = 'sng-6-default';
      INSERT INTO tournament_entries (tournament_id, user_id, status, seat_index, stack, registered_at) VALUES ${ids.map((id, i) => `('tn-1', '${id}', 'playing', ${i}, 1500, 1)`).join(', ')};
      INSERT INTO notification_settings (user_id, service, night) VALUES ${ids.map((id) => `('${id}', 1, 1)`).join(', ')};
      INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, endpoint_hash, p256dh, auth)
        SELECT 'p-' || id, id, 's-' || id, 'https://push.test/' || id, id, 'k', 'k' FROM users WHERE id IN (${ids.map((id) => `'${id}'`).join(', ')})`);
    await h.internal('reload');
    return players;
  }
  /** All in, hand after hand, until one of them has every chip; with three in, the third folds. `each`: after every step. */
  async function playOut(players: Player[], each: () => Promise<void> = async () => undefined) {
    const next = () => players.find((p) => p.state.hand?.actorSeat != null && p.state.hand.actorSeat === p.state.you.seatIndex);
    for (let i = 0; i < 100 && winner().status === 'running'; i++) {
      await h.alarm();
      await each();
      for (let p = next(); p; p = next()) {
        const folds = p === players[2] && players.every((x) => x.state.you.seatIndex !== null);
        const r = await p.act(folds ? 'fold' : 'allin');
        if (r?.t === 'error') expect(await p.act('call')).toMatchObject({ t: 'ack' });
        await each();
      }
    }
    expect(winner().status).toBe('finished');
  }

  it('gives the achievement and queues the pushes at once when D1 takes them', async () => {
    await playOut(await begin('a', 'b'));
    expect([wins(), pushes()]).toEqual([[{ u: winner().w, at: winner().at }], ['a', 'b']]);
  });

  it.each([
    ['achievement', BADGE],
    ['push', PUSH],
  ])('writes the %s D1 refused with the next retry, once, and closes in time', async (_what, sql) => {
    const players = await begin('a', 'b');
    h.d1Refuses = (s) => sql.test(s);
    await playOut(players);
    expect(sql === BADGE ? wins() : pushes()).toEqual([]);

    h.d1Refuses = null;
    const { w, at } = winner();
    await h.alarm();
    expect([wins(), pushes()]).toEqual([[{ u: w, at }], ['a', 'b']]);
    for (let i = 0; i < 6 && tableStatus() !== 'closed'; i++) await h.alarm();
    expect([wins(), pushes(), tableStatus()]).toEqual([[{ u: w, at }], ['a', 'b'], 'closed']);
    expect(Date.now() - at).toBeLessThanOrEqual(61_000);
    expect(h.db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE kind = 'tournament_result'`).all()).toEqual([{ n: 2 }]);
  });

  it('gives nothing back to a winner who withdrew in between', async () => {
    const players = await begin('a', 'b');
    h.d1Refuses = (s) => BADGE.test(s);
    await playOut(players);
    h.db.prepare(`UPDATE users SET status = 'deleted' WHERE id = ?`).run(winner().w);
    h.d1Refuses = null;
    await h.alarm();
    expect(wins()).toEqual([]);
  });

  it('is given up on after a few tries, says so, and still closes in time', async () => {
    const players = await begin('a', 'b');
    let tries = 0;
    h.d1Refuses = (s) => BADGE.test(s) && ++tries > 0;
    await playOut(players);
    for (let i = 0; i < 10 && tableStatus() !== 'closed'; i++) await h.alarm();
    expect([tries, wins(), pushes(), tableStatus()]).toEqual([4, [], ['a', 'b'], 'closed']);
    expect(Date.now() - winner().at).toBeLessThanOrEqual(61_000);
    expect(lastIssue()).toContain('tournament result not fully written: achievement');
  });

  it('has nothing to say of its chips while they add up: in a hand, after one went out, and to the end', async () => {
    const seen = new Set<string>();
    await playOut(await begin('a', 'b', 'c'), async () => void (await issues()).forEach((x) => seen.add(x)));
    for (let i = 0; i < 6 && tableStatus() !== 'closed'; i++) {
      (await issues()).forEach((x) => seen.add(x));
      await h.alarm();
    }
    expect(h.db.prepare(`SELECT place FROM tournament_entries ORDER BY place`).all().map((x) => x.place)).toEqual([1, 2, 3]);
    expect([[...seen], lastIssue(), tableStatus()]).toEqual([[], null, 'closed']);
  });

  it('reports chips that do not add up, from the first moment until it closes', async () => {
    const players = await begin('a', 'b');
    // Ten chips each that nobody brought.
    const state = structuredClone(h.storage.map.get('room')) as { seats: ({ stack: number } | null)[] };
    for (const s of state.seats) if (s) s.stack += 10;
    h.storage.map.set('room', state);
    await h.wake();
    expect(await issues()).toEqual(['tournament_chips']);
    await playOut(players, async () => expect(await issues()).toEqual(['tournament_chips']));
    expect(lastIssue()).toContain('tournament chips do not add up: 3020 of 3000');
    // Once its table has closed there is nothing left to look at.
    for (let i = 0; i < 6 && tableStatus() !== 'closed'; i++) await h.alarm();
    expect([await issues(), tableStatus()]).toEqual([[], 'closed']);
  });

  it('does not ask it of a table of a multi-table tournament, whose chips are at other tables too', async () => {
    ['a', 'b', 'c'].forEach((id) => h.member(id));
    h.db.exec(`UPDATE tables SET room_type = 'tournament' WHERE id = 't-1';
      INSERT INTO tournaments (id, name, table_id, template_id, status, format, ${RULES})
        SELECT 'tn-1', 'cup', 't-1', id, 'running', 'mtt', ${RULES} FROM tournament_templates WHERE id = 'sng-6-default';
      INSERT INTO tournament_entries (tournament_id, user_id, status, table_id, seat_index, stack, registered_at)
        VALUES ('tn-1', 'a', 'playing', 't-1', 0, 1500, 1), ('tn-1', 'b', 'playing', 't-1', 1, 1500, 1), ('tn-1', 'c', 'playing', 't-2', 0, 1500, 1)`);
    await h.internal('reload');
    // Two of the three sit here. (There is no coordinator in this test, which is all it has to say.)
    expect(await issues()).toEqual(['tournament_unanswered']);
  });
});

describe('a friend who sits down', () => {
  it('is at the table as it is called now, whatever the room still calls it', async () => {
    const a = h.member('a');
    h.member('b');
    h.db.exec(`INSERT INTO friendships (user_a, user_b, requester_id, status) VALUES ('a', 'b', 'a', 'accepted'); UPDATE tables SET name = 'renamed'`);
    expect(await a.send({ t: 'sit', seatIndex: 0, buyIn: 500, reqId: 'sit-request-a' })).toMatchObject({ t: 'ack' });
    await flush();
    expect(h.db.prepare('SELECT user_id AS u, params FROM notifications').all()).toEqual([{ u: 'b', params: '{"name":"renamed"}' }]);
  });
});

describe("a multi-table tournament's table woken by its coordinator", () => {
  it('asks again by itself when the coordinator did not answer, also after the room was evicted', async () => {
    const state = h.storage.map.get('room') as Record<string, unknown>;
    h.storage.map.set('room', {
      ...state,
      mtt: { applied: 1, seq: 0, report: null, due: false, ready: true, hold: false, final: false, tables: 1, movedTo: {} },
      tourney: { id: 'tn-1', status: 'running', players: {}, places: [], confirmed: 0, dirty: false, level: 0, levels: [], levelEndsAt: null, hands: 0 },
    });
    h.storage.alarm = null;
    await h.wake();
    // (The harness has no coordinator: the call back fails.)
    expect((await h.internal('mtt-poke')).status).toBe(200);
    expect((h.storage.map.get('room') as { mtt: { due: boolean } }).mtt.due).toBe(true);
    expect(h.storage.alarm).not.toBeNull();
    expect(h.storage.alarm! - Date.now()).toBeGreaterThan(0);
    expect(h.storage.alarm! - Date.now()).toBeLessThanOrEqual(15_000);
  });
});

describe("a multi-table tournament's table that restarts while its coordinator answers", () => {
  /** The coordinator, by its own rules (mtt.ts): it has two tables, this one (t-1) and t-2. */
  let s: MttState;
  let asked: number[];
  let players: Map<string, Player>;
  const call = (c: MttCall) => mttCall(s, c, Date.now(), () => 0);
  const mtt = () => (h.storage.map.get('room') as { mtt: { due: boolean } }).mtt;
  const issues = async () => ((await (await h.internal('monitor')).json()) as { issues: string[] }).issues;
  const tableStatus = () => h.db.prepare(`SELECT status AS s FROM tables WHERE id = 't-1'`).all()[0]!.s;
  const seated = () => [...players].filter(([, p]) => p.state.you.seatIndex !== null).map(([id, p]) => [id, p.state.you.seatIndex]);
  const inCoordinator = () => Object.values(s.players).filter((p) => p.table === 't-1' && !p.moving).map((p) => [p.userId, p.seat]);

  async function begin(here: string[], there: string[]) {
    h = new RoomHarness({ turnSeconds: 20 });
    asked = [];
    players = new Map([...here, ...there].map((id) => [id, h.member(id)]));
    const entries = [...here.map((id, i) => [id, 't-1', i]), ...there.map((id, i) => [id, 't-2', i])];
    h.db.exec(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds) VALUES ('t-2', 't', 6, 5, 10, 100, 1000, 20);
      UPDATE tables SET room_type = 'tournament', tournament_id = 'tn-1';
      INSERT INTO tournaments (id, name, template_id, status, format, table_seats, ${RULES})
        SELECT 'tn-1', 'cup', id, 'running', 'mtt', 6, ${RULES} FROM tournament_templates WHERE id = 'sng-6-default';
      INSERT INTO tournament_entries (tournament_id, user_id, status, table_id, seat_index, stack, registered_at)
        VALUES ${entries.map(([id, table, seat]) => `('tn-1', '${id}', 'playing', '${table}', ${seat}, 1500, 1)`).join(', ')}`);
    const row = toTournamentRow(h.db.prepare(`SELECT (${tournamentJson(`tn.id = 'tn-1'`)}) AS t`).all()[0]!.t as string)!;
    s = mttSeed(row, [{ id: 't-1', open: true }, { id: 't-2', open: true }], 6, Date.now());
    mttClock(s, true, Date.now());
    h.coordinator = async (c) => {
      asked.push(c.applied);
      call(c);
      return { ...mttAnswer(s, 't-1'), seq: s.tables['t-1']!.seq };
    };
  }

  /** The room is gone at the `n`th write of `fn` (not kept), and one woken from what it had stored takes over. False: `fn` was done before. */
  async function crashAt(n: number, fn: () => Promise<unknown>): Promise<boolean> {
    let writes = 0;
    const put = h.storage.put.bind(h.storage);
    const gone = new Promise<boolean>((resolve) => {
      h.storage.put = (...a: Parameters<typeof put>) => (++writes < n ? put(...a) : (resolve(true), new Promise<never>(() => undefined)));
    });
    const crashed = await Promise.race([gone, fn().then(() => false)]);
    h.storage.put = put;
    if (crashed) await h.wake();
    return crashed;
  }

  /** What wakes a table by itself, until `done`: its alarm, and the coordinator's for tables it knows to be behind. */
  async function later(done: () => boolean) {
    for (let i = 0; i < 12 && !done(); i++) {
      if (h.storage.alarm !== null) await h.alarm();
      if (mttStale(s).includes('t-1')) await h.internal('mtt-poke');
    }
  }

  /** The final table (a, b) waits for c, who has now left t-2: seats are drawn, and the coordinator wakes it. */
  async function finalTableDrawn() {
    await begin(['a', 'b'], ['c']);
    call({ table: 't-2', applied: 0 });
    await h.wake();
    await h.internal('mtt-poke');
    expect([seated().length, s.final]).toEqual([2, { table: 't-1', drawn: false }]);
    expect(call({ table: 't-2', applied: s.tables['t-2']!.rev })).toEqual(['t-1']);
  }

  it('seats who was moved here, once, and deals: wherever the restart came', async () => {
    const stuck: number[] = [];
    let n = 1;
    for (; ; n++) {
      await finalTableDrawn();
      const crashed = await crashAt(n, () => h.internal('mtt-poke'));
      await later(() => !!players.get('c')!.ws.sent.length && !!players.get('c')!.state.hand);
      if (seated().length === 3) expect(seated()).toEqual(inCoordinator());
      else stuck.push(n);
      if (!crashed) break;
    }
    expect(n).toBeGreaterThan(2);
    expect(stuck).toEqual([]);
  });

  it('closes once it is broken up and empty: wherever the restart came', async () => {
    const stuck: number[] = [];
    let n = 1;
    for (; ; n++) {
      await begin(['a'], ['b', 'c']);
      const crashed = await crashAt(n, () => h.wake());
      await later(() => tableStatus() === 'closed');
      if (tableStatus() !== 'closed') stuck.push(n);
      expect(s.players.a).toMatchObject({ table: 't-2', moving: null });
      if (!crashed) break;
    }
    expect(n).toBeGreaterThan(2);
    expect(stuck).toEqual([]);
  });

  it('asks once for an answer that changes nothing, and not at all while a hand is played', async () => {
    await begin(['a', 'b'], ['c']);
    call({ table: 't-2', applied: 0 });
    await h.wake();
    await h.internal('mtt-poke');
    const n = asked.length;
    // The final table waits for c, whose own table has not let them go yet.
    await h.internal('mtt-poke');
    expect([asked.length, mtt().due, h.storage.alarm, await issues()]).toEqual([n + 1, false, null, []]);

    call({ table: 't-2', applied: s.tables['t-2']!.rev });
    await h.internal('mtt-poke');
    await later(() => !!players.get('c')!.state.hand);
    const dealt = asked.length;
    await h.internal('mtt-poke');
    expect([asked.length, mtt().due, await issues()]).toEqual([dealt, false, []]);
  });

  it('asks one question at a time: no answer is taken on after a newer one', async () => {
    await finalTableDrawn();
    const answer = h.coordinator!;
    const n = asked.length;
    let release = () => undefined as void;
    h.coordinator = async (c) => {
      const a = await answer(c);
      if (asked.length === n + 1) await new Promise<void>((r) => (release = r));
      return a;
    };
    const both = [h.internal('mtt-poke'), h.internal('mtt-poke')];
    await flush();
    expect(asked.length).toBe(n + 1);
    release();
    await Promise.all(both);
    expect([asked.length, seated()]).toEqual([n + 2, inCoordinator()]);
  });
});
