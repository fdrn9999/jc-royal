import { expect, type Page } from '@playwright/test';
import { setRange } from './helpers';

/** One phase of a showdown's scene as the page drew it: who was lit, who was marked a winner, which cards showed. */
export interface Snap {
  phase: string;
  seats: Record<string, { sd: string | null; winner: boolean; cards: string[]; lit: string[] }>;
  board: string[];
  boardLit: string[];
  title: boolean;
}
/**
 * The filters the page had set a moment into a phase, the title's as it went up (`now`: the phase it was in when they
 * were read).
 */
export interface Styles {
  phase: string;
  now: string | null;
  felt: string;
  board: string;
  pot: string;
  header: string;
  seats: Record<string, { sd: string | null; cards: string | null; plate: string; winner: boolean }>;
  title: { pointer: string; font: string; inside: boolean } | null;
}
interface Watched {
  phases: (string | null)[];
  /** When the page drew each of `phases` (its performance.now()). */
  at: number[];
  /** Every time the page was held up: from its last beat to the next, when 100 ms or more apart (they are 50 ms apart). */
  held: [number, number][];
  snaps: Snap[];
  styles: Styles[];
  titles: number;
}

/**
 * Records the showdown's scene in the page (an init script): every change of the table's data-showdown and when, what
 * the table showed at that change, the title each time it is drawn, the filters each layer was set to, and every time
 * the page was held up (given no time to run: a loaded runner).
 */
export function watchShowdown() {
  const w: Watched = { phases: [], at: [], held: [], snaps: [], styles: [], titles: 0 };
  let beat = performance.now();
  const tick = () => {
    const now = performance.now();
    if (now - beat >= 100) w.held.push([beat, now]);
    beat = now;
    setTimeout(tick, 50);
  };
  setTimeout(tick, 50);
  (window as unknown as { __sd: Watched }).__sd = w;
  const seats = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid=table] [data-testid^="seat-"][data-state]')).filter((el) => /^seat-\d+$/.test(el.dataset.testid!));
  const cards = (root: Element, sel = '.jc-card[data-card]') => Array.from(root.querySelectorAll(sel)).map((c) => c.getAttribute('data-card')!);
  const snap = (phase: string) => {
    const board = document.querySelector('[data-testid=board]')!;
    const s: Snap = { phase, seats: {}, board: cards(board), boardLit: cards(board, '.jc-card.highlight[data-card]'), title: !!document.querySelector('[data-testid=showdown-title]') };
    for (const el of seats()) {
      s.seats[el.dataset.testid!.slice(5)] = { sd: el.getAttribute('data-sd'), winner: !!el.querySelector('.jc-sd-plate.jc-winner'), cards: cards(el), lit: cards(el, '.jc-card.highlight[data-card]') };
    }
    w.snaps.push(s);
  };
  const styles = (phase: string) => {
    const table = document.querySelector<HTMLElement>('[data-testid=table]');
    if (!table) return;
    // A layer's filter, or where its transition is going: a transition moves only as the page draws, so a page held up
    // across a change (a loaded runner) still has the filter from before it, however long after the change it is read.
    const f = (el: Element | null) => {
      if (!el) return 'missing';
      const run = el.getAnimations().find((a) => a instanceof CSSTransition && a.transitionProperty === 'filter');
      const to = (run?.effect as KeyframeEffect | null | undefined)?.getKeyframes().at(-1)?.filter;
      return typeof to === 'string' ? to : getComputedStyle(el).filter;
    };
    const title = document.querySelector<HTMLElement>('[data-testid=showdown-title]');
    const box = title?.getBoundingClientRect();
    const out: Styles = {
      phase,
      now: table.getAttribute('data-showdown'),
      felt: f(table.querySelector('.jc-sd-dim')),
      board: f(table.querySelector('[data-testid=board]')),
      pot: f(table.querySelector('[data-testid=pot]')),
      header: f(document.querySelector('.jc-sd-ui')),
      seats: {},
      title: title && box ? { pointer: getComputedStyle(title).pointerEvents, font: getComputedStyle(title).fontFamily, inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight } : null,
    };
    for (const el of seats()) {
      const held = el.querySelector('.jc-sd-cards');
      out.seats[el.dataset.testid!.slice(5)] = { sd: el.getAttribute('data-sd'), cards: held ? f(held) : null, plate: f(el.querySelector('.jc-sd-plate')), winner: !!el.querySelector('.jc-sd-plate.jc-winner') };
    }
    w.styles.push(out);
  };
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'childList') {
        for (const n of Array.from(m.addedNodes)) if (n instanceof Element && (n.matches('[data-testid=showdown-title]') || n.querySelector('[data-testid=showdown-title]'))) w.titles += 1;
        continue;
      }
      const p = (m.target as Element).getAttribute('data-showdown');
      if (w.phases[w.phases.length - 1] === p && w.phases.length) continue;
      w.phases.push(p);
      w.at.push(performance.now());
      if (p) snap(p);
      // (The title's as it goes up: it is up for 0.57 s, which a page held up can spend without drawing or reading.)
      if (p === 'title') styles('title');
      if (p === 'reveal') setTimeout(() => styles('reveal'), 700);
      if (p === 'highlight') setTimeout(() => styles('highlight'), 450);
      if (!p) setTimeout(() => styles('after'), 600);
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-showdown'] });
}

