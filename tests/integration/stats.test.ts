import { dealOrder, HandEngine, stackedDeck, type HandRecord } from '@jc/poker-engine';
import { POSITIONS, type Card, type HandDetailDto, type HandReviewDto, type Position, type StatsDto, type StatsTrendDto, type TableView } from '@jc/types';
import { afterEach, describe, expect, it } from 'vitest';
import { HAND_STATS_SQL } from '../../packages/db/src/handStats';
import { Client, newUser } from '../support/client';
import { d1 } from '../support/d1';
import { isMyTurn, TableSocket } from '../support/ws';

const c = (s: string) => s.split(' ') as Card[];
type Step = [player: string, type: 'fold' | 'check' | 'call' | 'raise' | 'allin', amount?: number];
let seq = 0;

/**
 * Plays one hand in the real engine and returns its record. Seat i is player `p${i}`, the button is seat 0, `holes`
 * are listed by seat. After the scripted steps everyone left checks or calls to the end.
 */
async function play(stacks: number[], steps: Step[], cards?: { holes: string[]; board: string }) {
  const deck = cards && stackedDeck(dealOrder(stacks.length, 0).map((i) => c(cards.holes[i]!)), c(cards.board));
  const h = HandEngine.start({
    handId: `it-stats-${Date.now().toString(36)}-${++seq}`,
    rules: { maxSeats: 6, smallBlind: 5, bigBlind: 10, turnMs: 20_000 },
    seats: stacks.map((stack, i) => ({ playerId: `p${i}`, seatIndex: i, stack, displayName: `P${i}` })),
    buttonSeat: 0,
    now: 1_000,
    deck,
  });
  let now = 2_000;
  const act = async (who: string, type: Step[1], amount?: number) => {
    const r = await h.act(who, { type, amount }, `it-stats-intent-${++seq}`, ++now);
    if (!r.ok) throw new Error(`${who} ${type} ${amount ?? ''} rejected: ${r.reason}`);
    if (h.isStalled()) await h.resolveStall(++now);
  };
  for (const [who, type, amount] of steps) await act(who, type, amount);
  for (let guard = 0; guard < 50 && !h.isSettled; guard++) {
    const who = h.actorId()!;
    await act(who, h.legalOptions(who).some((o) => o.type === 'check') ? 'check' : 'call');
  }
  expect(h.isSettled).toBe(true);
  return h.record(Date.now());
}

const q = (s: string) => `'${s.replaceAll("'", "''")}'`;

/**
 * Stores a finished hand the way the game worker does (settlement.recordHand), with `p${i}` mapped to real users, up to
 * HAND_STATS_SQL: the later counting (detail-stats.ts) is checked in hand-stats.test.ts and by the real table below.
 * `log` replaces the stored event log (to store one that can't be read).
 */
async function store(rec: HandRecord, users: string[], opts: { log?: string } = {}) {
  const log = opts.log ?? JSON.stringify({ actions: rec.actions });
  await d1(
    [
      `INSERT INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log) VALUES (${q(rec.handId)}, 'it-stats-0', ${++seq}, ${rec.startedAt}, ${rec.endedAt}, ${q(JSON.stringify(rec.board))}, ${rec.potTotal}, ${q(rec.engineVersion)}, ${q(log)})`,
      ...rec.players.map(
        (p, i) =>
          `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, rank_class, rank_value, best_five, went_to_showdown, ended_at) VALUES (${q(rec.handId)}, ${q(users[i]!)}, ${p.seatIndex}, ${q(JSON.stringify(p.holeCards))}, ${p.stackStart}, ${p.stackEnd}, ${p.net}, ${p.won}, ${p.rankClass ? q(p.rankClass) : 'NULL'}, ${p.rankValue ?? 'NULL'}, ${p.bestFive ? q(JSON.stringify(p.bestFive)) : 'NULL'}, ${p.wentToShowdown ? 1 : 0}, ${rec.endedAt})`,
      ),
    ].join('; '),
  );
}

const results = (rec: HandRecord) => ({ won: rec.players.map((p) => p.won), net: rec.players.map((p) => p.net), potTotal: rec.potTotal });
const stats = async (u: { client: Client }) => (await u.client.get('/api/me/stats')).body as StatsDto;

