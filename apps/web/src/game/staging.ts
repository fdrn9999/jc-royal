/**
 * How one batch of server cues plays out on the table. A batch arrives with the state it ends in, already final; this
 * plans the few seconds the scene takes to get there: a bet lands in front of its seat before it counts, street bets
 * slide into the pot with their real amounts, board cards turn one after another (an all-in run-out street by street,
 * the hands face up first), the showdown comes before the result, and each winner gets one payout of all they won
 * (their payout cues added up), side pots first. Chips nobody called go straight back from in front of their seat,
 * before a run-out, never through the pot as a win. Pure: no clock, no DOM. The amounts shown are only ever ones the state
 * passed through, no chip is ever shown in two places at once, and a batch whose amounts do not add up to its final
 * state is not staged at all (the scene shows the server state at once).
 */
import type { TableLayerId, TableSoundId } from '@jc/audio';
import { SCENE_MS, type ActionType, type ShowdownMode, type TableCue, type TableView } from '@jc/types';
import { victoryOf } from './victory';

/** A cue as the scene receives it (useTableSocket's CueEvent, without the state each one carries). */
export interface StageCue {
  id: number;
  cue: TableCue;
}

/**
 * Chips on the move: a bet from the seat to its spot, street bets from their spot to the pot, a payout from the pot to
 * its winner, chips nobody called from their spot back to the seat.
 */
export interface Flight {
  id: number;
  kind: 'bet' | 'sweep' | 'payout' | 'return';
  seat: number;
  amount: number;
  /** Start and duration, in ms from the start of the plan. */
  at: number;
  dur: number;
}

/** A value over time: [from ms, value] steps, in order, the first one at 0. */
type Track = [number, number][];

/**
 * A sound of a plan, at `at` ms: `scale` its volume (1 when absent). `owner` names the voice, which a later entry with
 * `stop` ends (a run-out's ticker, from its river's switch until the card turns). `once` plays it once per hand at the
 * table, whichever batch or path gets there first (the hand's start, the showdown, the pot paid out, the win). `id` is
 * one of the table's recordings, or a layer under them (TableLayerId: the check's knocks, chips landing), which never
 * has an owner, a stop or a once. `lag`: that much of `at` (ms) comes after its moment and is kept whole when the plan
 * is squeezed into its budget (a check's word after its knocks, whose own spacing never squeezes).
 */
export interface PlanSound {
  at: number;
  id: TableSoundId | TableLayerId;
  scale?: number;
  owner?: string;
  stop?: boolean;
  once?: string;
  lag?: number;
}

export interface Plan {
  hand: string;
  /** The state the plan ends in (sig): a state for the same hand that no cue explains ends the plan. */
  final: string;
  /** When everything has landed; the scene shows the server state from then on. */
  end: number;
  flights: Flight[];
  sounds: PlanSound[];
  /** Per seat index, the bet in front of the seat. */
  bets: Record<number, Track>;
  /** The chips gathered in the middle, when staged. */
  pot: Track | null;
  /** Board cards from index `from` turn at `at[i - from]`. */
  board: { from: number; at: number[] } | null;
  /** Other players' showdown cards stay face down until then; winners, hand names and best fives until `result`. */
  reveal: number;
  result: number;
  /**
   * Per seat paid, the stack before its chips land; `stack` is the final one it must still match. `back`: chips handed
   * back land at `at` (before a payout).
   */
  stacks: Record<number, { before: number; until: number; stack: number; back?: { at: number; amount: number } }>;
  /** Per seat index the plan moves chips at, who sits there (occupant): a seat left or taken since ends the plan. */
  who: Record<number, string>;
  /**
   * The showdown's own scene, only when the server said the hand went to one (its `showdown` cue; never a pot won by a
   * fold): the table goes grey at `dim`, the title shows from `title` until the hands turn (`reveal`), the result shows
   * (`result`), the chips are paid from `settle`, and the colour comes back from `restore` to the plan's end.
   */
  cine: { dim: number; title: number; settle: number; restore: number } | null;
}

