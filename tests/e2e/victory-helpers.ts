import { expect, type Browser, type Page } from '@playwright/test';
import { pressFold, signUp, sitWith, test } from './helpers';
import { openRoom, shove, truth } from './showdown-helpers';

/**
 * What a page shows of each hand's result and plays (window.__vic): each winner's banner as it appears (its tier and
 * title), its amount and laid-out width each frame for the first 1.2 s (the count, and the room it takes), the big pot's
 * moment (VictoryBurst) from its appearance to its end, and each table recording started, by file.
 */
function watchVictory() {
  type Sample = { t: number; text: string; width: number };
  type Banner = { at: number; victory: string | null; title: string; text: string; samples: Sample[]; seats: number };
  const w = window as unknown as { __vic: { banners: Banner[]; bursts: { at: number; gone: number | null; pieces: number; pointer: string }[]; played: { at: number; file: string }[] } };
  w.__vic = { banners: [], bursts: [], played: [] };
  const seen = new WeakSet<Element>();
  let burst: Element | null = null;
  const look = () => {
    const b = document.querySelector('[data-testid=winner-banner]');
    if (b && !seen.has(b)) {
      seen.add(b);
      const rec: Banner = {
        at: performance.now(),
        victory: b.getAttribute('data-victory'),
        title: b.querySelector('[data-testid=winner-title]')?.textContent ?? '',
        text: b.textContent ?? '',
        samples: [],
        seats: document.querySelectorAll('.jc-winner[data-victory]').length,
      };
      w.__vic.banners.push(rec);
      const amount = b.querySelector<HTMLElement>('[data-amount]');
      const step = () => {
        const t = performance.now() - rec.at;
        rec.samples.push({ t, text: amount?.textContent ?? '', width: (b as HTMLElement).offsetWidth });
        if (t < 1200 && b.isConnected) requestAnimationFrame(step);
      };
      step();
    }
    const v = document.querySelector('[data-testid=victory-burst]');
    if (v && v !== burst) {
      burst = v;
      w.__vic.bursts.push({ at: performance.now(), gone: null, pieces: v.querySelectorAll('.jc-confetti').length, pointer: getComputedStyle(v).pointerEvents });
    }
    if (burst && !burst.isConnected) {
      w.__vic.bursts.at(-1)!.gone = performance.now();
      burst = null;
    }
  };
  const obs = new MutationObserver(look);
  const begin = () => obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-victory'] });
  if (document.body) begin();
  else document.addEventListener('DOMContentLoaded', begin);

  // Each recording started, by the file it was fetched from (the engine fetches, decodes, then plays a copy).
  const from = new WeakMap<object, string>();
  const arrayBuffer = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = function (this: Response) {
    const url = this.url;
    return arrayBuffer.call(this).then((b) => {
      from.set(b, url);
      return b;
    });
  };
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (this: BaseAudioContext, buf: ArrayBuffer, ...rest: unknown[]) {
    const url = from.get(buf);
    const p = (decode as (...a: unknown[]) => Promise<AudioBuffer>).call(this, buf, ...rest);
    if (url) p.then((x) => from.set(x, url)).catch(() => {});
    return p;
  } as typeof decode;
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...a: number[]) {
    const url = this.buffer && from.get(this.buffer);
    if (url) w.__vic.played.push({ at: performance.now(), file: url.split('/').pop()!.split('?')[0]! });
    return start.apply(this, a as [number?, number?, number?]);
  };
}

interface Vic {
  banners: { at: number; victory: string | null; title: string; text: string; samples: { t: number; text: string; width: number }[]; seats: number }[];
  bursts: { at: number; gone: number | null; pieces: number; pointer: string }[];
  played: { at: number; file: string }[];
}
const vic = (p: Page) => p.evaluate(() => (window as unknown as { __vic: Vic }).__vic);
/** The table's win recordings started on the page from `since`: 'win' or 'win_awesome' (effect_win_awsome.mp3). */
const wins = async (p: Page, since: number) =>
  (await vic(p)).played
    .filter((x) => x.at >= since)
    .map((x) => (x.file.startsWith('effect_win_awsome') ? 'win_awesome' : /^effect_win[-.]/.test(x.file) ? 'win' : null))
    .filter(Boolean);

const MOMENT = '[data-testid=winner-banner], [data-testid=victory-burst], [data-testid=victory-light], .jc-winner[data-victory]';

/**
 * Holds the page's result at `ms` after the banner appeared: every animation of the banner, the moment and the winners'
 * seats stopped and set to that time (they all begin with the banner), for a picture of that instant. The count, run
 * frame by frame, goes on.
 */
