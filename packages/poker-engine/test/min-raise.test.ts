/**
 * The minimum raise is the standard no-limit one: the highest bet of the street plus the last full raise (one big blind
 * when there has been none), and a short all-in reopens the betting only for a player facing a full raise over what they
 * last acted on, the short all-ins since then counted together (`minRaisePolicy: 'double-last-bet'`).
 *
 * Hands dealt from 2026-11-23 until this rule came back were played to double the highest bet
 * (`minRaisePolicy: 'double-highest-bet'`, patches/poker-engine-ts@0.1.3.patch): those still in progress finish under it,
 * and their records say so (`minRaise: 'double'`).
 */
import type { Card } from '@jc/types';
import { describe, expect, it } from 'vitest';
import { BOT_LEVELS, HandEngine, botView, buildSessionConfig, decideBot, handCounters, handFactsOf } from '../src';
import { checkDown, must, nextIntent, stackedDeck, start } from './helpers';

const c = (s: string) => s.split(' ') as Card[];
const BB100 = { smallBlind: 50, bigBlind: 100 };
const raiseOf = (h: HandEngine, id: string) => h.legalOptions(id).find((o) => o.type === 'raise');
const betOf = (h: HandEngine, id: string) => h.legalOptions(id).find((o) => o.type === 'bet');
const types = (h: HandEngine, id: string) => h.legalOptions(id).map((o) => o.type).sort();
const refused = async (h: HandEngine, id: string, type: 'bet' | 'raise' | 'allin', amount?: number) => {
  const before = h.version;
  const r = await h.act(id, { type, amount }, nextIntent(), 2_000);
  expect(r).toMatchObject({ ok: false, code: 'illegal_action' });
  expect(h.version).toBe(before);
  expect(h.actorId()).toBe(id);
};
/** Call or fold only: raising is closed to them, whatever way it is asked for. */
const closed = async (h: HandEngine, id: string, amount: number) => {
  expect(types(h, id)).toEqual(['call', 'fold']);
  await refused(h, id, 'raise', amount);
  await refused(h, id, 'allin');
};
/** 6 seats, button 0: p1 small blind, p2 big blind, p3 first to act. */
const six = (over: Record<number, number> = {}) => start(Array.from({ length: 6 }, (_, i) => over[i] ?? 10_000), { button: 0, rules: BB100 });
/** The same hand, as a build that dealt to double the highest bet kept it. */
const underDouble = (h: HandEngine) => {
  const kept = JSON.parse(JSON.stringify(h.persist()));
  kept.session.config.ruleSet.minRaisePolicy = 'double-highest-bet';
  return HandEngine.restore(kept, 5_000);
};