/**
 * Where a showdown's scene stands: the table going grey, its title, the hands face up (an all-in's board runs out
 * here), the winning cards marked, the chips paid, the colour coming back. Absent (null): no showdown is staged.
 */
export type CinePhase = 'dimming' | 'title' | 'reveal' | 'highlight' | 'settlement' | 'restore';

/** What the scene shows at a moment of a plan (absent fields: the server state's). */
export interface Staged {
  bets: Record<number, number>;
  pot: number | null;
  board: number | null;
  reveal: boolean;
  result: boolean;
  stacks: Record<number, number>;
  cine: CinePhase | null;
}

const BET = 260; // a bet from the seat to its spot
const CHECK = 160; // a check or a fold, before what follows
const GAP = 90; // between steps
const SWEEP = 300; // street bets into the pot
const CARD = 100; // between the cards of one street
const STREET = 650; // between the streets of a run-out
const RIVER = 450; // a run-out's last card waits that much longer
const READ = 550; // the hands face up before the result
const HOLD = 250; // the result before the chips move
const PAY = 400; // a payout to its winner
const PAY_GAP = 130; // between payouts
const BACK = 280; // chips nobody called, back to their seat
const DIM = 180; // a showdown: the table goes grey
const TITLE = 570; // its title, until the hands turn
const RESTORE = 320; // the colour comes back
// Sounds. A street's switch sounds that long before its cards turn (the river's longer), unless the step before is
// still under way: the cards never wait for it.
const SWITCH = 300;
const RIVER_SWITCH = 500;
const SHUFFLE = 800; // a new hand: the cards' sound that long after the shuffle's
const RIVER_CARD = 1.2; // the river's card, louder
const TICKER = 0.6; // a run-out's river, ticking until the card turns
const BET_CHIPS = 0.5; // chips on the table (a call, bet or raise, chips handed back), quieter than the action
// The layers under the recordings (the engine's own voices, at their own volumes times these). A check knocks on the felt
// with its sound; chips clink as they land: a bet at its spot, chips handed back at their seat, a payout at its
// winner (each a little under the rest), a street's bets in the pot once, whoever they came from.
// A check is the table's two knocks (the engine's own `check`, as the table sounded before its recordings: two short
// knocks 110 ms apart, over by ~150 ms) and then its word. action_check.mp3 is silent for its first ~75 ms, so the word
// starting CHECK_VOICE_AFTER after the knocks is first heard just after they end: laid over the word (as they were),
// the second knock fell on its loudest syllable and was lost. The engine's knocks are quiet (~-43 dBFS RMS) beside the
// recordings (~-13 dBFS in the word): KNOCK lifts them to ~10 dB under the word, heard next to it as the table heard
// them before the recordings came.
const KNOCK_AFTER = 0;
export const CHECK_VOICE_AFTER = 100;
export const KNOCK = 10;
const LAND_BET = 0.8;
const LAND_SWEEP = 1;
const LAND_BACK = 0.8;
const LAND_PAY = 0.8;
/** At most that many payouts clink as they land (the first ones): a pot split many ways is not a run of clinks. */
const LAND_PAYS = 4;
/** The run-out's ticker voice: its own, never the action timer's. */
export const RUNOUT_TICKER = 'runout';
/**
 * Everything is over well before the next hand: the room deals it a fixed time after the result, which for a showdown
 * is its scene's budget and then the time its result is held (packages/types pace.ts, the room's and the scene's both).
 */
export const BUDGET = SCENE_MS.plain;
/** A showdown takes a little longer (its title, the colour coming back). */
export const SHOWDOWN_BUDGET = SCENE_MS.showdown;
/** An all-in run-out, street by street, longer still. */
export const RUNOUT_BUDGET = SCENE_MS.runout;
/** More cues than that at once (a reconnect, a tab that slept): the scene jumps to the state. */
export const MAX_CUES = 30;

