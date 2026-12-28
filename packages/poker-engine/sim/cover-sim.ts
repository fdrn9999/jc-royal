/**
 * One stack that covers the table (docs/BOT_AI.md 11절 "덮은 스택"). The other simulations deal everybody 100 big blinds, so
 * there no chip is ever out of reach. Here a scripted player sits with five 100-big-blind bots of one level, goes all in
 * with its best hands and folds the rest, and every hand starts from the same stacks. What it has above 100 big blinds can
 * win and lose nothing, so each level's rows for a deeper stack should read like its row for 100: a big stack that is
 * called more often, and earns by it, has found bots that go by chips nobody can win from them.
 *
 *   node --import ./sim/ts.mjs sim/cover-sim.ts                                          (100 and 400 big blinds, under a minute)
 *   node --import ./sim/ts.mjs sim/cover-sim.ts --hands 3000 --stacks 100,200,400 --seed 2026 --out <file.md>
 *
 *   --top 0.06   the share of its hands it plays
 *   --to 99      raises to this many big blinds first and puts in the rest at the next chance
 *
 * Only the hands it plays are dealt: `--hands` of them a row, the same cards for every row. Each one it folds costs it its
 * blinds (a pot nobody else enters while it is the big blind is left out). For the rows "with a record" the bots have
 * watched it for 500 hands of all kinds first.
 */
import { writeFileSync } from 'node:fs';
import type { Card } from '@jc/types';
import { classCombos, classOf, NUM_CLASSES, TOTAL_COMBOS } from '../src/ai/classes';
import { percentile } from '../src/ai/ranges';
import { addCounters, BOT_LEVELS, botView, dealOrder, decideBot, emptyCounters, handCounters, HandEngine, stackedDeck, type ActionRequest, type BotLevel, type BotView, type Counters } from '../src';
import { seeded } from './rng';
import { mix, shuffled } from './table-sim';

const BB = 10;
const SEATS = 6;
const DEPTH = 100;
const WATCHED = 500;

interface Row {
  level: BotLevel;
  stack: number;
  top: number;
  to: number;
  /** What the bots have on the scripted player, by seat. */
  record?: Map<number, Counters>;
}

const plays = (hole: readonly Card[], top: number) => percentile(classOf(hole)) <= top;

const giveUp = (v: BotView): ActionRequest => ({ type: v.legal.some((o) => o.type === 'check') ? 'check' : 'fold' });

/** The scripted player: with a hand it plays, everything it has (or `to` first); without one, out as soon as it costs. */
function script(row: Row, v: BotView): ActionRequest {
  const can = (type: ActionRequest['type']) => v.legal.some((o) => o.type === type);
  if (!plays(v.hole, row.top)) return giveUp(v);
  const raise = v.legal.find((o) => o.type === 'raise');
  const to = row.to * BB;
  if (raise?.type === 'raise' && v.stage === 'preflop' && raise.min <= to && to <= raise.max) return { type: 'raise', amount: to };
  return { type: can('allin') ? 'allin' : can('call') ? 'call' : 'check' };
}