describe('minimum raise: the last full raise on top of the highest bet', () => {
  it('the session stays no-limit, with the standard policy', () => {
    const cfg = buildSessionConfig({ maxSeats: 6, ...BB100, turnMs: 20_000 });
    expect(cfg.bettingStructure).toBe('no-limit');
    expect(cfg.ruleSet.minRaisePolicy).toBe('double-last-bet');
    expect(cfg.ruleSet.maxRaisePolicy).toBeUndefined();
  });

  it('first raise before the flop: two big blinds (150 is refused, 200 is taken), then one more big blind', async () => {
    const h = six();
    expect(raiseOf(h, 'p3')).toEqual({ type: 'raise', min: 200, max: 10_000 });
    await refused(h, 'p3', 'raise', 150);
    await refused(h, 'p3', 'raise', 199);
    await must(h, 'p3', 'raise', 200);
    expect(raiseOf(h, 'p4')).toEqual({ type: 'raise', min: 300, max: 10_000 });
    await refused(h, 'p4', 'raise', 299);
    await must(h, 'p4', 'raise', 300);
    expect(raiseOf(h, 'p5')!.min).toBe(400);
  });

  it('a 2.5 BB open is a raise of 150: the minimum 3-bet is 400, not double the bet', async () => {
    const h = six();
    await must(h, 'p3', 'raise', 250);
    expect(raiseOf(h, 'p4')).toEqual({ type: 'raise', min: 400, max: 10_000 });
    await refused(h, 'p4', 'raise', 350);
    await refused(h, 'p4', 'raise', 399);
    await must(h, 'p4', 'raise', 400);
    expect(raiseOf(h, 'p5')!.min).toBe(550);
  });

  it('raise after raise: the size of the last one is what the next must add', async () => {
    const h = six();
    await must(h, 'p3', 'raise', 250);
    await must(h, 'p4', 'raise', 1_000); // raises by 750
    expect(raiseOf(h, 'p5')!.min).toBe(1_750);
    await refused(h, 'p5', 'raise', 1_749);
    await must(h, 'p5', 'raise', 1_750);
    expect(raiseOf(h, 'p0')!.min).toBe(2_500);
    await must(h, 'p0', 'raise', 5_000); // raises by 3,250
    // The blinds raise over their own posted chips: to a total all the same.
    expect(raiseOf(h, 'p1')!.min).toBe(8_250);
    await refused(h, 'p1', 'raise', 8_249);
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    expect(raiseOf(h, 'p3')!.min).toBe(8_250);
    expect(h.totalChips()).toBe(60_000);
  });

  it('the big blind may raise when the limpers come round to it, by one big blind', async () => {
    const h = six();
    for (const id of ['p3', 'p4', 'p5', 'p0', 'p1']) await must(h, id, 'call');
    expect(types(h, 'p2')).toEqual(['allin', 'check', 'fold', 'raise']);
    expect(raiseOf(h, 'p2')).toEqual({ type: 'raise', min: 200, max: 10_000 });
    await refused(h, 'p2', 'raise', 199);
    await must(h, 'p2', 'raise', 200);
    // The limpers face a full raise over the 100 they acted on.
    expect(raiseOf(h, 'p3')!.min).toBe(300);
  });

  it('after the flop: the opening bet is one big blind, a raise adds at least the bet or the last raise', async () => {
    const h = start([10_000, 10_000, 10_000], { button: 0, rules: BB100 });
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'call');
    await must(h, 'p2', 'check');
    expect(h.stage).toBe('flop');
    expect(betOf(h, 'p1')).toEqual({ type: 'bet', min: 100, max: 9_900 });
    await refused(h, 'p1', 'bet', 99);
    await must(h, 'p1', 'bet', 300);
    expect(raiseOf(h, 'p2')!.min).toBe(600);
    await refused(h, 'p2', 'raise', 599);
    await must(h, 'p2', 'raise', 700); // raises by 400
    expect(raiseOf(h, 'p0')!.min).toBe(1_100);
    await refused(h, 'p0', 'raise', 1_099);
    await must(h, 'p0', 'raise', 1_100);
    expect(raiseOf(h, 'p1')!.min).toBe(1_500);
  });

  it('the same rule on the flop, the turn and the river; a street forgets the raises of the one before', async () => {
    const h = start([10_000, 10_000], { button: 0, rules: BB100 });
    await must(h, 'p0', 'raise', 1_000);
    await must(h, 'p1', 'call');
    for (const stage of ['flop', 'turn', 'river'] as const) {
      expect(h.stage).toBe(stage);
      expect(betOf(h, 'p1')!.min).toBe(100);
      await must(h, 'p1', 'bet', 250);
      expect(raiseOf(h, 'p0')!.min).toBe(500);
      await refused(h, 'p0', 'raise', 499);
      await must(h, 'p0', 'call');
    }
    expect(h.isSettled).toBe(true);
  });

  it('an amount typed as a raise that is the whole stack is taken as all in; a stack of exactly the minimum raises to it', async () => {
    const short = six({ 4: 350 });
    await must(short, 'p3', 'raise', 250);
    await refused(short, 'p4', 'raise', 349);
    await must(short, 'p4', 'raise', 350);
    expect(short.seatInfo(null).get(4)).toMatchObject({ allIn: true, stack: 0, streetBet: 350 });

    const exact = six({ 4: 400 });
    await must(exact, 'p3', 'raise', 250);
    expect(raiseOf(exact, 'p4')).toEqual({ type: 'raise', min: 400, max: 400 });
    await must(exact, 'p4', 'raise', 400);
    expect(exact.seatInfo(null).get(4)!.allIn).toBe(true);
  });

  it('side pots are paid as before when stacks go all in under the rule', async () => {
    // Deal order (button 0): p1, p2, p0.
    const deck = stackedDeck([c('Kc Kd'), c('2c 7d'), c('Ac Ad')], c('As 9h 5s 4c Jd'));
    const h = start([300, 700, 1000], { button: 0, deck });
    await must(h, 'p0', 'raise', 30);
    await refused(h, 'p1', 'raise', 49);
    await must(h, 'p1', 'raise', 50);
    await must(h, 'p2', 'allin');
    await must(h, 'p0', 'allin');
    await must(h, 'p1', 'allin');
    expect(h.isSettled).toBe(true);
    const winners = Object.fromEntries(h.handView().result!.winners.map((w) => [w.seatIndex, w.amount]));
    expect(winners).toEqual({ 0: 900, 1: 800, 2: 300 });
    expect(h.totalChips()).toBe(2000);
  });
});