/** The cues that move chips or cards. A seat taken or left is not one of them: it ends a plan only at a seat the plan moves chips at. */
export const STAGED_KINDS: ReadonlySet<TableCue['kind']> = new Set(['handStart', 'deal', 'action', 'returned', 'street', 'showdown', 'payout', 'handEnd']);

/** Each of the six actions' own sound (a bet and a raise sound different); anything else has none. */
export const ACTION_SOUND: Readonly<Record<ActionType, TableSoundId>> = {
  fold: 'action_fold',
  check: 'action_check',
  call: 'action_call',
  bet: 'action_bet',
  raise: 'action_raise',
  allin: 'action_allin',
};
/** Chips that follow an action into its bet, that long after the action's sound. An all-in has its own, never also a call's or a raise's. */
const ACTION_CHIPS: Partial<Record<ActionType, { id: TableSoundId; after: number; scale: number }>> = {
  call: { id: 'chip', after: 150, scale: BET_CHIPS },
  bet: { id: 'chip', after: 150, scale: BET_CHIPS },
  raise: { id: 'chip', after: 150, scale: BET_CHIPS },
  allin: { id: 'chip_allin', after: 200, scale: 1 },
};
/**
 * An all-in after another of the same batch (a shove and the calls a pre-action makes at once) comes that long (ms, as
 * heard: kept when the plan is squeezed) after it: each one's ALL-IN (0.74 s) and chips (0.97 s) then play whole in
 * the voices the table's mixer gives them (table-sfx.ts: two and three), instead of the next one cutting them short.
 */
export const ALLIN_ROOM = 370;

/**
 * An action's sounds from `at`: the action's own (first), a check's knocks on the felt just before its word, then its
 * chips when it put any in. None for a type the six do not include. (The chips landing at the bet's spot are its
 * flight's: `landed`.)
 */
export function actionSounds(type: string, amount: number, at: number): PlanSound[] {
  if (!Object.prototype.hasOwnProperty.call(ACTION_SOUND, type)) return [];
  const check = type === 'check';
  const out: PlanSound[] = [check ? { at: at + CHECK_VOICE_AFTER, id: 'action_check', lag: CHECK_VOICE_AFTER } : { at, id: ACTION_SOUND[type as ActionType] }];
  if (check) out.push({ at: at + KNOCK_AFTER, id: 'legacy_check', scale: KNOCK });
  const chips = amount > 0 ? ACTION_CHIPS[type as ActionType] : undefined;
  if (chips) out.push({ at: at + chips.after, id: chips.id, scale: chips.scale });
  return out;
}

/** Chips clinking as `f` lands (a bet at its spot, a street's bets in the pot, chips back at their seat, a payout). */
function landed(f: Flight, scale: number): PlanSound {
  return { at: f.at + f.dur, id: 'legacy_chip', scale };
}

/** A settled hand's win, once per hand: win_awesome for a big pot (victory.ts), never both. */
export function winSound(v: TableView, at: number): PlanSound {
  return { at, id: victoryOf(v) === 'big' ? 'win_awesome' : 'win', once: 'win' };
}

/** Identifies where a state's hand stands: a plan ends when the hand moves on without it. */
export function sig(v: TableView): string {
  const h = v.hand;
  return h ? `${h.id}:${h.seq}:${h.stage}:${h.board.length}` : '-';
}

/** Who sits at a seat: '' when empty, the same key for the same player. */
function occupant(x: TableView['seats'][number] | undefined): string {
  return !x || x.state === 'empty' ? '' : (x.userId ?? x.nickname ?? '*');
}

/**
 * `v` as a plan under way shows it: a seat its player left since the plan was made for `planned` (out of chips, or
 * leaving after the hand: the room stands them up a moment after the result) stays as the plan found it, so the
 * hand's end plays out with everyone who was in it. Only for the plan's own hand, and only a seat left empty: one
 * someone else took is theirs. `v` itself when nobody left.
 */