/** One hand from the given cards (two a seat from the top, then the board); the scripted player has seat 0. */
async function playHand(row: Row, id: string, button: number, cards: readonly Card[], seed: number) {
  const h = HandEngine.start({
    handId: id,
    rules: { maxSeats: SEATS, smallBlind: BB / 2, bigBlind: BB, turnMs: 20_000 },
    seats: Array.from({ length: SEATS }, (_, i) => ({ playerId: `p${i}`, seatIndex: i, stack: (i === 0 ? row.stack : DEPTH) * BB, displayName: `p${i}` })),
    buttonSeat: button,
    now: 1,
    deck: stackedDeck(
      dealOrder(SEATS, button).map((seat) => cards.slice(2 * seat, 2 * seat + 2)),
      cards.slice(2 * SEATS, 2 * SEATS + 5),
    ),
  });
  const rand = seeded(seed);
  let now = 2;
  let raised = false;
  let called = false;
  let out = false;
  while (!h.isSettled) {
    if (now > 500) throw new Error(`${id}: the hand does not end`);
    if (h.isStalled()) {
      await h.resolveStall(now++);
      continue;
    }
    const actor = h.actorId()!;
    const v = botView(h, actor, BB)!;
    // Once the scripted player has folded, the rest of the hand says nothing about it: the bots end it at once.
    const req = actor === 'p0' ? script(row, v) : out ? giveUp(v) : decideBot(row.level, v, rand, { stats: row.record });
    if (actor !== 'p0') called ||= raised && req.type !== 'fold';
    else if (req.type === 'fold') out = true;
    else raised ||= req.type === 'allin' || req.type === 'raise';
    const r = await h.act(actor, req, `i${now}`, now++);
    if (!r.ok) throw new Error(`${id}: ${actor} ${JSON.stringify(req)}: ${r.reason}`);
  }
  const rec = h.record(now, new Set());
  const counters = handCounters({
    bigBlind: BB,
    buttonSeat: button,
    seats: rec.players.map((x) => ({ seat: x.seatIndex, stack: x.stackStart })),
    actions: rec.actions.map((a) => ({ seat: a.seatIndex, stage: a.stage, type: a.type, amount: a.amount })),
    board: rec.board,
    shown: rec.players.filter((x) => x.shown).map((x) => ({ seat: x.seatIndex, hole: x.holeCards })),
    showdown: rec.players.filter((x) => x.wentToShowdown).map((x) => x.seatIndex),
  });
  return { net: rec.players.find((x) => x.seatIndex === 0)!.net / BB, raised, called, counters: counters.get(0)! };
}

async function measure(row: Row, hands: number, seed: number, known: boolean): Promise<string> {
  if (known) {
    const seen = emptyCounters();
    for (let i = 0; i < WATCHED; i++) {
      addCounters(seen, (await playHand(row, `w${i}`, i % SEATS, shuffled(seeded(mix(seed, 'watched', i))), mix(seed, 'watched', i, 'bots'))).counters);
      row.record = new Map([[0, seen]]);
    }
  }
  let sum = 0;
  let squares = 0;
  let raised = 0;
  let called = 0;
  for (let i = 0; i < hands; i++) {
    const rand = seeded(mix(seed, i));
    let cards = shuffled(rand);
    while (!plays(cards.slice(0, 2), row.top)) cards = shuffled(rand);
    const r = await playHand(row, `h${i}`, i % SEATS, cards, mix(seed, i, 'bots'));
    sum += r.net;
    squares += r.net ** 2;
    if (r.raised) raised++;
    if (r.raised && r.called) called++;
  }
  let share = 0;
  for (let id = 0; id < NUM_CLASSES; id++) if (percentile(id) <= row.top) share += classCombos(id) / TOTAL_COMBOS;
  const mean = sum / hands;
  const half = 1.96 * Math.sqrt((squares / hands - mean ** 2) / hands);
  const folded = (1 - share) * (1.5 / SEATS);
  return `| ${row.level} | ${known ? 'yes' : 'no'} | ${row.stack} | ${((called / raised) * 100).toFixed(1)}% | ${mean.toFixed(2)} ± ${half.toFixed(2)} | ${(100 * (share * mean - folded)).toFixed(1)} ± ${(100 * share * half).toFixed(1)} |`;
}

const argv = process.argv.slice(2);
const arg = (k: string, d: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : d;
};
const hands = Number(arg('hands', '400'));
const top = Number(arg('top', '0.06'));
const to = Number(arg('to', '0'));
const seed = Number(arg('seed', '7'));
const t0 = performance.now();
const lines = [
  `${hands} hands a row, the best ${top * 100}%, ${to ? `to ${to} big blinds first` : 'all in'}, seed ${seed}; ± is the 95% interval`,
  '',
  '| level | record | stack | called | BB a hand played | BB/100 |',
  '|---|---|---:|---:|---:|---:|',
];
for (const line of lines) console.log(line);
for (const level of BOT_LEVELS) {
  for (const known of [false, true]) {
    for (const stack of arg('stacks', '100,400').split(',').map(Number)) {
      lines.push(await measure({ level, stack, top, to }, hands, seed, known));
      console.log(lines.at(-1));
    }
  }
}
if (arg('out', '')) writeFileSync(arg('out', ''), `${lines.join('\n')}\n`);
console.log(`${((performance.now() - t0) / 1000).toFixed(1)} s`);