/**
 * How to wait for the scene's title: looked for in the page at each frame. The title is up for 0.57 s, and
 * `waitForSelector` asks from outside every 0.5 s and a round trip, so the title can pass between two asks.
 */
export const TITLE_WAIT = { timeout: 200_000, polling: 'raf' } as const;
/**
 * The page's `n`th scene (from 0) has come to its title, or past it: a page held up while the title is up (it is up for
 * 0.57 s, which a loaded runner can keep from a page) draws the hands straight away, and never the title (owed).
 */
export const cameToTitle = (p: Page, n: number) =>
  p.waitForFunction(
    ({ n, order }) => {
      let k = 0;
      for (const x of (window as unknown as { __sd: Watched }).__sd.phases) {
        if (x === null) k += 1;
        else if (k === n && order.indexOf(x) >= order.indexOf('title')) return true;
      }
      return false;
    },
    { n, order: ORDER },
    TITLE_WAIT,
  );

export const scene = (p: Page) => p.evaluate(() => (window as unknown as { __sd: Watched }).__sd);

/** The scenes the page has finished (each ends with the attribute gone). */
export const scenesDone = async (p: Page) => (await scene(p)).phases.filter((x) => x === null).length;

/** What the server said of each hand that ended: the page's truth to hold the scene against. */
export interface Truth {
  mySeat: number | null;
  /** The hand being played: its id, how many seats were dealt into it and the board so far. */
  current: { id: string; dealt: number; board: string[] } | null;
  settled: {
    id: string;
    /** The server sent its showdown cue for this hand. */
    showdown: boolean;
    winners: number[];
    /** What each winner took (without chips handed back), by seat. */
    won: { seatIndex: number; amount: number }[];
    pots: number;
    shown: { seatIndex: number; cards: string[]; bestFive: string[] }[];
    board: string[];
  }[];
}
export function truth(page: Page): Truth {
  const w: Truth = { mySeat: null, current: null, settled: [] };
  const cued = new Set<string>();
  page.on('websocket', (ws) => {
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      let m: {
        t: string;
        cues?: { kind: string }[];
        state?: {
          seats: { hasCards: boolean }[];
          hand: { id: string; stage: string; board: string[]; result: { winners: { seatIndex: number; amount: number; potIds: string[] }[]; returned?: { seatIndex: number; amount: number }; showdown: { seatIndex: number; cards: string[]; bestFive: string[] }[] } | null } | null;
          you: { seatIndex: number | null };
        };
      };
      try {
        m = JSON.parse(payload);
      } catch {
        return;
      }
      if (m.t !== 'state' || !m.state) return;
      w.mySeat = m.state.you.seatIndex;
      const h = m.state.hand;
      if (!h) return;
      if (m.cues?.some((c) => c.kind === 'showdown')) cued.add(h.id);
      if (h.stage !== 'settled') {
        if (w.current?.id !== h.id) w.current = { id: h.id, dealt: m.state.seats.filter((s) => s.hasCards).length, board: [] };
        w.current.board = h.board;
        return;
      }
      if (h.result && !w.settled.some((x) => x.id === h.id)) {
        // Chips nobody called, handed back, are no win: a winner is whoever won more than that.
        const r = h.result;
        const won = new Map<number, number>();
        for (const x of r.winners) won.set(x.seatIndex, (won.get(x.seatIndex) ?? 0) + x.amount);
        if (r.returned) won.set(r.returned.seatIndex, (won.get(r.returned.seatIndex) ?? 0) - r.returned.amount);
        const paid = [...won].filter(([, v]) => v > 0).map(([seatIndex, amount]) => ({ seatIndex, amount }));
        const winners = paid.map((x) => x.seatIndex);
        w.settled.push({
          id: h.id,
          showdown: cued.has(h.id),
          winners,
          won: paid,
          pots: new Set(r.winners.flatMap((x) => x.potIds)).size - (r.returned ? 1 : 0),
          shown: h.result.showdown.map((x) => ({ seatIndex: x.seatIndex, cards: x.cards, bestFive: x.bestFive })),
          board: h.board,
        });
      }
    });
  });
  return w;
}