export function holdSeats(planned: TableView, v: TableView, dealtInOnly = false): TableView {
  if (!planned.hand || planned.hand.id !== v.hand?.id) return v;
  let held = false;
  const seats = v.seats.map((x) => {
    const was = planned.seats.find((y) => y.seatIndex === x.seatIndex);
    if (x.state !== 'empty' || !was || was.state === 'empty') return x;
    // (Kept for the whole time the result shows: only a player the hand was dealt to, not one who sat it out.)
    if (dealtInOnly && was.state !== 'active' && was.state !== 'folded' && was.state !== 'allin') return x;
    held = true;
    return was;
  });
  return held ? { ...v, seats } : v;
}

/** The chips in the middle that are not in front of a seat (none once settled: they have been paid). */
export function collected(v: TableView): number {
  const h = v.hand;
  return h && h.stage !== 'settled' ? h.potTotal - v.seats.reduce((a, x) => a + x.streetBet, 0) : 0;
}

/**
 * Plans `cues`, which took the table from `prev` to `next`; null when they are not to be staged (the state shows at once).
 * The plan is the same for every viewer (`_mySeat` no longer changes it: the win sounds for the whole table).
 */
export function plan(prev: TableView | null, cues: StageCue[], next: TableView, _mySeat: number | null, mode: ShowdownMode = 'cinematic'): Plan | null {
  const h = next.hand;
  const ph = prev?.hand;
  const staged = cues.filter((c) => STAGED_KINDS.has(c.cue.kind));
  if (!h || !staged.length || staged.length > MAX_CUES) return null;
  if (staged.some((c) => c.cue.kind === 'handStart')) return dealPlan(next, staged);
  if (!ph || ph.id !== h.id || ph.stage === 'settled') return null;

  const settled = h.stage === 'settled';
  const flights: Flight[] = [];
  const sounds: Plan['sounds'] = [];
  const bets: Record<number, Track> = {};
  const running = new Map<number, number>();
  for (const x of prev.seats) if (x.streetBet > 0) running.set(x.seatIndex, x.streetBet);
  const setBet = (seat: number, at: number, v: number) => (bets[seat] ??= [[0, prev.seats.find((x) => x.seatIndex === seat)?.streetBet ?? 0]]).push([at, v]);
  let pot = collected(prev);
  const potT: Track = [[0, pot]];
  const boardAt: number[] = [];
  const runout = staged.some((c) => c.cue.kind === 'showdown') && staged.some((c) => c.cue.kind === 'street');
  const payouts: { seat: number; amount: number }[] = [];
  const back = new Map<number, { at: number; amount: number }>();
  let t = 0;
  // Where the step before ends (an action, chips handed back, the hands turning, a street's cards): a street's switch
  // sounds from there at the earliest.
  let free = 0;
  let reveal = 0;
  let cine: Plan['cine'] = null;
  let fid = 0;
  // The batch's all-ins: when the last began, and where the ones after another end (that much of the plan is not squeezed).
  let allIns = 0;
  let lastAllIn = 0;
  let burst = 0;

  const sweep = () => {
    const moving = [...running].filter(([, v]) => v > 0);
    if (!moving.length) return;
    t += GAP;
    for (const [seat, amount] of moving) {
      flights.push({ id: ++fid, kind: 'sweep', seat, amount, at: t, dur: SWEEP });
      setBet(seat, t, 0);
      pot += amount;
    }
    // One clink as they land in the pot together, however many seats they came from.
    sounds.push(landed(flights.at(-1)!, LAND_SWEEP));
    running.clear();
    t += SWEEP;
    potT.push([t, pot]);
  };
  const showHands = () => {
    if (reveal) return;
    t += GAP;
    // Only ever reached with the server's showdown cue in the batch: the table goes grey, the title, then the hands.
    // (The standard scene has neither: the hands turn at once.)
    if (mode === 'cinematic') {
      cine = { dim: t, title: t + DIM, settle: 0, restore: 0 };
      sounds.push({ at: cine.title, id: 'showdown', once: 'showdown' });
      t += DIM + TITLE;
    } else sounds.push({ at: t, id: 'showdown', once: 'showdown' });
    reveal = t;
    free = t;
    t += READ;
  };

  for (const { cue: c } of staged) {
    if (c.kind === 'action') {
      const allIn = c.type === 'allin';
      if (allIn) {
        if (allIns++) t = Math.max(t, lastAllIn + ALLIN_ROOM);
        lastAllIn = t;
      }
      sounds.push(...actionSounds(c.type, c.amount, t));
      if (c.amount > 0) {
        const v = (running.get(c.seatIndex) ?? 0) + c.amount;
        running.set(c.seatIndex, v);
        flights.push({ id: ++fid, kind: 'bet', seat: c.seatIndex, amount: c.amount, at: t, dur: BET });
        sounds.push(landed(flights.at(-1)!, LAND_BET));
        t += BET;
        setBet(c.seatIndex, t, v);
      } else t += CHECK;
      if (allIn && allIns > 1) burst = t;
      free = t;
    } else if (c.kind === 'returned') {
      // Chips nobody called are still in front of the seat that bet them (the hand ended on that street): they go back
      // from there, and only the rest goes to the pot. Anywhere else, the batch does not add up.
      const v = running.get(c.seatIndex) ?? 0;
      if (c.amount <= 0 || v < c.amount || back.has(c.seatIndex)) return null;
      t += GAP;
      flights.push({ id: ++fid, kind: 'return', seat: c.seatIndex, amount: c.amount, at: t, dur: BACK });
      sounds.push(landed(flights.at(-1)!, LAND_BACK));
      running.set(c.seatIndex, v - c.amount);
      setBet(c.seatIndex, t, v - c.amount);
      t += BACK;
      back.set(c.seatIndex, { at: t, amount: c.amount });
      sounds.push({ at: t, id: 'chip', scale: BET_CHIPS });
      free = t;
    } else if (c.kind === 'street') {
      sweep();
      if (runout) showHands();
      t += GAP;
      const river = c.stage === 'river';
      // The last card of a run-out is the one everybody waits for.
      if (runout && river && mode === 'cinematic') t += RIVER;
      // The street's switch, then one sound for its cards as they turn (however many); a run-out's river ticks in
      // between, stopped as its card turns.
      const sw = Math.min(t, Math.max(free, t - (river ? RIVER_SWITCH : SWITCH)));
      sounds.push({ at: sw, id: 'switch' });
      if (runout && river && t > sw) sounds.push({ at: sw, id: 'ticker', scale: TICKER, owner: RUNOUT_TICKER }, { at: t, id: 'ticker', owner: RUNOUT_TICKER, stop: true });
      sounds.push(river ? { at: t, id: 'card_distribute', scale: RIVER_CARD } : { at: t, id: 'card_distribute' });
      c.cards.forEach((_, i) => boardAt.push(t + i * CARD));
      free = t + (c.cards.length - 1) * CARD;
      t += runout ? STREET : (c.cards.length - 1) * CARD;
    } else if (c.kind === 'showdown') {
      sweep();
      showHands();
    } else if (c.kind === 'payout') {
      // One payout per winner: a winner of several pots gets all of it at once, and its stack waits for all of it.
      const same = payouts.find((x) => x.seat === c.seatIndex);
      if (same) same.amount += c.amount;
      else payouts.push({ seat: c.seatIndex, amount: c.amount });
    }
  }

  let result = 0;
  const stacks: Plan['stacks'] = {};
  if (settled) {
    sweep();
    result = t + GAP;
    t = result + HOLD;
    // Side pots first, the main pot last; split pots one winner after another.
    const potsOf = new Map((h.result?.winners ?? []).map((w) => [w.seatIndex, w.potIds]));
    const rank = (seat: number) => Math.max(0, ...(potsOf.get(seat) ?? []).map((id) => (id.startsWith('pot-side-') ? 1 + Number(id.slice(9)) || 1 : 0)));
    payouts.sort((a, b) => rank(b.seat) - rank(a.seat) || a.seat - b.seat);
    payouts.forEach((p, k) => {
      const at = t + k * PAY_GAP;
      flights.push({ id: ++fid, kind: 'payout', seat: p.seat, amount: p.amount, at, dur: PAY });
      if (k < LAND_PAYS) sounds.push(landed(flights.at(-1)!, LAND_PAY));
      pot -= p.amount;
      potT.push([at, pot]);
      const stack = next.seats.find((x) => x.seatIndex === p.seat)?.stack ?? 0;
      stacks[p.seat] = { before: (stacks[p.seat]?.before ?? stack) - p.amount, until: at + PAY, stack };
    });
    if (payouts.length) {
      // The pot paid out sounds once, as its first chips leave it; the win once, for everyone at the table, as the pot
      // empties and the result's banner shows (TableScene: from the last payout's start).
      sounds.push({ at: t, id: 'chip_drop', once: 'chip_drop' });
      sounds.push(winSound(next, t + (payouts.length - 1) * PAY_GAP));
      t += (payouts.length - 1) * PAY_GAP + PAY;
    }
  }
  if (cine) {
    const c: NonNullable<Plan['cine']> = cine;
    cine = { ...c, settle: settled ? result + HOLD : t, restore: t };
    t += RESTORE;
  }
  // A seat handed chips back waits for them too: before them it shows what it had left (and before its payout, also
  // what it got back).
  for (const [seat, b] of back) {
    const stack = next.seats.find((x) => x.seatIndex === seat)?.stack ?? 0;
    const s = stacks[seat];
    stacks[seat] = s ? { ...s, before: s.before - b.amount, back: b } : { before: stack - b.amount, until: b.at, stack };
  }

  // Only what adds up is staged: the bets and the pot must end where the state is, the board must grow into its cards.
  // A settled hand always pays someone, and its stacks already hold the pot: without its payouts (the Academy holding
  // the result back for a question) a pot left in the middle would show those chips twice, so the state shows at once.
  if (settled ? !payouts.length || pot !== 0 || Object.values(stacks).some((s) => s.before < 0) : pot !== collected(next)) return null;
  if (!settled && next.seats.some((x) => (running.get(x.seatIndex) ?? 0) !== x.streetBet)) return null;
  const board = boardAt.length && ph.board.length + boardAt.length === h.board.length ? { from: ph.board.length, at: boardAt } : null;
  if (boardAt.length && !board) return null;

  // Chips move only between the same players: a seat its player left, or someone else took, within the batch itself
  // would send them to whoever sits there now, so the state shows at once.
  const who: Plan['who'] = {};
  for (const seat of [...flights.map((f) => f.seat), ...Object.keys(bets).map(Number), ...Object.keys(stacks).map(Number)]) {
    who[seat] = occupant(next.seats.find((x) => x.seatIndex === seat));
    if (who[seat] !== occupant(prev.seats.find((x) => x.seatIndex === seat))) return null;
  }
  const p: Plan = { hand: h.id, final: sig(next), end: t + 60, flights, sounds, bets, pot: potT.length > 1 ? potT : null, board, reveal, result, stacks, who, cine };
  const budget = !reveal ? BUDGET : runout ? RUNOUT_BUDGET : SHOWDOWN_BUDGET;
  return p.end > budget ? scale(p, budget, burst) : p;
}