/**
 * Every position in order, zeros except the ones given. `counted` is the hands with the big blind recorded (10 in every
 * hand here): BB/100 is over those, and none without them.
 */
const positions = (given: Partial<Record<Position, [hands: number, vpip: number, pfr: number, net: number, counted?: number]>>) =>
  POSITIONS.map((position) => {
    const [hands, vpip, pfr, net, counted = 0] = given[position] ?? [0, 0, 0, 0];
    return { position, hands, vpip, pfr, net, counted, bb100: counted > 0 ? (net / 10 / counted) * 100 : null };
  });

describe('play statistics', () => {
  it('count the contested pot (not uncalled chips handed back), wins, VPIP, PFR, showdowns and positions, for fold wins, split pots and side pots', async () => {
    const [u0, u1, u2, u3, u4] = await Promise.all([newUser(), newUser(), newUser(), newUser(), newUser()]);
    const ids = [u0, u1, u2, u3, u4].map((u) => u.me.id);

    // Fold win: p0 (button) raises to 40, both blinds fold. 30 of the 40 come back uncalled, so the pot was 25.
    const foldWin = await play([1000, 1000, 1000], [['p0', 'raise', 40], ['p1', 'fold'], ['p2', 'fold']]);
    expect(results(foldWin)).toEqual({ won: [55, 0, 0], net: [15, -5, -10], potTotal: 55 });

    // Split pot heads-up: the button (small blind) raises to 100, the big blind calls; the board is a royal flush and
    // both get their 100 back.
    const split = await play([1000, 1000], [['p0', 'raise', 100], ['p1', 'call']], { holes: ['2c 3d', '4c 5d'], board: 'As Ks Qs Js Ts' });
    expect(results(split)).toEqual({ won: [100, 100], net: [0, 0], potTotal: 200 });

    // Side pot: p0 all-in for 100 (a raise over the big blind), p1 for 500 (a raise), p2 for 300 (a call). Main pot
    // 300 (p0's aces), side pot 400 (p2's kings); p1's last 200 had no caller and come back to a player who lost 300.
    const side = await play([100, 500, 300], [['p0', 'allin'], ['p1', 'allin'], ['p2', 'allin']], { holes: ['Ac Ad', '2c 7d', 'Kc Kd'], board: '9h 8s 4d 3c Jh' });
    expect(results(side)).toEqual({ won: [300, 200, 400], net: [200, -300, 100], potTotal: 900 });

    // A pot of 1,800 that p0 folded out of before putting a chip in: not a pot p0 played.
    const sitOut = await play([1000, 1000, 1000], [['p0', 'fold'], ['p1', 'raise', 900], ['p2', 'call']], { holes: ['2c 7d', 'Ah Ad', 'Kh Kd'], board: '9h 8s 4d 3c Jc' });
    expect(results(sitOut)).toEqual({ won: [0, 1800, 0], net: [0, 900, -900], potTotal: 1800 });

    // A hand whose action log can't be read: what needs the actions isn't counted for it (nor guessed).
    const unreadable = await play([1000, 1000], [['p0', 'raise', 40], ['p1', 'fold']]);
    expect(results(unreadable)).toEqual({ won: [50, 0], net: [10, -10], potTotal: 50 });

    // The query reads each player's chips put in as won - net: check that against the actions the engine logged.
    for (const rec of [foldWin, split, side, sitOut, unreadable]) {
      for (const p of rec.players) {
        const put = rec.actions.filter((a) => a.playerId === p.playerId).reduce((sum, a) => sum + a.amount, 0);
        expect(p.won - p.net, `${rec.handId} ${p.playerId}`).toBe(put);
      }
    }

    await store(foldWin, [ids[0]!, ids[1]!, ids[2]!]);
    await store(split, [ids[0]!, ids[1]!]);
    await store(side, [ids[0]!, ids[1]!, ids[2]!]);
    await store(sitOut, [ids[0]!, ids[2]!, ids[3]!]);
    await store(unreadable, [ids[4]!, ids[3]!], { log: 'not json' });
    // What the game worker runs after recording a hand.
    await d1(HAND_STATS_SQL);

    // Before: "biggest pot" was MAX(won), 300 for u0 (the main pot only) and 200 for u1 (its own chips back); a hand
    // counted as won when chips came back, so u1 had 2 wins (the side pot hand was a loss of 300).
    expect(await stats(u0)).toEqual({
      days: null, // every hand: no period asked for
      handsPlayed: 4,
      handsWon: 3,
      winRate: 75,
      totalWon: 425,
      netChips: 215,
      largestPot: 700,
      avgPot: 308, // (25 + 200 + 700) / 3; the 1,800 pot p0 folded out of doesn't count
      biggestWin: 200,
      bestHand: expect.objectContaining({ rankClass: 'straight-flush' }), // the royal flush on the board
      vpip: { n: 3, of: 4 },
      pfr: { n: 3, of: 4 },
      raiseShare: { n: 3, of: 3 },
      wtsd: { n: 2, of: 2 },
      wsd: { n: 2, of: 2 },
      // Stored without the later counting (detail-stats.ts), like hands recorded before migration 0040: no sample, so
      // 0 of 0 and no BB/100 rather than a made-up 0%.
      counted: 0,
      threeBet: { n: 0, of: 0 },
      foldTo3Bet: { n: 0, of: 0 },
      cbet: { n: 0, of: 0 },
      foldToCbet: { n: 0, of: 0 },
      aggression: { bets: 0, calls: 0 },
      bb100: null,
      positions: positions({ BTN: [4, 3, 3, 215] }),
      blinds: [{ bigBlind: null, hands: 4 }], // stored without their blind, too
      scopes: ['cash'],
    });
    expect(await stats(u1)).toMatchObject({
      handsPlayed: 3,
      handsWon: 1,
      winRate: 33.3,
      totalWon: 100,
      netChips: -305,
      largestPot: 700,
      avgPot: 308,
      biggestWin: 0,
      vpip: { n: 2, of: 3 },
      pfr: { n: 1, of: 3 },
      raiseShare: { n: 1, of: 2 },
      wtsd: { n: 2, of: 2 },
      wsd: { n: 1, of: 2 },
      positions: positions({ SB: [2, 1, 1, -305], BB: [1, 1, 0, 0] }),
    });
    expect(await stats(u2)).toMatchObject({
      handsPlayed: 3,
      handsWon: 2,
      winRate: 66.7,
      totalWon: 2200,
      netChips: 990,
      largestPot: 1800,
      avgPot: 842,
      biggestWin: 900,
      vpip: { n: 2, of: 3 },
      pfr: { n: 1, of: 3 },
      raiseShare: { n: 1, of: 2 },
      wtsd: { n: 2, of: 2 },
      wsd: { n: 2, of: 2 },
      positions: positions({ SB: [1, 1, 1, 900], BB: [2, 1, 0, 90] }),
    });
    // u3 played the unreadable hand too: it counts for hands, chips and pots, not for VPIP, showdowns or positions.
    expect(await stats(u3)).toMatchObject({
      handsPlayed: 2,
      handsWon: 0,
      winRate: 0,
      totalWon: 0,
      netChips: -910,
      largestPot: 1800,
      avgPot: 910,
      biggestWin: 0,
      vpip: { n: 1, of: 1 },
      pfr: { n: 0, of: 1 },
      raiseShare: { n: 0, of: 1 },
      wtsd: { n: 1, of: 1 },
      wsd: { n: 0, of: 1 },
      positions: positions({ BB: [1, 1, 0, -900] }),
    });
    expect(await stats(u4)).toMatchObject({
      handsPlayed: 1,
      handsWon: 1,
      winRate: 100,
      totalWon: 20,
      netChips: 10,
      vpip: { n: 0, of: 0 },
      pfr: { n: 0, of: 0 },
      wtsd: { n: 0, of: 0 },
      wsd: { n: 0, of: 0 },
      positions: positions({}),
    });
  });

  it('count the pots from the chips put in: the same for hands whose later figures are not filled yet, and over a period only its hands', async () => {
    const [u0, u1, u2] = await Promise.all([newUser(), newUser(), newUser()]);
    const ids = [u0.me.id, u1.me.id, u2.me.id];
    const at = (rec: HandRecord, days: number): HandRecord => ({ ...rec, endedAt: Date.now() - days * 86_400_000 });
    // Contested pots of 25 (30 of p0's 40 uncalled), 700 (300 + 400, p1's last 200 uncalled) and 200 (split).
    const recs = [
      at(await play([1000, 1000, 1000], [['p0', 'raise', 40], ['p1', 'fold'], ['p2', 'fold']]), 0),
      at(await play([100, 500, 300], [['p0', 'allin'], ['p1', 'allin'], ['p2', 'allin']]), 20),
      at(await play([1000, 1000], [['p0', 'raise', 100], ['p1', 'call']], { holes: ['2c 3d', '4c 5d'], board: 'As Ks Qs Js Ts' }), 60),
    ];
    for (const rec of recs) await store(rec, ids);

    const pots = async (u: { client: Client }, qs: string) => {
      const { largestPot, avgPot } = (await u.client.get(`/api/me/stats${qs}`)).body as StatsDto;
      return { largestPot, avgPot };
    };
    const check = async (when: string) => {
      for (const u of [u0, u1]) {
        expect(await pots(u, ''), when).toEqual({ largestPot: 700, avgPot: 308 }); // (25 + 700 + 200) / 3
        expect(await pots(u, '?days=30&tz=0'), when).toEqual({ largestPot: 700, avgPot: 363 }); // (25 + 700) / 2
        expect(await pots(u, '?days=7&tz=0'), when).toEqual({ largestPot: 25, avgPot: 25 });
      }
      expect(await pots(u2, ''), when).toEqual({ largestPot: 700, avgPot: 363 });
    };
    // Whenever any table records a hand, the game worker fills these figures for every hand still without them, and
    // tables left by earlier test files keep playing. They are filled once and never emptied, so rows empty after the
    // reads were empty during them; rows filled meanwhile are emptied for another try.
    const mine = `hand_id IN (${recs.map((r) => q(r.handId)).join(', ')})`;
    for (let attempt = 1; ; attempt++) {
      const before = await stats(u0);
      await check('not filled');
      const [left] = await d1<{ n: number }>(`SELECT COUNT(*) AS n FROM hand_players WHERE ${mine} AND pot_won IS NULL`);
      if (left!.n === recs.reduce((n, r) => n + r.players.length, 0)) {
        expect(before).toMatchObject({ handsPlayed: 3, winRate: null });
        break;
      }
      expect(attempt, 'another table filled the figures during every try').toBeLessThan(10);
      await d1(`UPDATE hand_players SET position = NULL, vpip = NULL, pfr = NULL, saw_flop = NULL, pot_won = NULL WHERE ${mine}`);
    }
    await d1(HAND_STATS_SQL);
    expect((await stats(u0)).winRate).not.toBeNull();
    await check('filled');
  });

  it('net chips and the counts behind the ratios by day, and every statistic, for the last 7, 30 or 90 days, cut at the caller’s time zone', async () => {
    const [u, other, none] = await Promise.all([newUser(), newUser(), newUser()]);
    const DAY = 86_400_000;
    const HOUR = 3_600_000;
    const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
    const now = Date.now();
    const midnight3 = Date.parse(iso(now - 3 * DAY)); // a UTC midnight three days ago
    const start7 = Date.parse(iso(now - 6 * DAY)); // where the 7-day window starts in UTC
    const times = [now - 1_000, midnight3 - HOUR / 2, midnight3 + HOUR / 2, start7 - 1, start7, now - 20 * DAY, now - 60 * DAY, now - 120 * DAY];
    // Heads-up, u raises and the big blind folds: +10 for u every hand.
    const base = await play([1000, 1000], [['p0', 'raise', 40], ['p1', 'fold']]);
    for (const [k, t] of times.entries()) await store({ ...base, handId: `${base.handId}-t${k}`, startedAt: t - 1_000, endedAt: t }, [u.me.id, other.me.id]);
    await d1(HAND_STATS_SQL);

    const trend = async (qs: string) => (await u.client.get(`/api/me/stats/trend${qs}`)).body as StatsTrendDto;
    /**
     * A day of these hands: u raised every one (VPIP and PFR in each), none saw a flop (nothing to measure for the
     * showdown figures, so 0 of 0), and none has the big blind recorded (no BB/100 sample).
     */
    const point = (day: string, hands: number) => ({ day, hands, net: 10 * hands, vpip: { n: hands, of: hands }, pfr: { n: hands, of: hands }, wtsd: { n: 0, of: 0 }, wsd: { n: 0, of: 0 }, counted: 0, bbWon: 0 });
    /** The same days worked out from the local dates as text. */
    const expected = (days: number, tz: number) => {
      const local = (t: number) => iso(t + tz * 60_000);
      const from = local(now - (days - 1) * DAY);
      const by = new Map<string, number>();
      for (const t of times) if (local(t) >= from) by.set(local(t), (by.get(local(t)) ?? 0) + 1);
      return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([day, hands]) => point(day, hands));
    };

    for (const [days, tz] of [[7, 0], [30, 0], [90, 0], [7, 60], [7, -60], [90, 540]] as const) {
      expect(await trend(`?days=${days}&tz=${tz}`), `${days} days at ${tz}`).toEqual({ days, tz, points: expected(days, tz) });
    }
    const days7 = (await trend('?days=7&tz=0')).points;
    expect(days7.find((p) => p.day === iso(start7))).toMatchObject({ hands: 1 }); // the first moment of the window counts
    expect(days7.find((p) => p.day === iso(start7 - 1))).toBeUndefined(); // the moment before doesn't
    expect(days7.filter((p) => p.day === iso(midnight3) || p.day === iso(midnight3 - DAY))).toHaveLength(2); // either side of midnight
    expect((await trend('?days=7&tz=60')).points).toContainEqual(point(iso(midnight3), 2)); // 00:30 and 01:30
    expect((await trend('?days=7&tz=-60')).points).toContainEqual(point(iso(midnight3 - DAY), 2)); // 22:30 and 23:30
    expect((await trend('?days=30&tz=0')).points.map((p) => p.day)).toContain(iso(now - 20 * DAY));
    expect((await trend('?days=30&tz=0')).points.map((p) => p.day)).not.toContain(iso(now - 60 * DAY));
    expect((await trend('?days=90&tz=0')).points.map((p) => p.day)).toContain(iso(now - 60 * DAY));
    expect((await trend('?days=90&tz=0')).points.map((p) => p.day)).not.toContain(iso(now - 120 * DAY));
    // Defaults: 30 days, UTC.
    expect(await trend('')).toEqual({ days: 30, tz: 0, points: expected(30, 0) });
    // The other player's days are their own: the big blind folded every hand (dealt in, not in the pot).
    const theirs = (await other.client.get('/api/me/stats/trend?days=7&tz=0')).body as StatsTrendDto;
    expect(theirs.points.length).toBeGreaterThan(0);
    for (const p of theirs.points) expect(p).toMatchObject({ net: -10 * p.hands, vpip: { n: 0, of: p.hands }, pfr: { n: 0, of: p.hands } });

    // Every statistic over a period counts the hands of the trend's days: from the first moment of the first day in the
    // caller's time zone. Without `days`, every hand.
    const period = async (qs: string) => (await u.client.get(`/api/me/stats${qs}`)).body as StatsDto;
    for (const [days, tz] of [[7, 0], [30, 0], [90, 0], [7, 60], [7, -60], [90, 540]] as const) {
      const n = expected(days, tz).reduce((a, p) => a + p.hands, 0);
      expect(await period(`?days=${days}&tz=${tz}`), `${days} days at ${tz}`).toMatchObject({
        days,
        handsPlayed: n,
        handsWon: n,
        winRate: 100,
        netChips: 10 * n,
        vpip: { n, of: n },
        pfr: { n, of: n },
        wtsd: { n: 0, of: 0 },
        counted: 0,
        bb100: null,
        positions: positions({ BTN: [n, n, n, 10 * n] }),
      });
    }
    expect((await period('?days=7&tz=0')).handsPlayed).toBe(4); // now, either side of midnight, the window's first moment
    expect(await period('')).toMatchObject({ days: null, handsPlayed: times.length, netChips: 10 * times.length });
    // A period without hands: nothing measured is a dash, not 0%.
    expect((await none.client.get('/api/me/stats?days=7&tz=0')).body).toMatchObject({ days: 7, handsPlayed: 0, winRate: null, avgPot: null, vpip: { n: 0, of: 0 }, bb100: null, positions: positions({}) });

    for (const qs of ['?days=14', '?days=x', '?days=7&tz=900', '?days=7&tz=-721', '?days=7&tz=1.5', '?days=7&tz=abc']) {
      for (const path of ['/api/me/stats/trend', '/api/me/stats']) {
        const r = await u.client.get(`${path}${qs}`);
        expect(r.status, `${path}${qs}`).toBe(400);
        expect(r.body.error.code, `${path}${qs}`).toBe('bad_request');
      }
    }
    // A time zone that can't be read is refused even for every hand.
    expect((await u.client.get('/api/me/stats?tz=abc')).status).toBe(400);
    // Only for the signed-in user themself.
    for (const p of ['/api/me/stats', '/api/me/stats/trend']) expect((await new Client().get(p)).status, p).toBe(401);
  });

  it('cash hands, sit & gos and multi-table tournaments each on their own, and one blind of the cash hands', async () => {
    const [u, other] = await Promise.all([newUser(), newUser()]);
    // Heads-up. The blind given up: +10, a pot of 20. A raise given up to a bigger one: the raise is lost, the pot twice that.
    const given = await play([1000, 1000], [['p0', 'raise', 40], ['p1', 'fold']]);
    const lost = (raise: number, to: number) => play([1000, 1000], [['p0', 'raise', raise], ['p1', 'raise', to], ['p0', 'fold']]);
    const id = `it-scope-${Date.now().toString(36)}`;
    const hands = [
      { rec: given, bb: 10 },
      { rec: await lost(40, 100), bb: 100 },
      { rec: await lost(200, 500), bb: 40, tournament: `${id}-sng` },
      { rec: await lost(300, 700), bb: 50, tournament: `${id}-mtt` },
    ];
    for (const format of ['sng', 'mtt']) {
      await d1(
        [
          `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start, format, record_hands, started_at) VALUES ('${id}-${format}', 'it scope', 'finished', 6, 2, 1500, '[]', 60000, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, '${format}', 1, 1)`,
          ...[u, other].map((m) => `INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at) VALUES ('${id}-${format}', '${m.me.id}', 'eliminated', 1)`),
        ].join('; '),
      );
    }
    for (const h of hands) {
      await store(h.rec, [u.me.id, other.me.id]);
      await d1(`UPDATE hand_players SET big_blind = ${h.bb}, tournament_id = ${h.tournament ? q(h.tournament) : 'NULL'} WHERE hand_id = ${q(h.rec.handId)}`);
    }
    await d1(HAND_STATS_SQL);

    const at = async (qs: string) => (await u.client.get(`/api/me/stats${qs}`)).body as StatsDto;
    const cash = await at('');
    expect(cash).toMatchObject({ handsPlayed: 2, handsWon: 1, netChips: -30, largestPot: 80, avgPot: 50, biggestWin: 10, bb100: 30, scopes: ['cash', 'sng', 'mtt'] });
    expect(cash.blinds).toEqual([{ bigBlind: 10, hands: 1 }, { bigBlind: 100, hands: 1 }]);
    expect(await at('?bb=100')).toMatchObject({ handsPlayed: 1, handsWon: 0, netChips: -40, largestPot: 80, avgPot: 80, biggestWin: 0, bb100: -40, blinds: cash.blinds });
    expect(await at('?scope=sng')).toMatchObject({ handsPlayed: 1, netChips: -200, largestPot: 400, avgPot: 400, bb100: -500, blinds: [] });
    expect(await at('?days=7&tz=0&scope=mtt')).toMatchObject({ days: 7, handsPlayed: 1, netChips: -300, largestPot: 600, avgPot: 600, bb100: -600 });
    const net = async (qs: string) => ((await u.client.get(`/api/me/stats/trend?days=7&tz=0${qs}`)).body as StatsTrendDto).points.reduce((sum, p) => sum + p.net, 0);
    expect(await Promise.all(['', '&bb=10', '&scope=sng', '&scope=mtt'].map(net))).toEqual([-30, 10, -200, -300]);
    for (const qs of ['?days=7&scope=all', '?days=7&bb=0', '?days=7&scope=mtt&bb=50']) {
      for (const path of ['/api/me/stats/trend', '/api/me/stats']) expect((await u.client.get(`${path}${qs}`)).status, `${path}${qs}`).toBe(400);
    }
  });
});