/** Opens a members' room as this page's account and returns its id. */
export async function openRoom(page: Page, over: Record<string, unknown> = {}): Promise<string> {
  const r = await page.evaluate(async (body) => {
    const res = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as { id?: string } };
  }, { name: `E2E ${Date.now().toString(36)}`, maxSeats: 2, bigBlind: 10, minBuyIn: 100, maxBuyIn: 1000, ...over });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id!;
}

const ORDER = ['dimming', 'title', 'reveal', 'highlight', 'settlement', 'restore'];

/** The phases of the page's `n`th scene (from 0), in the order it went through them. */
/** The phases long enough for any page to draw: the grey coming (0.18s) and going (0.32s) can pass a busy one by. */
export const SEEN = ['title', 'reveal', 'highlight', 'settlement'];

/** The scene's phases that last (SEEN), in the order they came. */
export const lasting = (ph: string[]) => ph.filter((p) => SEEN.includes(p));

/** The result on the table: standing before the chips move (`highlight`, 0.25 s) and while they are paid (`settlement`, 0.4 s). */
export const RESULT = ['highlight', 'settlement'];

/**
 * What every page draws, in order: the title, the hands, the result. The scene is drawn where its clock stands
 * (CueLayer), so a page held up for a quarter second or more (a loaded runner) can pass by one half of the result,
 * `highlight` or `settlement`; either is the result, and what it shows is checked all the same (expectScene, expectLit).
 * One held up for as long as a phase lasts can pass that one by, measured as it was: what it owes is `owed`'s.
 */
export const DRAWN = ['title', 'reveal', 'result'];
export const drawn = (ph: string[]) =>
  ph.map((p) => (RESULT.includes(p) ? 'result' : p)).filter((p, i, all) => DRAWN.includes(p) && p !== all[i - 1]);

/** The scene begun in `ph` has come to `phase` or gone past it (or ended), whether or not the page drew `phase` itself. */
export const reached = (ph: (string | null)[], phase: string) => {
  let begun = false;
  for (const p of ph) {
    if (p === null) {
      if (begun) return true;
    } else {
      begun = true;
      if (ORDER.indexOf(p) >= ORDER.indexOf(phase)) return true;
    }
  }
  return false;
};

export function phasesOf(w: Watched, n: number): string[] {
  const out: string[][] = [[]];
  for (const p of w.phases) {
    if (p === null) out.push([]);
    else out[out.length - 1]!.push(p);
  }
  return out[n] ?? [];
}

/** A page held up this long or more can have passed a phase that lasts by (the shortest, a title of a long scene, is 0.4 s). */
const HELD_MS = 250;
/** From a page coming free to its drawing where the scene's clock stands: its timers, then React's render. */
const FREE_MS = 250;
/** The times the page was held up, one stopped beat right after another taken as one. */
const holdUps = (w: Watched) =>
  w.held.reduce<[number, number][]>((out, [from, to]) => {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = to;
    else out.push([from, to]);
    return out;
  }, []);

/**
 * What of DRAWN the page's `n`th scene had to draw: all of it, but a phase passed by while the page was held up. The
 * scene is drawn where its clock stands (CueLayer): a page given no time while a phase lasts (a loaded runner can stop
 * every renderer for half a second and more at once) draws, when it comes free, the phase the scene has come to. So a
 * phase is let off only when the page's beat (watchShowdown) stopped for HELD_MS or more and came back as the page drew
 * what came after it; a phase left out otherwise is one the page never drew.
 */