/**
 * A new hand: its cards go round from the seat after the button, one card each and then the second. It sounds its
 * start, the shuffle, and the cards once (not per card, nor per round), SHUFFLE after the shuffle.
 */
function dealPlan(next: TableView, cues: StageCue[]): Plan {
  const h = next.hand!;
  const order = dealOrder(next);
  const step = dealStep(order.length);
  const sounds: Plan['sounds'] = [{ at: 0, id: 'game_start', once: 'start' }];
  if (cues.some((c) => c.cue.kind === 'deal') && order.length) sounds.push({ at: 0, id: 'card_shuffle' }, { at: SHUFFLE, id: 'card_distribute' });
  return { hand: h.id, final: sig(next), end: order.length * 2 * step, flights: [], sounds, bets: {}, pot: null, board: null, reveal: 0, result: 0, stacks: {}, who: {}, cine: null };
}

function dealOrder(v: TableView): number[] {
  const h = v.hand;
  if (!h) return [];
  const n = v.seats.length;
  const dealt = v.seats.filter((x) => x.hasCards || !!x.holeCards?.length).map((x) => x.seatIndex);
  return dealt.sort((a, b) => ((a - h.buttonSeat - 1 + n) % n) - ((b - h.buttonSeat - 1 + n) % n));
}

/** Between two cards of a deal: a short table deals slower than a full one, the whole deal under a second. */
function dealStep(seats: number) {
  return Math.round(Math.min(90, Math.max(45, 900 / Math.max(1, seats * 2))));
}