describe('all-ins short of a full raise', () => {
  it('may be made, and do not reopen the betting for the one who was raised; those yet to act may raise', async () => {
    // p3 opens to 250 (a raise of 150); p4 has 390 in all: 140 more, short of a full raise.
    const h = six({ 4: 390 });
    await must(h, 'p3', 'raise', 250);
    // The minimum (400) is more than the stack: the only raise is the whole stack.
    expect(h.legalOptions('p4')).toContainEqual({ type: 'allin', amount: 390 });
    expect(raiseOf(h, 'p4')).toEqual({ type: 'raise', min: 390, max: 390 });
    await refused(h, 'p4', 'raise', 350);
    await must(h, 'p4', 'allin');
    expect(h.seatInfo(null).get(4)).toMatchObject({ allIn: true, stack: 0, streetBet: 390 });
    // Not acted yet: they may raise, by the last full raise (150) over the 390 now standing.
    expect(raiseOf(h, 'p5')!.min).toBe(540);
    await refused(h, 'p5', 'raise', 539);
    await must(h, 'p5', 'call');
    await must(h, 'p0', 'fold');
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    await closed(h, 'p3', 540);
    await must(h, 'p3', 'call');
    expect(h.stage).toBe('flop');
    expect(h.totalChips()).toBe(50_390);
  });

  it('an all-in of exactly a full raise reopens it', async () => {
    const h = six({ 4: 400 });
    await must(h, 'p3', 'raise', 250);
    await must(h, 'p4', 'allin');
    for (const id of ['p5', 'p0', 'p1', 'p2']) await must(h, id, 'fold');
    // One player left to act, against an all-in: the raise is legal, and the size of it is the full raise of 150.
    expect(raiseOf(h, 'p3')!.min).toBe(550);
  });

  it('neither shrink nor grow the raise the next player must make', async () => {
    const h = six({ 4: 400 });
    await must(h, 'p3', 'raise', 300); // a raise of 200
    await must(h, 'p4', 'allin'); // 100 more
    expect(raiseOf(h, 'p5')!.min).toBe(600);
    await refused(h, 'p5', 'raise', 599);
    await must(h, 'p5', 'raise', 700); // a raise of 300 over the 400
    expect(raiseOf(h, 'p0')!.min).toBe(1_000);
    await refused(h, 'p0', 'raise', 999);
  });

  it('one after another they add up: raising reopens once the bet has grown by a full raise since the player acted', async () => {
    for (const [last, open] of [
      [499, false],
      [500, true],
    ] as const) {
      // p3 opens 300 (a raise of 200); p4 all in 400; p5 all in 499 or 500: neither is a full raise.
      const h = six({ 4: 400, 5: last });
      await must(h, 'p3', 'raise', 300);
      await must(h, 'p4', 'allin');
      await must(h, 'p5', 'allin');
      await must(h, 'p0', 'call');
      await must(h, 'p1', 'fold');
      await must(h, 'p2', 'fold');
      if (open) {
        expect(raiseOf(h, 'p3')).toEqual({ type: 'raise', min: 700, max: 10_000 });
        await refused(h, 'p3', 'raise', 699);
      } else await closed(h, 'p3', 700);
      await must(h, 'p3', 'call');
      expect(h.stage).toBe('flop');
      expect(h.totalChips()).toBe(40_400 + last);
    }
  });

  it('reopening is each player\'s own: it is measured from the bet they acted on', async () => {
    // p3 opens 300; p4 all in 400; p5 calls the 400; p0 all in 500.
    const play = async () => {
      const h = six({ 4: 400, 0: 500 });
      await must(h, 'p3', 'raise', 300);
      await must(h, 'p4', 'allin');
      await must(h, 'p5', 'call');
      await must(h, 'p0', 'allin');
      await must(h, 'p1', 'fold');
      await must(h, 'p2', 'fold');
      // p3 acted on 300: 200 more is a full raise.
      expect(raiseOf(h, 'p3')!.min).toBe(700);
      return h;
    };
    const called = await play();
    await must(called, 'p3', 'call');
    // p5 acted on 400: 100 more is not.
    await closed(called, 'p5', 700);
    await must(called, 'p5', 'call');
    expect(called.stage).toBe('flop');

    const raised = await play();
    await must(raised, 'p3', 'raise', 700);
    // Now 300 more than the 400 they acted on.
    expect(raiseOf(raised, 'p5')!.min).toBe(900);
  });

  it('a limper facing one is closed below a big blind more, open at it', async () => {
    for (const [stack, open] of [
      [199, false],
      [200, true],
    ] as const) {
      const h = six({ 4: stack });
      await must(h, 'p3', 'call');
      await must(h, 'p4', 'allin');
      // The big blind has not acted: their raise is open either way.
      await must(h, 'p5', 'call');
      await must(h, 'p0', 'fold');
      await must(h, 'p1', 'fold');
      expect(raiseOf(h, 'p2')!.min).toBe(stack + 100);
      await must(h, 'p2', 'call');
      if (open) expect(raiseOf(h, 'p3')!.min).toBe(300);
      else await closed(h, 'p3', 300);
    }
  });

  it('a player who checked faces an all-in bet below the minimum bet: call or fold; one yet to act may raise', async () => {
    // p0 has 140: 40 left after the flop.
    const h = start([140, 10_000, 10_000], { button: 0, rules: BB100 });
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'call');
    await must(h, 'p2', 'check');
    await must(h, 'p1', 'check');
    await must(h, 'p2', 'check');
    expect(h.legalOptions('p0')).toEqual([{ type: 'fold' }, { type: 'check' }, { type: 'allin', amount: 40 }]);
    await must(h, 'p0', 'allin');
    await closed(h, 'p1', 140);
    await must(h, 'p1', 'call');
    await closed(h, 'p2', 140);

    const first = start([10_000, 140, 10_000], { button: 0, rules: BB100 });
    await must(first, 'p0', 'call');
    await must(first, 'p1', 'call');
    await must(first, 'p2', 'check');
    await must(first, 'p1', 'allin');
    expect(raiseOf(first, 'p2')!.min).toBe(140);
    await refused(first, 'p2', 'raise', 139);
  });

  it('survive a restore: what is closed stays closed', async () => {
    const h = six({ 4: 390 });
    await must(h, 'p3', 'raise', 250);
    await must(h, 'p4', 'allin');
    await must(h, 'p5', 'call');
    for (const id of ['p0', 'p1', 'p2']) await must(h, id, 'fold');
    const back = HandEngine.restore(JSON.parse(JSON.stringify(h.persist())), 9_000);
    expect(back.legalOptions('p3')).toEqual(h.legalOptions('p3'));
    await closed(back, 'p3', 540);
  });
});

