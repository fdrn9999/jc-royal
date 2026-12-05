import type { Card } from '@jc/types';
import { describe, expect, it } from 'vitest';
import {
  answerHunt,
  failHunt,
  huntAt,
  huntOverdue,
  huntSeen,
  huntShownUntil,
  huntWhere,
  pressHunt,
  RABBIT_CARD_STEP_MS,
  RABBIT_FLIP_MS,
  RABBIT_READ_MS,
  RABBIT_EXPIRED_MS,
  RABBIT_WAIT_MS,
  rabbitShowMs,
  refuseHunt,
  retryHunt,
  startHunt,
} from '../src/game/rabbitHunt';

const c = (s: string) => (s ? (s.split(' ') as Card[]) : []);
const FLOP = c('As 9h 5s');
const REST = c('4c Jd');
const hand = (id = 'h1', board = FLOP) => ({ id, number: 7, board });
const asked = () => startHunt('t1', hand(), 'r1', 1_000);

describe('a rabbit hunt, from the press to what is shown', () => {
  it('is asked for one hand, and answered once with the cards that complete its board', () => {
    const h = asked();
    expect(h).toMatchObject({ tableId: 't1', handId: 'h1', handNumber: 7, board: FLOP, reqId: 'r1', phase: 'requesting', cards: null });
    const done = answerHunt(h, { handId: 'h1', cards: REST }, 1_400)!;
    expect(done).toMatchObject({ phase: 'success', cards: REST, at: 1_400 });
    // A second copy of the answer, a refusal or a failure of the request changes nothing any more.
    expect(answerHunt(done, { handId: 'h1', cards: c('2c 2d') }, 1_500)).toBe(done);
    expect(refuseHunt(done, 'r1', 'conflict', 1_500)).toBe(done);
    expect(failHunt(done, 'r1', 1_500)).toBe(done);
    expect(retryHunt(done, 'r2', 1_500)).toBe(done);
  });

  it('an answer about another hand is never taken, whatever it holds', () => {
    const h = asked();
    expect(answerHunt(h, { handId: 'h0', cards: REST }, 1_400)).toBe(h);
    expect(answerHunt(null, { handId: 'h1', cards: REST }, 1_400)).toBeNull();
  });

  it('cards that do not complete that board are not shown: too many, too few, or one the board already has', () => {
    for (const cards of [c('4c Jd 2c'), c('4c'), c(''), c('As Jd'), c('4c 4c')]) {
      expect(answerHunt(asked(), { handId: 'h1', cards }, 1_400)).toMatchObject({ phase: 'error', cards: null });
    }
    // Before the flop it is all five; on the turn, the river alone.
    expect(answerHunt(startHunt('t1', hand('h1', []), 'r1', 0), { handId: 'h1', cards: [...FLOP, ...REST] }, 1)).toMatchObject({ phase: 'success' });
    expect(answerHunt(startHunt('t1', hand('h1', c('As 9h 5s 4c')), 'r1', 0), { handId: 'h1', cards: c('Jd') }, 1)).toMatchObject({ phase: 'success' });
  });

  it('a refusal says which: the time is up (or it was never mine to ask), or it went wrong on the way', () => {
    expect(refuseHunt(asked(), 'r1', 'conflict', 2_000)).toMatchObject({ phase: 'expired', at: 2_000 });
    expect(refuseHunt(asked(), 'r1', 'forbidden', 2_000)).toMatchObject({ phase: 'expired' });
    expect(refuseHunt(asked(), 'r1', 'internal', 2_000)).toMatchObject({ phase: 'error' });
    expect(refuseHunt(asked(), 'r1', 'rate_limited', 2_000)).toMatchObject({ phase: 'error' });
    // A refusal of some other request is not this one's.
    const h = asked();
    expect(refuseHunt(h, 'r0', 'conflict', 2_000)).toBe(h);
  });

  it('no answer in time is a failure, asked again as a new request for the same hand', () => {
    const h = asked();
    expect(huntOverdue(h, 1_000 + RABBIT_WAIT_MS - 1)).toBe(false);
    expect(huntOverdue(h, 1_000 + RABBIT_WAIT_MS)).toBe(true);
    const failed = failHunt(h, 'r1', 9_000)!;
    expect(failed).toMatchObject({ phase: 'error', handId: 'h1' });
    expect(huntOverdue(failed, 99_000)).toBe(false);
    // Only while it failed: a press while it is asked sends nothing more.
    expect(retryHunt(h, 'r2', 9_100)).toBe(h);
    const again = retryHunt(failed, 'r2', 9_100)!;
    expect(again).toMatchObject({ phase: 'requesting', reqId: 'r2', handId: 'h1', at: 9_100 });
    // The failure of the request given up is not the new one's; too late for it is said as such.
    expect(failHunt(again, 'r1', 9_200)).toBe(again);
    expect(refuseHunt(again, 'r1', 'internal', 9_200)).toBe(again);
    expect(refuseHunt(again, 'r2', 'conflict', 9_300)).toMatchObject({ phase: 'expired' });
  });

  it('the answer to a request given up is as good as the one waited for: a hand has one rabbit hunt', () => {
    const failed = failHunt(asked(), 'r1', 9_000)!;
    expect(answerHunt(failed, { handId: 'h1', cards: REST }, 9_050)).toMatchObject({ phase: 'success', cards: REST });
    const again = retryHunt(failed, 'r2', 9_100)!;
    expect(answerHunt(again, { handId: 'h1', cards: REST }, 9_150)).toMatchObject({ phase: 'success', cards: REST });
    // Once it is too late, a stray answer does not bring it back.
    const gone = refuseHunt(again, 'r2', 'conflict', 9_200)!;
    expect(answerHunt(gone, { handId: 'h1', cards: REST }, 9_300)).toBe(gone);
  });

  it('ends with its hand, whatever it showed or still waited for: the next deal starts from nothing, and a late answer finds no hunt', () => {
    const h = asked();
    // The same hand still on the table: nothing changes.
    expect(huntAt(h, 'h1')).toBe(h);
    const shown = answerHunt(asked(), { handId: 'h1', cards: REST }, 1_100)!;
    const failed = failHunt(asked(), 'r1', 3_000)!;
    const late = refuseHunt(asked(), 'r1', 'conflict', 3_000)!;
    const seen = huntSeen(shown, 1e9)!;
    // Asked and waiting, answered a moment before the deal, failed, too late, seen: the next hand (or none) ends each.
    for (const x of [h, shown, failed, late, seen]) {
      expect(huntAt(x, 'h2'), x.phase).toBeNull();
      expect(huntAt(x, null), x.phase).toBeNull();
    }
    expect(huntAt(null, 'h2')).toBeNull();
    // What the room still answers for it then is not taken: no hunt, nothing to show, nothing overdue.
    expect(answerHunt(huntAt(h, 'h2'), { handId: 'h1', cards: REST }, 4_000)).toBeNull();
    expect(refuseHunt(huntAt(h, 'h2'), 'r1', 'conflict', 4_000)).toBeNull();
    expect(failHunt(huntAt(h, 'h2'), 'r1', 4_000)).toBeNull();
    expect(huntOverdue(huntAt(h, 'h2'), 1_000 + RABBIT_WAIT_MS)).toBe(false);
  });
});

