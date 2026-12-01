/**
 * Blinds posted all in for less than the blind. The bet to match before the flop is the full big blind all the same,
 * as long as somebody else with chips is still in the hand; against all-in players alone it is only what they put in.
 */
import type { Card } from '@jc/types';
import { describe, expect, it } from 'vitest';
import { HandEngine, handCounters, handFactsOf } from '../src';
import { walk } from '../src/ai/walk';
import { checkDown, must, nextIntent, stackedDeck, start } from './helpers';

const c = (s: string) => s.split(' ') as Card[];
const BB100 = { smallBlind: 50, bigBlind: 100 };
const opt = (h: HandEngine, id: string, type: string) => h.legalOptions(id).find((o) => o.type === type);
const types = (h: HandEngine, id: string) => h.legalOptions(id).map((o) => o.type).sort();
const refused = async (h: HandEngine, id: string, type: 'raise' | 'check', amount?: number) => {
  const r = await h.act(id, { type, amount }, nextIntent(), 2_000);
  expect(r).toMatchObject({ ok: false, code: 'illegal_action' });
  expect(h.actorId()).toBe(id);
};
const won = (h: HandEngine) => Object.fromEntries(h.handView().result!.winners.map((w) => [w.seatIndex, w.amount]));

describe('a big blind all in for less than the big blind', () => {
  it('three or more players: it still costs the full big blind to call, and two to raise', async () => {
    // Button p0, small blind p1, big blind p2 with 60 in all; p3 first to act.
    const h = start([10_000, 10_000, 60, 10_000], { button: 0, rules: BB100 });
    expect(h.handView().potTotal).toBe(110);
    expect(opt(h, 'p3', 'call')).toEqual({ type: 'call', amount: 100 });
    expect(opt(h, 'p3', 'raise')).toEqual({ type: 'raise', min: 200, max: 10_000 });
    await refused(h, 'p3', 'raise', 160);
    await refused(h, 'p3', 'raise', 199);
    await must(h, 'p3', 'call');
    expect(opt(h, 'p0', 'call')).toEqual({ type: 'call', amount: 100 });
    await must(h, 'p0', 'call');
    expect(opt(h, 'p1', 'call')).toEqual({ type: 'call', amount: 50 });
    await must(h, 'p1', 'call');
    expect(h.stage).toBe('flop');
    expect(h.handView().potTotal).toBe(360);
    expect(h.totalChips()).toBe(30_060);
  });

  it('a raise is measured from the big blind: a raise to 200 is a raise of 100, the next is to 300', async () => {
    const h = start([10_000, 10_000, 60, 10_000], { button: 0, rules: BB100 });
    await must(h, 'p3', 'raise', 200);
    expect(opt(h, 'p0', 'raise')).toEqual({ type: 'raise', min: 300, max: 10_000 });
    await refused(h, 'p0', 'raise', 299);
    await must(h, 'p0', 'raise', 300);
    expect(opt(h, 'p1', 'raise')).toMatchObject({ min: 400 });
  });

  it('a big blind short of the small blind: the small blind still has to complete', async () => {
    // p2 posts 30 of the 100.
    const h = start([10_000, 10_000, 30, 10_000], { button: 0, rules: BB100 });
    expect(opt(h, 'p3', 'call')).toEqual({ type: 'call', amount: 100 });
    await must(h, 'p3', 'call');
    await must(h, 'p0', 'fold');
    expect(types(h, 'p1')).toEqual(['allin', 'call', 'fold', 'raise']);
    expect(opt(h, 'p1', 'call')).toEqual({ type: 'call', amount: 50 });
    await refused(h, 'p1', 'check');
    await must(h, 'p1', 'call');
    expect(h.stage).toBe('flop');
  });

  it('an all-in between the short blind and the big blind is a call for less, not a raise', async () => {
    const h = start([10_000, 10_000, 60, 80], { button: 0, rules: BB100 });
    const r = await must(h, 'p3', 'allin');
    expect(r.cues[0]).toMatchObject({ kind: 'action', seatIndex: 3, amount: 80 });
    expect(h.snapshot.hand.bettingRounds[0]!.turns.at(-1)!.action.type).toBe('call');
    expect(opt(h, 'p0', 'call')).toEqual({ type: 'call', amount: 100 });
    expect(opt(h, 'p0', 'raise')).toMatchObject({ min: 200 });
  });

  it('pays the pots by what each put in, and hands back nothing that was called', async () => {
    // Deal order p1, p2, p3, p0: the short big blind wins the main pot, p3 the side pot.
    const deck = stackedDeck([c('2c 7d'), c('Ac Ad'), c('Kc Kd'), c('Qc Qd')], c('9h 8s 5s 4c 3d'));
    const h = start([10_000, 10_000, 60, 10_000], { button: 0, deck, rules: BB100 });
    await must(h, 'p3', 'call');
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'call');
    await checkDown(h);
    expect(won(h)).toEqual({ 2: 240, 3: 120 });
    expect(h.handView().result!.returned).toBeUndefined();
    expect(h.totalChips()).toBe(30_060);
  });

  it('everyone else out: the small blind matches only what the big blind put in', async () => {
    const owes = start([10_000, 10_000, 60], { button: 0, rules: BB100 });
    await must(owes, 'p0', 'fold');
    expect(opt(owes, 'p1', 'call')).toEqual({ type: 'call', amount: 10 });
    expect(owes.betToMatch()).toBe(60);
    expect(owes.handView()).not.toHaveProperty('betToMatch');
    await must(owes, 'p1', 'call');
    await checkDown(owes);
    expect(owes.isSettled).toBe(true);
    expect(owes.totalChips()).toBe(20_060);

    // Nothing to match (the big blind put in 30, the small blind 50): no decision, the board is dealt with the fold.
    const deck = stackedDeck([c('2c 7d'), c('Ac Ad'), c('Kc Kd')], c('9h 8s 5s 4c 3d'));
    const covered = start([10_000, 10_000, 30], { button: 0, deck, rules: BB100 });
    const r = await must(covered, 'p0', 'fold');
    expect(r.cues.map((x) => x.kind)).toEqual(['action', 'returned', 'street', 'street', 'street', 'showdown', 'payout', 'handEnd']);
    expect(covered.isSettled).toBe(true);
    expect(covered.handView().result!.returned).toEqual({ seatIndex: 1, amount: 20 });
    expect(r.cues.at(-2)).toEqual({ kind: 'payout', seatIndex: 2, amount: 60 });
    expect(covered.totalChips()).toBe(20_030);
  });

  it('heads-up: the button matches only what the big blind put in', async () => {
    const owes = start([10_000, 60], { button: 0, rules: BB100 });
    expect(opt(owes, 'p0', 'call')).toEqual({ type: 'call', amount: 10 });
    expect(owes.betToMatch()).toBe(60);
    expect(owes.handView()).not.toHaveProperty('betToMatch');
    const covered = start([10_000, 30], { button: 0, rules: BB100 });
    expect(covered.isStalled()).toBe(true);
    await covered.resolveStall(4_000);
    expect(covered.isSettled).toBe(true);
    expect(covered.totalChips()).toBe(10_030);
  });

  it('a hand kept half way goes on as it was dealt, and so does one an older build kept', async () => {
    const h = start([10_000, 10_000, 60, 10_000], { button: 0, rules: BB100 });
    await must(h, 'p3', 'call');
    const back = HandEngine.restore(JSON.parse(JSON.stringify(h.persist())), 5_000);
    expect(JSON.parse(JSON.stringify(back.snapshot))).toEqual(JSON.parse(JSON.stringify(h.snapshot)));
    expect(back.legalOptions('p0')).toEqual(h.legalOptions('p0'));

    // An older build kept no opening bet: the hand was dealt to the chips posted and is finished that way.
    const kept = JSON.parse(JSON.stringify(start([10_000, 10_000, 60, 10_000], { button: 0, rules: BB100 }).persist()));
    for (const round of kept.session.initialSnapshot.snapshot.hand.bettingRounds) delete round.openingBet;
    const old = HandEngine.restore(kept, 5_000);
    expect(opt(old, 'p3', 'call')).toEqual({ type: 'call', amount: 60 });
  });

  it('statistics read a call of the full big blind as a call, and the raise after it by its size', async () => {
    const h = start([10_000, 10_000, 60, 10_000], { button: 0, rules: BB100 });
    await must(h, 'p3', 'call');
    await must(h, 'p0', 'raise', 300);
    await must(h, 'p1', 'fold');
    await must(h, 'p3', 'fold');
    await h.resolveStall(4_000).catch(() => []);
    if (!h.isSettled) await checkDown(h);
    const counters = handCounters(handFactsOf(h.record(9_000), 100));
    expect(counters.get(3)).toMatchObject({ vpip: 1, pfr: 0 });
    expect(counters.get(0)).toMatchObject({ vpip: 1, pfr: 1 });
  });

  it('the bots read the bet after such a call as the full big blind', async () => {
    const h = start([10_000, 10_000, 60, 10_000], { button: 0, rules: BB100 });
    await must(h, 'p3', 'call');
    const read = () => walk(new Map([0, 1, 2, 3].map((s) => [s, s === 2 ? 60 : 10_000])), h.publicActions().map((a) => ({ seat: a.seatIndex, stage: a.stage, type: a.type, amount: a.amount })));
    expect(read()).toMatchObject({ bet: 100, level: 0, limpers: [3] });
    await must(h, 'p0', 'raise', 300);
    expect(read()).toMatchObject({ bet: 300, raiseSize: 200, level: 1 });
  });

  it('the bet to match is the full big blind for everybody, the small blind waiting behind included', async () => {
    const h = start([10_000, 10_000, 30, 10_000], { button: 0, rules: BB100 });
    expect(h.betToMatch()).toBe(100);
    expect(h.handView()).toMatchObject({ betToMatch: 100 });
    await must(h, 'p3', 'raise', 200);
    expect(h.betToMatch()).toBe(200);
    // The highest bet is it again: nothing to tell.
    expect(h.handView()).not.toHaveProperty('betToMatch');
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'call');
    expect(h.stage).toBe('flop');
    expect(h.betToMatch()).toBe(0);
    expect(h.handView()).not.toHaveProperty('betToMatch');
    // Blinds posted in full: what was put in.
    const full = start([1000, 1000, 1000], { button: 0 });
    expect(full.betToMatch()).toBe(10);
    expect(full.handView()).not.toHaveProperty('betToMatch');
  });

  it('statistics and the bots read an all-in below the big blind as the call it is', async () => {
    const h = start([10_000, 10_000, 60, 80], { button: 0, rules: BB100 });
    await must(h, 'p3', 'allin');
    const st = () => walk(new Map([[0, 10_000], [1, 10_000], [2, 60], [3, 80]]), h.publicActions().map((a) => ({ seat: a.seatIndex, stage: a.stage, type: a.type, amount: a.amount })), undefined, 100);
    expect(st()).toMatchObject({ bet: 100, level: 0, limpers: [3] });
    await must(h, 'p0', 'raise', 200);
    expect(st()).toMatchObject({ bet: 200, raiseSize: 100, level: 1 });
    await must(h, 'p1', 'fold');
    if (h.isStalled()) await h.resolveStall(4_000);
    const counters = handCounters(handFactsOf(h.record(9_000), 100));
    expect(counters.get(3)).toMatchObject({ vpip: 1, pfr: 0, jams: 0 });
    expect(counters.get(0)).toMatchObject({ vpip: 1, pfr: 1 });
  });
});