export function owed(w: Watched, n: number): string[] {
  // Where the scene is in what the page drew: after the `n`th end, up to its own (null) included.
  const idx: number[] = [];
  let k = 0;
  w.phases.forEach((p, i) => {
    if (k === n) idx.push(i);
    if (p === null) k += 1;
  });
  const got = drawn(phasesOf(w, n));
  return DRAWN.filter((d) => {
    if (got.includes(d)) return true;
    const last = ORDER.indexOf(d === 'result' ? RESULT[RESULT.length - 1]! : d);
    const after = idx.find((i) => w.phases[i] === null || ORDER.indexOf(w.phases[i]!) > last);
    if (after === undefined) return true;
    return !holdUps(w).some(([from, to]) => to - from >= HELD_MS && Math.abs(to - w.at[after]!) <= FREE_MS);
  });
}

/** How many of the page's scenes drew their title: as many times as it was put up (`titles`). */
export const titled = (w: Watched) => w.phases.filter((p) => p === 'title').length;

/** What the page drew and when, and when it was held up (ms, from-to): to read a scene that went wrong by. */
const told = (w: Watched) =>
  `${w.phases.map((p, i) => `${p}@${Math.round(w.at[i]!)}`).join(' ')}; held up: ${holdUps(w).map(([a, b]) => `${Math.round(a)}-${Math.round(b)}`).join(' ') || 'never'}`;

/**
 * The page's `n`th scene against what the server said of its hand: its phases in order and once each; in colour exactly
 * the hands the showdown turned over; the winner's mark on every pot's winner and nobody else; the board's gold on the
 * winners' five; and no card of a hand kept face down (other than this page's own).
 */
export function expectScene(w: Watched, n: number, t: Truth['settled'][number], mySeat: number | null, photographed = false) {
  const ph = phasesOf(w, n);
  // Every phase no page can pass by: the title, the hands, the result. A page held up (a loaded runner, or one
  // photographed at each phase) is drawn where the scene's clock stands, and can pass by the grey coming, a half of the
  // result and the colour going, all three in one scene; that a page on time draws all six is the plan's (staging.test).
  // One held up longer still, its beat stopped as it was (owed), can pass by any phase, the title too.
  // (A page photographed at each phase is held up while it is: it can pass a phase by. What it did draw is checked.)
  const due = owed(w, n);
  if (photographed) expect(ph.length, `phases of scene ${n}: ${told(w)}`).toBeGreaterThanOrEqual(2);
  else expect(drawn(ph), `phases of scene ${n}: ${told(w)}`).toEqual(due);
  expect(new Set(ph).size, `no phase twice: ${ph}`).toBe(ph.length);
  expect([...ph].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)), 'in order').toEqual(ph);
  // (The colour coming back lasts a third of a second: a page too busy to draw it in time goes from the result
  // straight to the scene's end, like a next hand that cuts it short. What is left then is checked by expectRestored.)
  if (!photographed) for (const must of ['title', 'reveal']) if (due.includes(must)) expect(ph, `phases: ${ph}`).toContain(must);
  const snaps = w.snaps.filter((_, i) => {
    // The snaps of this scene: as many as its phases, after those of the scenes before it.
    let from = 0;
    for (let k = 0; k < n; k++) from += phasesOf(w, k).length;
    return i >= from && i < from + ph.length;
  });
  const at = (phase: string) => snaps.find((s) => s.phase === phase);
  const shown = new Set(t.shown.map((x) => x.seatIndex));
  // Until the hands turn, every seat is grey and the title is the only thing added.
  const title = at('title');
  if (!photographed && due.includes('title')) expect(title, `phases: ${ph}`).toBeTruthy();
  if (title) expect(title.title).toBe(true);
  for (const s of Object.values(title?.seats ?? {})) expect(s.sd).toBe('out');
  // The colour is back at the end: no seat is marked any more.
  for (const s of Object.values(at('restore')?.seats ?? {})) expect(s.sd).toBeNull();
  // From then on: the showdown's hands in colour, every other seat grey. (A page held up past the whole result, let off
  // it by owed, has none to read: the other pages' is.)
  const lit = at('highlight') ?? at('settlement');
  if (due.includes('result')) expect(lit, `a snap with the result: ${ph}`).toBeTruthy();
  if (!lit) return;
  expect(lit.title).toBe(false);
  for (const [k, s] of Object.entries(lit.seats)) {
    const seat = Number(k);
    expect(s.sd, `seat ${seat}`).toBe(shown.has(seat) ? 'in' : 'out');
    expect(s.winner, `winner mark on seat ${seat}`).toBe(t.winners.includes(seat));
    if (shown.has(seat)) expect([...s.cards].sort(), `seat ${seat}'s hand`).toEqual([...t.shown.find((x) => x.seatIndex === seat)!.cards].sort());
    else if (seat !== mySeat) expect(s.cards, `seat ${seat} kept its hand face down`).toEqual([]);
    // The gold on a hand: a winner's own cards of its best five; a hand shown and beaten has none.
    const own = t.shown.find((x) => x.seatIndex === seat);
    expect([...s.lit].sort(), `gold on seat ${seat}'s cards`).toEqual(own && t.winners.includes(seat) ? own.cards.filter((c) => own.bestFive.includes(c)).sort() : []);
  }
  for (const seat of shown) expect(lit.seats[seat], `seat ${seat} is at the table`).toBeTruthy();
  // The board's gold: the five of every pot's winner, and nothing else.
  const five = new Set(t.shown.filter((x) => t.winners.includes(x.seatIndex)).flatMap((x) => x.bestFive));
  expect([...lit.board].sort()).toEqual([...t.board].sort());
  expect([...lit.boardLit].sort()).toEqual(t.board.filter((c) => five.has(c)).sort());
}

