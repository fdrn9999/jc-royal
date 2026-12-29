import { describe, expect, it } from 'vitest';
import { HANDS } from '../src/academy/gto/hands';
import { actionsBefore, ownKey, ownQuestions, percentOptions } from '../src/academy/gto/own';
import {
  answerOwn,
  answerQuiz,
  emptyGtoProgress,
  gtoSummary,
  mergeGto,
  migrateGto,
  OWN_MAX,
  ownSummary,
  type GtoProgress,
} from '../src/academy/gto/progress';
import { QUIZZES } from '../src/academy/gto/quizzes';
import { buildReplay, type ReplayInput } from '../src/game/replay';
import { decisionsOf, type Decision } from '../src/game/strategy';

const a = (seatIndex: number, stage: string, type: string, amount = 0) => ({ seatIndex, stage, type, amount });
/** As the game worker names a hand (room.ts): its table, its number there and eight random characters. */
const ID = 'official-6-50:42:1c2d3e4f';
/** The longest a table's id gets: a table of a multi-table tournament. */
const LONG_ID = 'mtt-0b6f2f0e-5b0c-4a43-9a6e-1c2d3e4f5a6b-12:123456:1c2d3e4f';

/** Six-handed at 50/100, 100 big blinds deep: seat 0 (UTG, AKs) opens to 300, the button calls; check and call 325 into 750 on the flop, check and fold to 1,050 into 1,400 on the turn. */
const HAND: ReplayInput = {
  id: ID,
  tableName: 'T',
  handNumber: 7,
  board: ['Kd', '7c', '2s', '9h', '4d'],
  potTotal: 2450,
  smallBlind: 50,
  bigBlind: 100,
  maxSeats: 6,
  buttonSeat: 3,
  pots: null,
  returned: null,
  actions: [
    a(4, 'preflop', 'post-sb', 50),
    a(5, 'preflop', 'post-bb', 100),
    a(0, 'preflop', 'raise', 300),
    a(1, 'preflop', 'fold'),
    a(2, 'preflop', 'fold'),
    a(3, 'preflop', 'call', 300),
    a(4, 'preflop', 'fold'),
    a(5, 'preflop', 'fold'),
    a(0, 'flop', 'check'),
    a(3, 'flop', 'bet', 325),
    a(0, 'flop', 'call', 325),
    a(0, 'turn', 'check'),
    a(3, 'turn', 'bet', 1050),
    a(0, 'turn', 'fold'),
  ],
  players: Array.from({ length: 6 }, (_, seatIndex) => ({
    seatIndex,
    nickname: `p${seatIndex}`,
    holeCards: seatIndex === 0 ? ['As', 'Ks'] : null,
    stackStart: 10_000,
    net: 0,
    won: 0,
    rankClass: null,
    bestFive: null,
  })),
} as unknown as ReplayInput;

const decisions = (h: ReplayInput = HAND): Decision[] => decisionsOf(h, buildReplay(h, 0), 0);
const valueOf = (q: { options: { id: string; value: number }[]; answer: string }) => q.options.find((o) => o.id === q.answer)!.value;

describe('questions from one decision of a finished hand', () => {
  it('asks only what arithmetic or the example range settles, and nothing where neither does', () => {
    const kinds = decisions().map((d) => [d.stage, d.did, ownQuestions(ID, d, 100).map((q) => q.kind)]);
    expect(kinds).toEqual([
      ['preflop', 'raise', ['open']],
      ['flop', 'check', []],
      ['flop', 'call', ['price', 'size']],
      ['turn', 'check', []],
      ['turn', 'fold', ['price', 'size']],
    ]);
  });

  it('takes the answers from the figures the decision review shows', () => {
    const call = decisions()[2]!;
    const [price, size] = ownQuestions(ID, call, 100);
    // 325 into 750 + 325: 325 / 1,400 = 23%; 325 of 750 = 43%.
    expect(valueOf(price!)).toBe(call.odds!.need);
    expect(valueOf(price!)).toBe(23);
    expect(valueOf(size!)).toBe(43);
  });

  it('asks whether the example range opens the hand', () => {
    const q = ownQuestions(ID, decisions()[0]!, 100)[0]!;
    expect(q.options.map((o) => o.id)).toEqual(['in', 'out']);
    expect(q.answer).toBe('in');
  });

  it('knows a question by its hand, action and kind, the same every time', () => {
    const d = decisions()[2]!;
    expect(ownQuestions(ID, d, 100).map((q) => q.id)).toEqual([ownKey(ID, d.action, 'price'), ownKey(ID, d.action, 'size')]);
    expect(ownQuestions(ID, d, 100)).toEqual(ownQuestions(ID, d, 100));
  });
});