/** The public log the game worker stores with a hand (settlement.ts): actions, button and pots. */
const publicLog = (rec: HandRecord) => JSON.stringify({ actions: rec.actions, button: rec.buttonSeat, pots: rec.pots });

describe('replay settlement', () => {
  it('shows a bet nobody called as handed back by what the hand’s statistics stored, on the hand page and in a board post', async () => {
    const [u0, u1, u2] = await Promise.all([newUser(), newUser(), newUser()]);
    const ids = [u0, u1, u2].map((u) => u.me.id);
    // p0 (button) raises to 40, both blinds fold. Nobody was all in, so the engine pays one pot of 55; 30 of it is p0's
    // raise nobody called.
    const foldWin = await play([1000, 1000, 1000], [['p0', 'raise', 40], ['p1', 'fold'], ['p2', 'fold']]);
    expect(foldWin.pots).toEqual([{ amount: 55, eligibleSeats: [0], winners: [{ seatIndex: 0, amount: 55 }], uncalled: false }]);
    // All in: the engine pays p1's last 200, which nobody called, as a pot of its own.
    const side = await play([100, 500, 300], [['p0', 'allin'], ['p1', 'allin'], ['p2', 'allin']], { holes: ['Ac Ad', '2c 7d', 'Kc Kd'], board: '9h 8s 4d 3c Jh' });
    expect(side.pots!.filter((p) => p.uncalled)).toEqual([{ amount: 200, eligibleSeats: [1], winners: [{ seatIndex: 1, amount: 200 }], uncalled: true }]);
    await store(foldWin, ids, { log: publicLog(foldWin) });
    await store(side, ids, { log: publicLog(side) });
    const detail = async (rec: HandRecord) => (await u0.client.get(`/api/me/hands/${rec.handId}`)).body as HandDetailDto;

    // Until the statistics are filled: the pots as stored, and nothing said to have come back. Tables left by earlier
    // files keep playing on this worker, and every hand they record fills the statistics of all hands, these two
    // included; once filled they stay filled, so rows still empty after both reads were empty during them.
    const before = [await detail(foldWin), await detail(side)];
    const empty = (await d1<{ n: number }>(`SELECT COUNT(*) AS n FROM hand_players WHERE hand_id IN (${q(foldWin.handId)}, ${q(side.handId)}) AND pot_won IS NULL`))[0]!.n;
    if (empty === 6) {
      expect(before[0]).toMatchObject({ pots: foldWin.pots, returned: null });
      expect(before[1]).toMatchObject({ pots: side.pots, returned: null });
    }

    // What the game worker runs after recording a hand.
    await d1(HAND_STATS_SQL);
    const split = [
      { amount: 25, eligibleSeats: [0], winners: [{ seatIndex: 0, amount: 25 }], uncalled: false },
      { amount: 30, eligibleSeats: [0], winners: [{ seatIndex: 0, amount: 30 }], uncalled: true },
    ];
    expect(await detail(foldWin)).toMatchObject({ potTotal: 55, pots: split, returned: { seatIndex: 0, amount: 30 } });
    // The engine's own pot and the statistics agree on it: the pots stay as stored.
    expect(await detail(side)).toMatchObject({ potTotal: 900, pots: side.pots, returned: { seatIndex: 1, amount: 200 } });
    // The record itself is as the engine settled it.
    expect((await detail(foldWin)).players.map((p) => [p.won, p.net])).toEqual([[55, 15], [0, -5], [0, -10]]);

    // A board post's hand review reads the same, for a reader who played neither hand.
    const post = await u0.client.post('/api/board/posts', { title: '레이즈 폴드', body: 'x', handIds: [foldWin.handId, side.handId] });
    expect(post.status).toBe(201);
    const reader = await newUser();
    const view = (await reader.client.get(`/api/board/posts/${post.body.id}`)).body as { hands: HandReviewDto[] };
    expect(view.hands.map((h) => [h.id, h.pots, h.returned])).toEqual([
      [foldWin.handId, split, { seatIndex: 0, amount: 30 }],
      [side.handId, side.pots, { seatIndex: 1, amount: 200 }],
    ]);
  });
});