describe('which hand a press is about', () => {
  const h1 = { id: 'h1', number: 1, board: [] };
  const h2 = { id: 'h2', number: 2, board: [] };
  const failed = failHunt(startHunt('t1', h1, 'r1', 0), 'r1', 10)!;

  it('the table’s button asks for the hand on the table: once, and again only after it failed', () => {
    expect(pressHunt(null, 't1', null, 'r1', 0)).toBeNull();
    const first = pressHunt(null, 't1', h1, 'r1', 0)!;
    expect(first).toMatchObject({ handId: 'h1', reqId: 'r1', phase: 'requesting' });
    expect(pressHunt(first, 't1', h1, 'r2', 5)).toBeNull();
    expect(pressHunt(answerHunt(first, { handId: 'h1', cards: ['As', 'Kd', '7c', '2h', '9s'] }, 5), 't1', h1, 'r2', 6)).toBeNull();
    expect(pressHunt(refuseHunt(first, 'r1', 'conflict', 5), 't1', h1, 'r2', 6)).toBeNull();
    expect(pressHunt(failed, 't1', h1, 'r2', 20)).toMatchObject({ handId: 'h1', reqId: 'r2', phase: 'requesting' });
  });

  it('a press is about the hand settled now, never one before: the next hand’s button begins anew', () => {
    expect(pressHunt(huntAt(failed, 'h2'), 't1', h2, 'r2', 40)).toMatchObject({ handId: 'h2', handNumber: 2, reqId: 'r2', phase: 'requesting' });
    // (Even with the hunt of the hand before still held, its hand is not the one asked about.)
    expect(pressHunt(failed, 't1', h2, 'r2', 40)).toMatchObject({ handId: 'h2', reqId: 'r2', phase: 'requesting' });
  });

  it('an answer to the request given up on, after the hunt was asked again and refused, changes nothing', () => {
    const again = retryHunt(failed, 'r2', 20)!;
    const done = answerHunt(again, { handId: 'h1', cards: ['As', 'Kd', '7c', '2h', '9s'] }, 25)!;
    expect(done.phase).toBe('success');
    expect(refuseHunt(done, 'r2', 'conflict', 30)).toBe(done);
  });
});