describe('a small blind all in for less', () => {
  it('three players: the big blind is the bet to match, and the all-in blind wins only the main pot', async () => {
    // Deal order p1, p2, p0: the small blind (20 in all) holds the aces, the big blind the kings.
    const deck = stackedDeck([c('Ac Ad'), c('Kc Kd'), c('2c 7d')], c('9h 8s 5s 4c Jd'));
    const h = start([10_000, 20, 10_000], { button: 0, deck, rules: BB100 });
    expect(opt(h, 'p0', 'call')).toEqual({ type: 'call', amount: 100 });
    await must(h, 'p0', 'call');
    await must(h, 'p2', 'check');
    await checkDown(h);
    expect(won(h)).toEqual({ 1: 60, 2: 160 });
    expect(h.totalChips()).toBe(20_020);
  });

  it('heads-up: the board is dealt at once, and what the all-in button could not match goes back', async () => {
    // Deal order p1, p0.
    const deck = stackedDeck([c('Kc Kd'), c('Ac Ad')], c('9h 8s 5s 4c Jd'));
    const h = start([20, 10_000], { button: 0, deck, rules: BB100 });
    expect(h.isStalled()).toBe(true);
    const cues = await h.resolveStall(4_000);
    expect(cues.filter((x) => x.kind === 'street')).toHaveLength(3);
    expect(h.isSettled).toBe(true);
    expect(h.handView().result!.returned).toEqual({ seatIndex: 1, amount: 80 });
    expect(h.finalStacks()).toEqual(new Map([['p0', 40], ['p1', 9_980]]));
  });

  it('both blinds all in for less: the others still play for the full big blind', async () => {
    const h = start([10_000, 20, 60, 10_000], { button: 0, rules: BB100 });
    expect(opt(h, 'p3', 'call')).toEqual({ type: 'call', amount: 100 });
    await must(h, 'p3', 'call');
    expect(opt(h, 'p0', 'call')).toEqual({ type: 'call', amount: 100 });
    await must(h, 'p0', 'fold');
    if (h.isStalled()) await h.resolveStall(4_000);
    expect(h.isSettled).toBe(true);
    // Nobody could call the last 40 of p3's 100.
    expect(h.handView().result!.returned).toEqual({ seatIndex: 3, amount: 40 });
    expect(h.totalChips()).toBe(20_080);
  });
});