describe('the four percentages offered', () => {
  it('are four different ones in rising order, the answer among them, far enough apart to tell', () => {
    for (let answer = 1; answer <= 400; answer++) {
      for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
        const got = percentOptions(answer, [Math.round(answer * 1.3), Math.round(answer * 2)], seed);
        expect(got, `${answer} ${seed}`).toHaveLength(4);
        expect(got).toContain(answer);
        expect(got.every((x) => Number.isInteger(x) && x > 0)).toBe(true);
        got.slice(1).forEach((x, i) => expect(x - got[i]!, `${answer} ${seed}: ${got.join(' ')}`).toBeGreaterThanOrEqual(3));
      }
    }
  });

  it('never go past 100% for a share that cannot', () => {
    for (let answer = 1; answer <= 50; answer++) for (const seed of ['a', 'b', 'c', 'd']) expect(Math.max(...percentOptions(answer, [], seed, 99))).toBeLessThanOrEqual(99);
  });

  it('do not give the answer away by its place', () => {
    const places = new Set(Array.from({ length: 40 }, (_, i) => percentOptions(25, [33, 50], `seed-${i}`).indexOf(25)));
    expect([...places].sort()).toEqual([0, 1, 2, 3]);
  });
});

describe('the record of answers on own hands', () => {
  const spot = { hand: 7, stage: 'flop' as const };
  const key = ownKey(ID, 10, 'price');

  it('keeps the latest answer, and a wrong one is in the notebook until it is answered right', () => {
    let p = answerOwn(emptyGtoProgress(), key, spot, false, 1_000);
    expect(ownSummary(p)).toMatchObject({ answered: 1, right: 0, wrong: [{ id: key, handId: ID, action: 10, kind: 'price', hand: 7, stage: 'flop' }] });
    p = answerOwn(p, key, spot, true, 2_000);
    expect(p.own[key]).toEqual({ correct: 1, wrong: 1, last: true, at: 2_000, ...spot });
    expect(ownSummary(p)).toMatchObject({ answered: 2, right: 1, wrong: [] });
  });

  it('counts each kind of question apart', () => {
    let p = answerOwn(emptyGtoProgress(), key, spot, true, 1_000);
    p = answerOwn(p, ownKey(ID, 9, 'size'), spot, false, 2_000);
    p = answerOwn(p, ownKey(ID, 9, 'size'), spot, true, 3_000);
    expect(ownSummary(p).kinds).toEqual({ price: { answered: 1, right: 1 }, size: { answered: 2, right: 1 }, open: { answered: 0, right: 0 } });
  });

  it('lists the newest wrong answer first', () => {
    let p = answerOwn(emptyGtoProgress(), ownKey(ID, 2, 'open'), { hand: 7, stage: 'preflop' }, false, 1_000);
    p = answerOwn(p, key, spot, false, 2_000);
    expect(ownSummary(p).wrong.map((w) => w.action)).toEqual([10, 2]);
  });

  it('leaves the course figures alone', () => {
    const p = answerOwn(emptyGtoProgress(), key, spot, true, 1_000);
    const catalog = { quizzes: QUIZZES, hands: HANDS };
    expect(gtoSummary(p, catalog)).toEqual(gtoSummary(emptyGtoProgress(), catalog));
  });

  it('survives being stored and read, and drops what is not a record of it', () => {
    const p = answerOwn(emptyGtoProgress(), key, spot, false, 1_000);
    expect(migrateGto(JSON.parse(JSON.stringify(p)))).toEqual(p);
    const good = p.own[key]!;
    const bad = { ...p, own: { [key]: good, 'x y': good, [`${ID}:1:other`]: good, [ownKey(ID, 3, 'size')]: { ...good, stage: 'later' }, [ownKey(ID, 4, 'size')]: { ...good, correct: 0, wrong: 0 } } };
    expect(Object.keys(migrateGto(bad).own)).toEqual([key]);
  });

  it('names the hand and the decision of a wrong answer, whatever kind of table the hand was played at', () => {
    for (const hand of [ID, LONG_ID, '0b6f2f0e-5b0c-4a43-9a6e-1c2d3e4f5a6b:7:0a1b2c3d']) {
      const p = migrateGto(JSON.parse(JSON.stringify(answerOwn(emptyGtoProgress(), ownKey(hand, 10, 'price'), spot, false, 1_000))));
      expect(ownSummary(p).wrong).toMatchObject([{ handId: hand, action: 10, kind: 'price' }]);
    }
  });

  it('reads a copy from before it existed', () => {
    const { own: _own, ...old } = answerQuiz(emptyGtoProgress(), 'f1', true, 5);
    expect(migrateGto(old).own).toEqual({});
    expect(migrateGto(old).quiz.f1).toBeDefined();
  });

  it('merges two devices, also when one has never heard of it', () => {
    const x: GtoProgress = { ...answerOwn(emptyGtoProgress(), key, spot, false, 1_000), updatedAt: 1_000 };
    const y: GtoProgress = { ...answerOwn(emptyGtoProgress(), key, spot, true, 2_000), updatedAt: 2_000 };
    expect(mergeGto(x, y).own[key]).toEqual({ correct: 1, wrong: 1, last: true, at: 2_000, ...spot });
    const { own: _own, ...old } = { ...answerQuiz(emptyGtoProgress(), 'f1', true, 3_000), updatedAt: 3_000 };
    expect(mergeGto(x, migrateGto(old)).own[key]).toEqual(x.own[key]);
  });

  it('starts over with the rest: only what was answered after the reset stays', () => {
    let x = answerOwn(emptyGtoProgress(), key, spot, false, 1_000);
    x = { ...answerOwn(x, ownKey(ID, 13, 'size'), { hand: 7, stage: 'turn' }, true, 3_000), updatedAt: 3_000 };
    const reset: GtoProgress = { ...emptyGtoProgress(), resetAt: 2_000, updatedAt: 2_000 };
    expect(Object.keys(mergeGto(x, reset).own)).toEqual([ownKey(ID, 13, 'size')]);
  });

  it('keeps to its size: the questions answered longest ago go first, right or wrong', () => {
    let p = emptyGtoProgress();
    for (let i = 0; i <= OWN_MAX; i++) p = answerOwn(p, ownKey(ID, i, 'price'), spot, i % 2 === 1, 1 + i);
    expect(Object.keys(p.own)).toHaveLength(OWN_MAX);
    expect(p.own[ownKey(ID, 0, 'price')]).toBeUndefined();
    expect(p.own[ownKey(ID, 1, 'price')]).toBeDefined();
    p = answerOwn(p, ownKey(ID, 1, 'price'), spot, true, 1_000); // answered again: now the newest
    p = answerOwn(p, ownKey(ID, 200, 'size'), spot, false, 1_001);
    expect(p.own[ownKey(ID, 1, 'price')]).toBeDefined();
    expect(p.own[ownKey(ID, 2, 'price')]).toBeUndefined();
  });

  it('never brings a corrected answer back as a wrong one from a device that still has the old copy', () => {
    let old = emptyGtoProgress();
    for (let i = 0; i < OWN_MAX; i++) old = answerOwn(old, ownKey(ID, i, 'price'), spot, false, 1 + i);
    old = { ...old, updatedAt: OWN_MAX };
    // The other device corrects one of them and goes on, once by a single question and once until the corrected one is too old to keep.
    for (const more of [1, OWN_MAX]) {
      let p = answerOwn(old, ownKey(ID, 5, 'price'), spot, true, 1_000);
      for (let i = 0; i < more; i++) p = answerOwn(p, ownKey(ID, 200 + i, 'size'), spot, false, 1_001 + i);
      p = { ...p, updatedAt: 2_000 };
      for (const merged of [mergeGto(p, old), mergeGto(old, p)]) {
        expect(ownSummary(merged).wrong.map((w) => w.id)).not.toContain(ownKey(ID, 5, 'price'));
        expect(merged.own).toEqual(p.own);
      }
    }
  });

  it('fits what the server takes, with the whole course answered beside it', () => {
    let p = emptyGtoProgress();
    const answered = { correct: 99, wrong: 99, last: false, at: 1_800_000_000_000 };
    p = { ...p, quiz: Object.fromEntries(QUIZZES.map((q) => [q.id, answered])), hands: Object.fromEntries(HANDS.map((h) => [h.id, answered])) };
    for (let i = 0; i < OWN_MAX; i++) p.own[ownKey(LONG_ID, 100 + i, 'price')] = { ...answered, hand: 9_999_999, stage: 'preflop' };
    expect(JSON.stringify(p).length).toBeLessThan(30_000);
  });
});

describe('what had happened before a decision', () => {
  const at = (action: number) => actionsBefore(HAND, decisionsOf(HAND, buildReplay(HAND, 0), 0).find((d) => d.action === action)!);

  it('goes street by street up to the decision, blinds left out and nothing after it', () => {
    expect(at(10)).toEqual([
      { stage: 'preflop', at: [2, 3, 4, 5, 6, 7] },
      { stage: 'flop', at: [8, 9] },
    ]);
  });

  it('keeps the street the decision is on when nobody has acted there yet', () => {
    expect(at(2)).toEqual([{ stage: 'preflop', at: [] }]);
    expect(at(11).at(-1)).toEqual({ stage: 'turn', at: [] });
  });
});
