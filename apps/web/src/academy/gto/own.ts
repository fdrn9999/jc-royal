/**
 * Questions on the member's own finished hands: at each decision of theirs (game/strategy.ts), what arithmetic settles
 * (the equity a call needed, the size of the bet faced), and whether the course's example range opens the hand. The
 * answers are the figures the decision review shows (educationalFor), nothing worked out anew. What to do in the spot is
 * never marked: there is no solver, so no choice is called right or wrong.
 */
import type { ReplayInput } from '../../game/replay';
import { educationalFor, type Decision, type DecisionStage } from '../../game/strategy';
import type { OwnKind } from './progress';

export interface OwnQuestion {
  /** ownKey: the same question on the same hand has the same id every time. */
  id: string;
  kind: OwnKind;
  /** `value` in percent; 0 for the example range's "in" and "out". */
  options: { id: string; value: number }[];
  answer: string;
}

export const ownKey = (handId: string, action: number, kind: OwnKind) => `${handId}:${action}:${kind}`;

/** A small number from a text, the same everywhere (FNV-1a). */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * Four different percentages in rising order, the answer among them. `traps` are what the usual slips give and come
 * first; the rest are filled in around the answer. How many lie below it follows the seed, so its place tells nothing.
 */
export function percentOptions(answer: number, traps: readonly number[], seed: string, max = Infinity): number[] {
  const apart = Math.max(3, Math.round(answer * 0.12));
  const picked = [answer];
  const fits = (x: number) => Number.isInteger(x) && x > 0 && x <= max && picked.every((y) => Math.abs(x - y) >= apart);
  const side = (down: boolean) => {
    const sign = down ? -1 : 1;
    const near = traps.filter((x) => (down ? x < answer : x > answer));
    const filled = Array.from({ length: 40 }, (_, i) => answer + sign * Math.max(apart * (i + 1), Math.round(answer * 0.3 * (i + 1))));
    const close = Array.from({ length: 40 }, (_, i) => answer + sign * apart * (i + 1));
    return [...near, ...filled, ...close];
  };
  const add = (down: boolean, n: number) => {
    for (const x of side(down)) {
      if (n <= 0) break;
      if (fits(x)) {
        picked.push(x);
        n--;
      }
    }
  };
  const below = hash(seed) % 4;
  add(true, below);
  add(false, 4 - picked.length);
  add(true, 4 - picked.length);
  return picked.sort((a, b) => a - b);
}

const percents = (id: string, kind: OwnKind, answer: number, traps: number[], max?: number): OwnQuestion => ({
  id,
  kind,
  options: percentOptions(answer, traps, id, max).map((value) => ({ id: String(value), value })),
  answer: String(answer),
});

/** What can be asked about a decision, in the order it is asked; none where nothing is certain. */
export function ownQuestions(handId: string, d: Decision, bigBlind: number | null): OwnQuestion[] {
  const out: OwnQuestion[] = [];
  const id = (kind: OwnKind) => ownKey(handId, d.action, kind);
  for (const n of educationalFor(d, bigBlind)) {
    if (n.kind === 'potOdds') {
      // The usual slip: the call's share of the pot before it, the call itself left out.
      out.push(percents(id('price'), 'price', n.odds.need, [Math.round((100 * n.odds.toCall) / n.odds.pot)], 99));
    } else if (n.kind === 'betSize') {
      const share = Math.round(100 * n.share);
      // Below 1% there is no other percentage to offer.
      if (share > 0) out.push(percents(id('size'), 'size', share, [Math.round((100 * n.to) / (n.potBefore + n.to))]));
    } else if (n.kind === 'openRange') {
      out.push({ id: id('open'), kind: 'open', options: [{ id: 'in', value: 0 }, { id: 'out', value: 0 }], answer: n.inRange ? 'in' : 'out' });
    }
  }
  return out;
}

/** The hand's actions before a decision, street by street (indexes into hand.actions), blinds left out: what the member could see then. */
export function actionsBefore(hand: ReplayInput, d: Decision): { stage: DecisionStage; at: number[] }[] {
  const streets: { stage: DecisionStage; at: number[] }[] = [];
  const on = (stage: DecisionStage) => {
    const last = streets.at(-1);
    if (last?.stage === stage) return last.at;
    const at: number[] = [];
    streets.push({ stage, at });
    return at;
  };
  hand.actions.slice(0, d.action).forEach((x, i) => {
    if (!x.type.startsWith('post-')) on(x.stage as DecisionStage).push(i);
  });
  on(d.stage);
  return streets;
}