describe('play statistics from a real table', () => {
  const open: TableSocket[] = [];
  afterEach(() => {
    for (const s of open.splice(0)) s.close();
  });
  const join = async () => {
    const u = await newUser();
    const ws = await TableSocket.open(u.client, 'it-stats-0');
    open.push(ws);
    return { ...u, ws };
  };

  it('are filled when the game worker records the hand, for the players dealt in and not for a spectator', async () => {
    const [a, b, watcher] = [await join(), await join(), await join()];
    for (const [p, seatIndex] of [[a, 0], [b, 1]] as const) {
      expect(await p.ws.request({ t: 'sit', seatIndex, buyIn: 500 })).toMatchObject({ t: 'ack' });
    }
    const live = (s: TableView) => !!s.hand && s.status === 'playing';
    const hand = (await a.ws.waitState(live, 20_000, 'hand')).hand!;
    await b.ws.waitState(live);
    // Check or call to the end: the small blind (the button heads-up) calls, the big blind checks.
    for (let guard = 0; guard < 100; guard++) {
      const s = a.ws.state!;
      if (s.hand?.id !== hand.id || s.hand.stage === 'settled') break;
      const actor = [a, b].find((p) => p.ws.state && isMyTurn(p.ws.state) && p.ws.state.hand?.id === hand.id);
      if (!actor) {
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const type = actor.ws.state!.you.legal.some((o) => o.type === 'check') ? 'check' : 'call';
      expect((await actor.ws.act(type)).result.t).toBe('state');
    }
    // Stand up before the next hand starts.
    for (const p of [a, b]) expect(await p.ws.request({ t: 'leave' })).toMatchObject({ t: 'ack' });

    const [btn, bb] = hand.sbSeat === 0 ? [a, b] : [b, a];
    let sb: StatsDto | undefined;
    for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
      sb = await stats(btn);
      // The later figures are written right after, in one batch for every player of the hand.
      if (sb.vpip.of > 0 && sb.counted > 0) break;
    }
    expect(sb).toMatchObject({ handsPlayed: 1, vpip: { n: 1, of: 1 }, pfr: { n: 0, of: 1 }, wtsd: { n: 1, of: 1 }, wsd: { of: 1 }, positions: positions({ BTN: [1, 1, 0, sb!.netChips, 1] }) });
    const sbb = await stats(bb);
    expect(sbb).toMatchObject({ handsPlayed: 1, vpip: { n: 0, of: 1 }, pfr: { n: 0, of: 1 }, wtsd: { n: 1, of: 1 }, wsd: { of: 1 }, positions: positions({ BB: [1, 0, 0, sbb.netChips, 1] }) });
    // A pot of 20 went to one of them or was split; nothing came back uncalled.
    expect(sb!.totalWon + sbb.totalWon).toBe(20);
    expect(sb!.handsWon + sbb.handsWon).toBeGreaterThanOrEqual(1);
    expect(sb!.netChips + sbb.netChips).toBe(0);
    // The later figures counted it too: a limped pot has no 3-bet or c-bet chance (no chance is 0 of 0, never 0%), and
    // checking it down makes no bet or call after the flop. BB/100 is the net over a big blind of 10, per 100 hands.
    for (const st of [sb!, sbb]) {
      expect(st).toMatchObject({ counted: 1, threeBet: { n: 0, of: 0 }, foldTo3Bet: { n: 0, of: 0 }, cbet: { n: 0, of: 0 }, foldToCbet: { n: 0, of: 0 }, aggression: { bets: 0, calls: 0 } });
      expect(st.bb100).toBe((st.netChips / 10) * 100);
    }
    // Watching the whole hand counts for nothing.
    expect(await stats(watcher)).toMatchObject({ handsPlayed: 0, handsWon: 0, totalWon: 0, avgPot: null, vpip: { n: 0, of: 0 }, counted: 0, threeBet: { n: 0, of: 0 }, bb100: null, positions: positions({}) });
  });
});