async function holdAt(p: Page, ms: number) {
  await p.evaluate(
    ([ms, sel]) => {
      const w = window as unknown as { __held?: Animation[] };
      const mine = document.getAnimations().filter((a) => {
        const t = (a.effect as KeyframeEffect | null)?.target;
        return t instanceof Element && !!t.closest(sel as string);
      });
      for (const a of mine) {
        a.pause();
        a.currentTime = ms as number;
      }
      w.__held = [...new Set([...(w.__held ?? []), ...mine])];
    },
    [ms, MOMENT] as const,
  );
}
/** Lets what holdAt stopped go on (finished where it had run its course, never played again from the start). */
async function release(p: Page) {
  await p.evaluate(() => {
    const w = window as unknown as { __held?: Animation[] };
    for (const a of w.__held ?? []) {
      const end = a.effect?.getComputedTiming().endTime;
      if (typeof end === 'number' && Number.isFinite(end) && (Number(a.currentTime) || 0) >= end) a.finish();
      else a.play();
    }
    w.__held = [];
  });
}

/**
 * Pictures of the page's next banner (the `n`th, from 0) at its start, middle and end, and after its moment. They are
 * taken at CSS pixels: at a phone's device scale each one cost about 1 s on CI (0.5 s here), and the five of them ate the
 * 6 s the big pot's result stands, which the win-effects check after them needs.
 */
async function shootBanner(p: Page, n: number, name: string) {
  await p.waitForFunction((n) => (window as unknown as { __vic: Vic }).__vic.banners.length > n, n, { timeout: 120_000, polling: 'raf' });
  for (const [label, ms] of [
    ['start', 150],
    ['mid', 600],
    ['end', 1500],
  ] as const) {
    await holdAt(p, ms);
    await p.screenshot({ path: test.info().outputPath(`${name}-${label}.png`), scale: 'css' });
  }
  await release(p);
  await p.waitForFunction((n) => performance.now() - (window as unknown as { __vic: Vic }).__vic.banners[n as number]!.at > 2200, n);
  await p.screenshot({ path: test.info().outputPath(`${name}-after.png`), scale: 'css' });
}

/**
 * Two players and a spectator at a 10-chip big blind, 1,000 chips (100 BB) each. A fold wins the first hand's blinds: a
 * plain WINNER, its own sound, no moment. Then both go all in: 200 BB won, BIG POT WIN with its fanfare (win_awesome,
 * once, never with win), its moment (confetti, light, glowing seats, the amount counted up in place) for the player
 * and the spectator, and for the player with reduced motion the same banner and sound, standing still. The deal is
 * the server's own: when the all-in splits the pot, the banner shows each winner's share as it was paid (one line,
 * no count) and the moment is the same.
 */