/** Per seat index, when each of its two cards arrives (ms from the start of the hand). */
export function dealDelays(v: TableView): Record<number, [number, number]> {
  const order = dealOrder(v);
  const step = dealStep(order.length);
  const out: Record<number, [number, number]> = {};
  order.forEach((seat, k) => (out[seat] = [k * step, (order.length + k) * step]));
  return out;
}

/**
 * `p` squeezed to end at `budget`. Its first `keep` ms (all-ins one after another, ALLIN_ROOM apart) stay as they are,
 * however many: each of them is what a player did, heard whole (squeezed closer, the mixer cuts the one before short),
 * and the rest takes what is left. The most a batch holds (nine seats: 8 × ALLIN_ROOM + BET) is well inside the
 * shortest budget a run of all-ins gets (SHOWDOWN_BUDGET); a `keep` the budget could not hold squeezes it all alike.
 */
function scale(p: Plan, budget: number, keep = 0): Plan {
  const k = keep > 0 && keep < budget ? keep : 0;
  const f = (budget - k) / (p.end - k);
  const s = (x: number) => Math.round(x <= k ? x : k + (x - k) * f);
  const track = (tr: Track): Track => tr.map(([at, v]) => [s(at), v]);
  return {
    ...p,
    end: s(p.end),
    // A flight lands exactly when what it carries counts (a bet, the pot, a stack), never a millisecond apart.
    flights: p.flights.map((x) => ({ ...x, at: s(x.at), dur: s(x.at + x.dur) - s(x.at) })),
    sounds: p.sounds.map((x) => ({ ...x, at: x.lag ? s(x.at - x.lag) + x.lag : s(x.at) })),
    bets: Object.fromEntries(Object.entries(p.bets).map(([k, tr]) => [k, track(tr)])),
    pot: p.pot && track(p.pot),
    board: p.board && { from: p.board.from, at: p.board.at.map(s) },
    reveal: s(p.reveal),
    result: s(p.result),
    cine: p.cine && { dim: s(p.cine.dim), title: s(p.cine.title), settle: s(p.cine.settle), restore: s(p.cine.restore) },
    stacks: Object.fromEntries(Object.entries(p.stacks).map(([k, x]) => [k, { ...x, until: s(x.until), ...(x.back ? { back: { ...x.back, at: s(x.back.at) } } : {}) }])),
  };
}