describe('a hand dealt to double the highest bet (2026-11-23 to this rule)', () => {
  it('finishes under it after a restore, and the amounts already bet stay as they were', async () => {
    const h = underDouble(six());
    await must(h, 'p3', 'raise', 250);
    expect(raiseOf(h, 'p4')!.min).toBe(500);
    await refused(h, 'p4', 'raise', 400);
    await must(h, 'p4', 'raise', 500);
    const again = HandEngine.restore(JSON.parse(JSON.stringify(h.persist())), 6_000);
    expect(raiseOf(again, 'p5')!.min).toBe(1_000);
    expect(again.publicActions().filter((a) => a.type === 'raise').map((a) => a.amount)).toEqual([250, 500]);
    // The next hand is dealt under the standard rule.
    const next = six();
    await must(next, 'p3', 'raise', 250);
    expect(raiseOf(next, 'p4')!.min).toBe(400);
  });

  it('a full raise by the standard rule that is not double does not reopen it', async () => {
    const h = underDouble(six({ 0: 1_900, 4: 450 }));
    await must(h, 'p3', 'raise', 250);
    await must(h, 'p4', 'allin');
    expect(raiseOf(h, 'p5')!.min).toBe(900);
    await must(h, 'p5', 'raise', 1_000);
    await must(h, 'p0', 'allin');
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'fold');
    expect(raiseOf(h, 'p3')).toEqual({ type: 'raise', min: 3_800, max: 10_000 });
    await must(h, 'p3', 'call');
    await closed(h, 'p5', 3_800);
    await must(h, 'p5', 'call');
    expect(h.totalChips()).toBe(42_350);
  });

  it('its record says so, and what is counted from it follows that rule', async () => {
    // The button opens to 300, the small blind shoves 500 (a full raise, short of double), the big blind calls: by the
    // standard rule the button may raise again; under the double rule they could only call.
    const play = async (double: boolean) => {
      let h = start([10_000, 500, 10_000], { button: 0, rules: BB100 });
      if (double) h = underDouble(h);
      await must(h, 'p0', 'raise', 300);
      await must(h, 'p1', 'allin');
      await must(h, 'p2', 'call');
      expect(types(h, 'p0').includes('raise')).toBe(!double);
      await must(h, 'p0', 'call');
      await checkDown(h);
      expect(h.isSettled).toBe(true);
      return h.record(99);
    };
    const now = await play(false);
    expect(now).not.toHaveProperty('minRaise');
    expect(handFactsOf(now, 100).doubleRaise).toBe(false);
    expect(handCounters(handFactsOf(now, 100)).get(0)).toMatchObject({ fourBetOpp: 1 });
    const double = await play(true);
    expect(double.minRaise).toBe('double');
    expect(handFactsOf(double, 100).doubleRaise).toBe(true);
    expect(handCounters(handFactsOf(double, 100)).get(0)).toMatchObject({ fourBetOpp: 0 });
  });
});