export async function victoryScenario(browser: Browser, mobile: boolean) {
  test.setTimeout(360_000);
  const tag = mobile ? 'mobile' : 'desktop';
  const a = await signUp(browser, { mobile });
  const b = await signUp(browser);
  const c = await signUp(browser, { mobile });
  await b.page.emulateMedia({ reducedMotion: 'reduce' });
  for (const p of [a.page, b.page, c.page]) await p.addInitScript(watchVictory);
  const told = truth(a.page);
  const id = await openRoom(a.page);
  await sitWith(a.page, id, 1000);
  await sitWith(b.page, id, 1000);
  await c.page.goto(`/table/${id}`);
  for (const p of [a.page, b.page, c.page]) await expect(p.locator('[data-testid=table] [data-testid^="seat-"][data-state]')).toHaveCount(2, { timeout: 90_000 });
  // A tap on the felt unlocks the spectator's sound, as anyone's first tap at the table does (the table listens for it
  // once it is up: a tap before is nobody's).
  await c.page.getByTestId('table').click({ position: { x: 4, y: 4 } });

  // The first hand: whoever is first to act folds.
  const t1 = await Promise.all([a, b, c].map(({ page }) => page.evaluate(() => performance.now())));
  await expect(async () => {
    for (const p of [a.page, b.page]) {
      if (await p.getByTestId('action-bar').getByRole('button', { name: /^(폴드|Fold)/, disabled: false }).count()) return void (await pressFold(p));
    }
    throw new Error('nobody to act yet');
  }).toPass({ timeout: 90_000 });
  await shootBanner(a.page, 0, `victory-${tag}-normal`);
  for (const [i, { page }] of [a, b, c].entries()) {
    const [first] = (await vic(page)).banners;
    expect(first, 'a plain win: WINNER, no tier').toMatchObject({ victory: null, title: 'WINNER', seats: 0 });
    expect((await vic(page)).bursts).toHaveLength(0);
    await expect.poll(() => wins(page, t1[i]!), { message: `${tag} page ${i}: the plain win's sound, once` }).toEqual(['win']);
  }

  // The second hand: all in, called.
  const t2 = await Promise.all([a, b, c].map(({ page }) => page.evaluate(() => performance.now())));
  await expect(async () => {
    (await shove(a.page)) || (await shove(b.page));
    expect((await vic(c.page)).banners.length).toBeGreaterThan(1);
  }).toPass({ timeout: 150_000 });
  await shootBanner(a.page, 1, `victory-${tag}-big`);
  await c.page.screenshot({ path: test.info().outputPath(`victory-${tag}-big-spectator.png`), scale: 'css' });
  // The win effects turned off and on again while the result stands (a bust's result stays 6 s after its scene; one
  // winner, else a split's next deal may come first): the banner is back as it is, standing still (BIG POT WIN, its
  // amount at once), its moment never again (and its fanfare not either: checked with the rest below).
  if ((await vic(a.page)).banners[1]!.seats === 1) {
    const banner = a.page.getByTestId('winner-banner');
    const box = a.page.getByTestId('settings-win-effects');
    await expect(banner).toBeVisible();
    await a.page.getByRole('button', { name: /^(설정|Settings)$/ }).click();
    await box.scrollIntoViewIfNeeded();
    await (mobile ? box.tap() : box.click());
    await expect(box).not.toBeChecked();
    await expect(banner).toHaveCount(0);
    await (mobile ? box.tap() : box.click());
    await expect(box).toBeChecked();
    await expect(banner).toHaveAttribute('data-victory', 'still');
    await a.page.keyboard.press('Escape');
    await a.page.waitForTimeout(500);
    const again = (await vic(a.page)).banners.at(-1)!;
    expect(again.title).toBe('BIG POT WIN');
    expect(again.samples.every((s) => s.text === again.samples.at(-1)!.text), 'shown again: its amount as it is').toBe(true);
    expect((await vic(a.page)).bursts, 'shown again: the moment played once').toHaveLength(1);
    console.log(`[victory ${tag}] shown again ${Math.round(again.at - (await vic(a.page)).banners[1]!.at)} ms after the banner: still`);
  }

  // The big pot as the server paid it (the second hand settled): who won, and how much each.
  await expect.poll(() => told.settled.length, { message: 'the all-in settled' }).toBeGreaterThanOrEqual(2);
  const paid = told.settled[1]!.won;
  const chips = (n: number) => `+${n.toLocaleString('en-US')}`;
  const nick = (seat: number) => (seat === told.mySeat ? a.nickname : b.nickname);
  const split = paid.length > 1;
  for (const [i, { page }] of [a, b, c].entries()) {
    const v = await vic(page);
    const big = v.banners[1]!;
    const still = page === b.page;
    expect(big.title, 'BIG POT WIN, never "you win" (the spectator too)').toBe('BIG POT WIN');
    expect(big.text.toUpperCase()).not.toContain('YOU');
    expect(big.victory).toBe(still ? 'still' : 'live');
    expect(big.seats, "the winners' seats glow (one, or both in a split)").toBeGreaterThanOrEqual(1);
    // The count: its final amount's room from the first frame (the banner never changes width), the exact amount at the end.
    // A split pot counts nothing: each winner's share is on the banner's one line as it was paid.
    const final = big.samples.at(-1)!.text;
    if (split) for (const w of paid) expect(big.text, `${tag} page ${i}: seat ${w.seatIndex}'s share of the split`).toContain(`${nick(w.seatIndex)} ${chips(w.amount)}`);
    else expect(final, `${tag} page ${i}: the amount paid`).toBe(chips(paid[0]!.amount));
    expect(new Set(big.samples.map((s) => s.width)).size, `${tag} page ${i}: the banner keeps its width while the amount counts`).toBe(1);
    if (still) {
      expect(big.samples.every((s) => s.text === final), 'reduced motion: the amount as it is').toBe(true);
      expect(v.bursts, 'reduced motion: no moment').toHaveLength(0);
    } else {
      if (!split) {
        expect(big.samples[0]!.text).toBe('+0');
        const counting = big.samples.filter((s) => s.text !== final && s.text !== '+0');
        expect(counting.length, 'the amount counts up').toBeGreaterThan(0);
        expect(Math.min(...counting.map((s) => s.t)), 'from T+150 ms').toBeGreaterThanOrEqual(100);
      }
      expect(v.bursts, 'one moment').toHaveLength(1);
      const m = v.bursts[0]!;
      expect(Math.abs(m.at - big.at), 'with the banner').toBeLessThan(50);
      expect(m.pieces).toBe(mobile && page !== b.page ? 18 : 36);
      expect(m.pointer, 'takes no tap').toBe('none');
      await expect.poll(async () => (await vic(page)).bursts[0]!.gone, { message: 'gone by T+2 s' }).not.toBeNull();
      const gone = (await vic(page)).bursts[0]!.gone! - m.at;
      expect(gone).toBeGreaterThan(900);
      expect(gone).toBeLessThan(2400);
    }
    await expect(page.locator('[data-testid=victory-burst], [data-testid=victory-light]')).toHaveCount(0);
    // The same tier for the sound: the fanfare once, never with the plain win.
    await expect.poll(() => wins(page, t2[i]!), { message: `${tag} page ${i}: the big pot's sound, once` }).toEqual(['win_awesome']);
  }

  console.log(`[victory ${tag}] big pot: ${paid.map((w) => chips(w.amount)).join(' · ')}${split ? ' (split)' : ''}, moment ${(await vic(a.page)).bursts[0]!.gone! - (await vic(a.page)).bursts[0]!.at} ms`);
}