function at(tr: Track, t: number): number {
  let v = tr[0]![1];
  for (const [from, x] of tr) if (from <= t) v = x;
  return v;
}

/** The scene at `t` ms into `p`, over the server state `v` (null once the plan is over or no longer applies). */
export function stagedAt(p: Plan | null, t: number, v: TableView): Staged | null {
  if (!p || t >= p.end || v.hand?.id !== p.hand) return null;
  // Chips on their way to a seat its player left, or someone else took: the scene shows the state at once.
  for (const [k, w] of Object.entries(p.who)) if (occupant(v.seats.find((x) => x.seatIndex === +k)) !== w) return null;
  const bets: Record<number, number> = {};
  for (const [k, tr] of Object.entries(p.bets)) bets[+k] = at(tr, t);
  const stacks: Record<number, number> = {};
  // A stack held back only while it is still the one the payout made (a top-up since shows at once).
  for (const [k, x] of Object.entries(p.stacks)) {
    if (t < x.until && v.seats.find((s) => s.seatIndex === +k)?.stack === x.stack) stacks[+k] = x.before + (x.back && t >= x.back.at ? x.back.amount : 0);
  }
  const board = p.board ? p.board.from + p.board.at.filter((a) => a <= t).length : null;
  return { bets, pot: p.pot && at(p.pot, t), board, reveal: t >= p.reveal, result: t >= p.result, stacks, cine: cineAt(p, t) };
}