describe('bots under the minimum raise rule', () => {
  it('only ask for what the engine takes, through raising wars and short stacks, and every hand ends', async () => {
    let raises = 0;
    let allins = 0;
    let hands = 0;
    for (const level of BOT_LEVELS) {
      for (let n = 0; n < 25; n++) {
        const stacks = [300 + ((n * 977) % 4000), 150 + ((n * 613) % 2500), 10_000, 220 + ((n * 389) % 900), 5_000, 450];
        const h = start(stacks, { button: n % 6, rules: BB100 });
        let k = n * 7919 + 13;
        const rand = () => ((k = (k * 1103515245 + 12345) & 0x7fffffff) / 0x80000000);
        for (let guard = 0; guard < 300 && !h.isSettled; guard++) {
          if (h.isStalled()) {
            await h.resolveStall(3_000);
            continue;
          }
          const id = h.actorId()!;
          const v = botView(h, id, 100)!;
          // Every third decision is the smallest raise on offer (a raising war); the rest are the bot's own.
          const win = v.legal.find((o) => o.type === 'raise');
          const req = guard % 3 === 0 && win && win.type === 'raise' ? { type: 'raise' as const, amount: win.min } : decideBot(level, v, rand);
          const r = await h.act(id, req, nextIntent(), 3_000);
          if (!r.ok) throw new Error(`${level} bot ${id} ${JSON.stringify(req)} refused with ${JSON.stringify(v.legal)}: ${r.reason}`);
          if (req.type === 'raise') raises++;
          if (req.type === 'allin') allins++;
        }
        expect(h.isSettled).toBe(true);
        expect(h.totalChips()).toBe(stacks.reduce((a, b) => a + b, 0));
        hands++;
      }
    }
    expect(hands).toBe(BOT_LEVELS.length * 25);
    expect(raises).toBeGreaterThan(hands);
    expect(allins).toBeGreaterThan(0);
    // (Every hand of every level played out: about a second alone, five times that on a CI runner running every
    // package's tests at once.)
  }, 60_000);
});