describe('the odd chip', () => {
  it('goes to the first winner left of the button, in every pot', async () => {
    // Button p0; p1 folds its 5, so p2 and p0 split 25 playing the board: p2 sits first left of the button.
    const deck = stackedDeck([c('2c 3d'), c('2d 3c'), c('4h 4s')], c('Ts Jh Qd Kc Ah'));
    const h = start([1000, 1000, 1000], { button: 0, deck });
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'fold');
    await must(h, 'p2', 'check');
    await checkDown(h);
    expect(won(h)).toEqual({ 0: 12, 2: 13 });
    expect(h.totalChips()).toBe(3000);
  });

  it('three ways: the seats left of the button are paid the odd chips in order', async () => {
    // Button p1: p2 small blind, p3 big blind, p0 first to act. p2 folds its 5: 35 among p3, p0 and p1.
    const deck = stackedDeck([c('2c 3d'), c('2d 3c'), c('4h 4s'), c('5c 5d')], c('Ts Jh Qd Kc Ah'));
    const h = start([1000, 1000, 1000, 1000], { button: 1, deck });
    await must(h, 'p0', 'call');
    await must(h, 'p1', 'call');
    await must(h, 'p2', 'fold');
    await must(h, 'p3', 'check');
    await checkDown(h);
    expect(won(h)).toEqual({ 3: 12, 0: 12, 1: 11 });
  });
});