/** Where the showdown's scene stands at `t` (null: none staged, or not begun). A hand not settled has no result to mark. */
function cineAt(p: Plan, t: number): CinePhase | null {
  const c = p.cine;
  if (!c || t < c.dim) return null;
  if (t < c.title) return 'dimming';
  if (t < p.reveal) return 'title';
  if (t >= c.restore) return 'restore';
  if (!p.result || t < p.result) return 'reveal';
  return t < c.settle ? 'highlight' : 'settlement';
}

/** The moments a plan's scene changes, after `t` (for the timers that redraw it). */
export function boundaries(p: Plan): number[] {
  const out = new Set<number>([p.end, p.reveal, p.result]);
  if (p.cine) for (const a of [p.cine.dim, p.cine.title, p.cine.settle, p.cine.restore]) out.add(a);
  for (const tr of Object.values(p.bets)) for (const [a] of tr) out.add(a);
  for (const [a] of p.pot ?? []) out.add(a);
  for (const a of p.board?.at ?? []) out.add(a);
  for (const x of Object.values(p.stacks)) {
    out.add(x.until);
    if (x.back) out.add(x.back.at);
  }
  return [...out].filter((a) => a > 0).sort((a, b) => a - b);
}

/**
 * Sounds for cues that are not staged (reduced motion, the fast setting's result, a batch that did not add up): the
 * two moments that matter most, at once, as the state shows at once (with it a hand's result). A moment is its sound
 * with its layers (a check: its sound and its knocks), which come and go with it; a call's, bet's or raise's chips stay
 * out. The all-ins are one moment, each of them heard with its own chips (never without them), ALLIN_ROOM apart as in a
 * plan. `v`: the state they brought.
 * An all-in that ends the hand at once (its run-out, its showdown) is heard with the win, ahead of the showdown's stinger.
 */
const PRIORITY: TableSoundId[] = ['win_awesome', 'win', 'action_allin', 'showdown', 'action_raise', 'action_bet', 'action_call', 'game_start', 'card_distribute', 'action_check', 'action_fold', 'chip'];
export function quickSounds(cues: StageCue[], v: TableView): PlanSound[] {
  // Per moment, by its own sound (the first): that sound and its layers, the first time it comes.
  const ids = new Map<TableSoundId | TableLayerId, PlanSound[]>();
  // (Each at once, its own sounds where they fall in it: a check's word after its knocks.)
  const add = (...xs: PlanSound[]) => void (xs.length && !ids.has(xs[0]!.id) && ids.set(xs[0]!.id, xs));
  let allIns = 0;
  for (const { cue: c } of cues) {
    if (c.kind === 'handStart') add({ at: 0, id: 'game_start', once: 'start' });
    else if (c.kind === 'deal' || c.kind === 'street') add({ at: 0, id: 'card_distribute' });
    else if (c.kind === 'action' && c.type === 'allin') ids.set('action_allin', [...(ids.get('action_allin') ?? []), ...actionSounds(c.type, c.amount, allIns++ * ALLIN_ROOM)]);
    else if (c.kind === 'action') add(...actionSounds(c.type, 0, 0));
    else if (c.kind === 'returned') add({ at: 0, id: 'chip', scale: BET_CHIPS });
    else if (c.kind === 'showdown') add({ at: 0, id: 'showdown', once: 'showdown' });
    else if (c.kind === 'payout' && v.hand?.stage === 'settled') add(winSound(v, 0));
  }
  return PRIORITY.filter((id) => ids.has(id))
    .slice(0, 2)
    .flatMap((id) => ids.get(id)!);
}