const GREY = /grayscale\(1\)/;
/** In its own colour: no filter, or the last few hundredths of the transition back to none. */
const clear = (f: string | null) => f === 'none' || Number(/grayscale\(([\d.e-]+)\)/.exec(f ?? '')?.[1] ?? 1) < 0.05;
/** The filters a moment after the hands turned: the table grey, the board, the pot and the showdown's hands not. */
export function expectLit(w: Watched, n: number, t: Truth['settled'][number]) {
  // (A page held up past the hands turning, let off them by owed, read nothing then.)
  if (!owed(w, n).includes('reveal')) return false;
  const st = w.styles.filter((s) => s.phase === 'reveal')[n]!;
  expect(st, `styles read in scene ${n}`).toBeTruthy();
  if (!st.now || st.now === 'restore') return false;
  const shown = new Set(t.shown.map((x) => x.seatIndex));
  expect(st.felt).toMatch(GREY);
  expect(st.header).toMatch(GREY);
  expect(clear(st.board), st.board).toBe(true);
  expect(clear(st.pot), st.pot).toBe(true);
  for (const [k, s] of Object.entries(st.seats)) {
    if (shown.has(Number(k))) expect(clear(s.cards), `seat ${k}'s cards in colour: ${s.cards}`).toBe(true);
    else {
      if (s.cards !== null) expect(s.cards, `seat ${k}'s cards grey`).toMatch(GREY);
      expect(s.plate, `seat ${k}'s plate grey`).toMatch(GREY);
    }
  }
  // A winner's plate, once the result is up: back to its colour, the others' still grey.
  const won = w.styles.filter((s) => s.phase === 'highlight')[n];
  if (won?.now && won.now !== 'restore') {
    for (const [k, s] of Object.entries(won.seats)) {
      expect(s.winner, `winner mark on seat ${k}`).toBe(t.winners.includes(Number(k)));
      if (s.winner) expect(clear(s.plate), `the winner's plate in colour: ${s.plate}`).toBe(true);
      else expect(s.plate, `seat ${k}'s plate grey`).toMatch(GREY);
    }
  }
  return true;
}

/** Everything in its own colour again once the scene is over. */
export function expectRestored(w: Watched, n: number) {
  const st = w.styles.filter((s) => s.phase === 'after')[n]!;
  expect(st, `styles read after scene ${n}`).toBeTruthy();
  if (st.now) return false; // (the next scene already: nothing to read)
  for (const v of [st.felt, st.board, st.pot, st.header]) expect(clear(v), v).toBe(true);
  for (const s of Object.values(st.seats)) {
    expect(clear(s.plate), s.plate).toBe(true);
    if (s.cards !== null) expect(clear(s.cards), s.cards).toBe(true);
  }
  expect(st.title).toBeNull();
  return true;
}