describe('what a hunt shows leaves by itself, the hand still on the table', () => {
  it('its cards are up while they turn and then while they are read, never until the next deal', () => {
    expect(rabbitShowMs(2)).toBe(RABBIT_CARD_STEP_MS + RABBIT_FLIP_MS + RABBIT_READ_MS);
    expect(rabbitShowMs(5)).toBe(4 * RABBIT_CARD_STEP_MS + RABBIT_FLIP_MS + RABBIT_READ_MS);
    // (Long enough to read: never cut short by its own clock, whatever the next deal does.)
    expect(rabbitShowMs(1)).toBeGreaterThanOrEqual(RABBIT_FLIP_MS + RABBIT_READ_MS);
    const shown = answerHunt(asked(), { handId: 'h1', cards: REST }, 2_000)!;
    const until = 2_000 + rabbitShowMs(2);
    expect(huntShownUntil(shown)).toBe(until);
    expect(huntSeen(shown, until - 1)).toBe(shown);
    const seen = huntSeen(shown, until)!;
    expect(seen).toMatchObject({ handId: 'h1', phase: 'seen', cards: null, at: until });
    // Seen: nothing more is drawn or timed, a stray answer does not bring it back, and the button does not come back
    // for that hand (nothing to send); the next hand starts from nothing.
    expect(huntShownUntil(seen)).toBeNull();
    expect(huntSeen(seen, until + 10_000)).toBe(seen);
    expect(answerHunt(seen, { handId: 'h1', cards: REST }, until + 1)).toBe(seen);
    expect(pressHunt(seen, 't1', hand(), 'r2', until + 1)).toBeNull();
    expect(huntAt(seen, 'h1')).toBe(seen);
    expect(huntAt(seen, 'h2')).toBeNull();
    expect(pressHunt(huntAt(seen, 'h2'), 't1', hand('h2'), 'r3', until + 2)).toMatchObject({ handId: 'h2', phase: 'requesting' });
  });

  it('a "too late" goes after its own time; asked and waiting, a failure to ask again: on no such clock (they end with the hand)', () => {
    const late = refuseHunt(asked(), 'r1', 'conflict', 3_000)!;
    expect(huntShownUntil(late)).toBe(3_000 + RABBIT_EXPIRED_MS);
    expect(huntSeen(late, 3_000 + RABBIT_EXPIRED_MS - 1)).toBe(late);
    expect(huntSeen(late, 3_000 + RABBIT_EXPIRED_MS)).toMatchObject({ phase: 'seen' });
    expect(huntShownUntil(asked())).toBeNull();
    expect(huntShownUntil(failHunt(asked(), 'r1', 3_000))).toBeNull();
    expect(huntShownUntil(null)).toBeNull();
  });
});

describe('a hunt belongs to the seat it was asked from', () => {
  const mine = () => answerHunt(startHunt('t1', hand(), 'r1', 1_000, 3), { handId: 'h1', cards: REST }, 1_200)!;

  it('moving seats, standing up or another table ends it at once; the same seat keeps it', () => {
    expect(mine().seat).toBe(3);
    expect(huntWhere(mine(), 't1', 3)).toMatchObject({ phase: 'success', cards: REST });
    expect(huntWhere(mine(), 't1', 5)).toBeNull();
    expect(huntWhere(mine(), 't1', null)).toBeNull();
    expect(huntWhere(mine(), 't2', 3)).toBeNull();
    expect(huntWhere(null, 't1', 3)).toBeNull();
  });

  it('the table’s button records the seat it was pressed from', () => {
    expect(pressHunt(null, 't1', hand(), 'r1', 0, 4)).toMatchObject({ seat: 4, handId: 'h1' });
    // (Asked without a known seat, it is left to its hand.)
    const unknown = startHunt('t1', hand(), 'r1', 0);
    expect(unknown.seat).toBeNull();
    expect(huntWhere(unknown, 't1', 7)).toBe(unknown);
  });
});