/** Folds when it is this page's turn. Returns true if it did. */
export async function fold(page: Page): Promise<boolean> {
  const b = page.getByTestId('action-bar').getByRole('button', { name: /^(폴드|Fold)$/ });
  if (!(await b.isVisible().catch(() => false)) || !(await b.isEnabled().catch(() => false))) return false;
  await b.click().catch(() => {});
  await page.waitForTimeout(250);
  return true;
}

/**
 * Puts everything in when it is this page's turn: all in if it may bet or raise, a call otherwise, and the all-in that
 * stands in the call's place when the call is for more than the stack.
 */
export async function shove(page: Page): Promise<boolean> {
  const bar = page.getByTestId('action-bar');
  if (!(await bar.isVisible().catch(() => false))) return false;
  const again = /^(한 번 더|Press again)/;
  const press = async (name: RegExp) => {
    const b = bar.getByRole('button', { name });
    if (!(await b.isVisible().catch(() => false)) || !(await b.isEnabled().catch(() => false))) return false;
    await b.click({ timeout: 2_000 }).catch(() => {});
    return true;
  };
  const toggle = bar.getByTestId('action-dock-toggle');
  if ((await toggle.isVisible().catch(() => false)) && (await toggle.isEnabled().catch(() => false))) {
    await page.waitForTimeout(400); // past the appear guard
    await toggle.click({ timeout: 2_000 }).catch(() => {});
    if (await press(/^(최대|Max)$/)) {
      const commit = bar.getByTestId('action-commit');
      await commit.click({ timeout: 2_000 }).catch(() => {});
      await page.waitForTimeout(400); // a sooner press counts as part of the first
      if (again.test((await commit.textContent().catch(() => '')) ?? '')) await commit.click({ timeout: 2_000 }).catch(() => {});
      await page.waitForTimeout(300);
      return true;
    }
  }
  if ((await press(/^(콜|Call)/)) || (await press(/^(올인|All-in)/i))) {
    await page.waitForTimeout(400);
    await press(again);
    await page.waitForTimeout(300);
    return true;
  }
  return false;
}

/**
 * Takes a picture of the page at each phase of its next scene (each as soon as the page has entered it). A phase the
 * page passed by (held up for longer than the phase) is not waited for: the wait would keep the test from the table
 * until the seats' clocks had run out.
 */
export async function shootPhases(page: Page, prefix: string, from: number) {
  const seen: string[] = [];
  for (const ph of ['dimming', 'title', 'reveal', 'highlight', 'settlement', 'restore']) {
    const at = await page
      .waitForFunction(
        ([n, p, order]) => {
          const s = (window as unknown as { __sd: { phases: (string | null)[] } }).__sd.phases.slice(n as number);
          if (s.includes(p as string)) return 'in';
          let begun = false;
          for (const x of s) {
            if (x === null) {
              if (begun) return 'past';
            } else {
              begun = true;
              if ((order as string[]).indexOf(x) > (order as string[]).indexOf(p as string)) return 'past';
            }
          }
          return false;
        },
        [from, ph, ORDER] as const,
        { timeout: 150_000, polling: 'raf' },
      )
      .then((h) => h.jsonValue() as Promise<string>, () => null);
    if (!at) break;
    if (at === 'past') {
      seen.push(`${ph}:passed`);
      continue;
    }
    const now = await page.getByTestId('table').getAttribute('data-showdown').catch(() => null);
    await page.screenshot({ path: `test-results/${prefix}-${ph}.png` }).catch(() => {});
    seen.push(`${ph}:${now ?? 'over'}`);
  }
  return seen;
}

/**
 * Sits with `buyIn` and a standing order to buy in again for the same after losing everything, so a hand that takes a
 * whole stack leaves its player in the seat (a seat left while a hand's result is staged ends the staging).
 */
export async function sitRebuy(page: Page, tableId: string, buyIn: number) {
  await page.goto(`/table/${tableId}?sit=1`);
  const dialog = page.getByRole('dialog');
  const confirm = page.getByTestId('buyin-confirm');
  await expect(confirm).toBeVisible();
  await setRange(dialog.locator('input[type="range"]').first(), buyIn);
  await expect(confirm).toContainText(buyIn.toLocaleString('en-US'));
  const auto = dialog.getByTestId('buyin-autobuy');
  await auto.getByTestId('autobuy-mode-rebuy').click();
  await setRange(auto.getByTestId('rebuy-range'), buyIn);
  await auto.getByTestId('rebuy-consent').check();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByTestId('rebuy-badge')).toBeVisible();
}
