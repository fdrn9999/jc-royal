import { expect, type Browser, type Page } from '@playwright/test';
import { checkOrCall, signUp, sitWith, standUp, test, widerThanDevice } from './helpers';
import { measureTable, smallTargets } from './table-layout';

/**
 * The live table on the screens the audit of 2026-11-30 names, while a hand is really played on it: three players, the
 * one who is measured on the screen. On each: their turn (the bar closed, the raise panel open, the reactions' tray open,
 * another player's chat line standing over the table), the showdown's scene, its result, and a hand won by folds with the
 * rabbit hunt offered. Animations on. A browser's zoom is a smaller CSS viewport drawn at more device pixels (1440×900 at
 * 125% is 1152×720 at 1.25), and "text" is the browser's own font size setting; the safe area is Chrome's emulation.
 */
interface Screen {
  name: string;
  viewport: { width: number; height: number };
  scale?: number;
  touch?: boolean;
  /** The browser's font size setting in px (16 unless said). */
  font?: number;
  insets?: { top: number; left: number; bottom: number; right: number };
  /**
   * How far (px) a bet or the dealer button beside a seat at the screen's side may be cut off by the edge. The layout is
   * made for text up to 125% (table-text.spec.ts): at 150% a 390px phone is as wide as 260px are at 100%, and the seats
   * either reach past its sides or lie over the board. Names, stacks, cards and every control still have to be clear.
   */
  past?: number;
}
const PHONE = { touch: true, scale: 2 };
const PHONES: Screen[] = [
  { name: '390x844', viewport: { width: 390, height: 844 }, ...PHONE },
  { name: '360x800', viewport: { width: 360, height: 800 }, ...PHONE },
  { name: '844x390', viewport: { width: 844, height: 390 }, ...PHONE },
  { name: '667x375', viewport: { width: 667, height: 375 }, ...PHONE },
  { name: '853x480', viewport: { width: 853, height: 480 }, ...PHONE },
  { name: '390x844-safe', viewport: { width: 390, height: 844 }, ...PHONE, insets: { top: 47, left: 0, bottom: 34, right: 0 } },
  { name: '844x390-safe', viewport: { width: 844, height: 390 }, ...PHONE, insets: { top: 0, left: 47, bottom: 21, right: 47 } },
];
const WIDE: Screen[] = [
  { name: '1920x1080', viewport: { width: 1920, height: 1080 } },
  { name: '1440x900', viewport: { width: 1440, height: 900 } },
  { name: '1280x720', viewport: { width: 1280, height: 720 } },
  { name: '1920x1080-zoom125', viewport: { width: 1536, height: 864 }, scale: 1.25 },
  { name: '1440x900-zoom125', viewport: { width: 1152, height: 720 }, scale: 1.25 },
  { name: '1440x900-zoom150', viewport: { width: 960, height: 600 }, scale: 1.5 },
  { name: '1280x720-zoom125', viewport: { width: 1024, height: 576 }, scale: 1.25 },
  { name: '1280x720-zoom150', viewport: { width: 853, height: 480 }, scale: 1.5 },
];
const TEXT: Screen[] = [
  { name: '390x844-text150', viewport: { width: 390, height: 844 }, ...PHONE, font: 24, past: 41 },
  { name: '1440x900-text150', viewport: { width: 1440, height: 900 }, font: 24 },
];

const NICK = '가나다라마바사아';
const FOLD = /^(폴드|Fold)$/;
const myTurn = (p: Page) => p.getByTestId('action-bar').getByRole('button', { name: FOLD }).isVisible().catch(() => false);

/** Folds on this page's turn: with a check free the bar asks for a second press. */
async function giveUp(p: Page) {
  const b = p.getByTestId('action-bar').getByRole('button', { name: /^(폴드|Fold|한 번 더 눌러 폴드|Press again to fold)/i });
  for (let press = 0; press < 2 && (await b.isVisible().catch(() => false)); press++) {
    await b.click({ timeout: 2_000 }).catch(() => {});
    await p.waitForTimeout(400); // a sooner press counts as part of the first
  }
}

/** Whether a box of `a` lies over a box of `b` (by more than a pixel). */
const over = (p: Page, a: string, b: string) =>
  p.evaluate(
    ([sa, sb]) => {
      const boxes = (q: string) => Array.from(document.querySelectorAll(q)).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
      const B = boxes(sb!);
      return boxes(sa!).some((x) => B.some((y) => x.left < y.right - 1 && x.right > y.left + 1 && x.top < y.bottom - 1 && x.bottom > y.top + 1));
    },
    [a, b] as const,
  );
/** Whether every box of `sel` lies on the screen. */
const inside = (p: Page, sel: string) =>
  p.evaluate((q) => {
    const rs = Array.from(document.querySelectorAll(q)).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
    return rs.length > 0 && rs.every((r) => r.left >= -1 && r.right <= document.documentElement.clientWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1);
  }, sel);

async function walk(browser: Browser, table: string, screens: Screen[]) {
  const a = await signUp(browser, { nick: NICK });
  const b = await signUp(browser);
  const c = await signUp(browser);
  for (const p of [a, b, c]) await sitWith(p.page, table, 1000);
  const state = await a.page.context().storageState();
  // One page at the table at a time: each screen opens its own.
  await a.page.goto('/');
  const others = [b.page, c.page];
  const found: string[] = [];
  let line = 0;

  for (const sc of screens) {
    const touch = !!sc.touch;
    const ctx = await browser.newContext({ storageState: state, viewport: sc.viewport, deviceScaleFactor: sc.scale ?? 1, isMobile: touch, hasTouch: touch });
    const p = await ctx.newPage();
    if (sc.font || sc.insets) {
      const cdp = await ctx.newCDPSession(p);
      if (sc.font) await cdp.send('Page.setFontSizes', { fontSizes: { standard: sc.font } });
      if (sc.insets) await cdp.send('Emulation.setSafeAreaInsetsOverride' as 'Emulation.setDeviceMetricsOverride', { insets: sc.insets } as never);
    }
    await p.goto(`/table/${table}`);
    await expect(p.locator('[data-testid=table] [data-testid^="seat-"][data-state]')).toHaveCount(3);
    if (sc.font) expect(await p.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe(`${sc.font}px`);
    if (sc.insets) {
      const got = await p.evaluate(() => {
        const e = document.body.appendChild(document.createElement('div'));
        e.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
        const s = getComputedStyle(e);
        const r = { top: parseFloat(s.paddingTop), left: parseFloat(s.paddingLeft), bottom: parseFloat(s.paddingBottom), right: parseFloat(s.paddingRight) };
        e.remove();
        return r;
      });
      expect(got, `${sc.name}: the safe area is emulated`).toEqual(sc.insets);
    }
    const bar = p.getByTestId('action-bar');
    const shot = (what: string) => p.screenshot({ path: `test-results/required/${sc.name}-${what}.png` });
    const look = async (what: string, dense?: RegExp) => {
      const r = await measureTable(p, dense);
      if (await widerThanDevice(p)) found.push(`${sc.name} ${what}: page wider than the screen`);
      const issues = r.issues.filter((x) => !(sc.past && x.kind === 'clipped' && x.by === 'screen' && x.px! <= sc.past && /^(bet|dealer)-/.test(x.item)));
      for (const x of issues) found.push(`${sc.name} ${what}: ${x.kind} ${x.item}${x.by ? ` × ${x.by}` : ''}${x.px != null ? ` ${x.px}px` : ''}`);
      if (sc.insets) {
        const vw = r.viewport.w - sc.insets.right;
        const vh = r.viewport.h - sc.insets.bottom;
        const hidden = await p.evaluate(
          ([l, t, rr, bb]) =>
            Array.from(document.querySelectorAll('[data-testid=action-bar] button, [data-testid=action-bar] input, [data-testid=react-open], [data-testid=table] [data-testid^="seat-"] .jc-card, [data-testid=leave]'))
              .map((e) => ({ id: e.getAttribute('data-testid') ?? e.getAttribute('aria-label') ?? e.className.toString().split(' ')[0], r: e.getBoundingClientRect() }))
              .filter((x) => x.r.width > 0 && (x.r.left < l! - 1 || x.r.top < t! - 1 || x.r.right > rr! + 1 || x.r.bottom > bb! + 1))
              .map((x) => `${x.id} ${[x.r.left, x.r.top, x.r.right, x.r.bottom].map(Math.round).join(',')}`),
          [sc.insets.left, sc.insets.top, vw, vh] as const,
        );
        for (const h of hidden) found.push(`${sc.name} ${what}: under the safe area: ${h}`);
      }
      await shot(what);
      return r;
    };
    const say = async (text: string) => {
      const input = b.page.getByTestId('chat-input');
      await b.page.waitForTimeout(1_100);
      await input.fill(text);
      await input.press('Enter');
    };
    /** Plays on (checking and calling) until `until` holds; the measured player's turn is theirs to take when asked. */
    const play = async (until: () => Promise<boolean>, mine = true) => {
      await expect(async () => {
        if (await until()) return;
        for (const o of others) await checkOrCall(o);
        if (mine) await checkOrCall(p);
        expect(await until()).toBe(true);
      }).toPass({ timeout: 120_000, intervals: [100] });
    };

    // 1. The player's turn, with a raise to make and a bet of their own before them (a blind at the least): what their seat
    // and the board leave it is the tightest room on the table.
    const raise = bar.getByTestId('action-dock-toggle');
    const mySeat = p.locator('[data-testid=table] [data-testid^="seat-"][data-state]').filter({ hasText: NICK });
    const myBet = p.getByTestId((await mySeat.getAttribute('data-testid'))!.replace('seat', 'bet'));
    await expect(async () => {
      for (const o of others) await checkOrCall(o);
      expect(await myTurn(p)).toBe(true);
      if (!(await myBet.isVisible())) await checkOrCall(p);
      expect((await myTurn(p)) && (await myBet.isVisible())).toBe(true);
    }).toPass({ timeout: 120_000, intervals: [100] });
    await p.waitForTimeout(700);
    await look('turn');
    for (const s of await smallTargets(p)) found.push(`${sc.name} turn: small ${s}`);
    if (await raise.isVisible()) {
      await raise.click();
      await expect(bar.locator('[data-raise-panel]')).toBeVisible();
      await p.waitForTimeout(400);
      await look('raise');
      for (const s of await smallTargets(p)) found.push(`${sc.name} raise: small ${s}`);
      await raise.click();
      await expect(bar.locator('[data-raise-panel]')).toHaveCount(0);
      await p.waitForTimeout(400);
    } else if (!(await bar.locator('[data-raise-panel]').isVisible())) found.push(`${sc.name} turn: no raise offered`);
    const open = p.getByTestId('react-turn').getByTestId('react-open');
    if (!(await open.isVisible())) found.push(`${sc.name} turn: no reaction button`);
    else {
      await open.click();
      await expect(p.getByTestId('react-tray')).toBeVisible();
      await p.waitForTimeout(300);
      await shot('reactions');
      if (await over(p, '[data-testid=react-tray] button', '[data-testid=action-bar] button, [data-testid=action-bar] input')) found.push(`${sc.name} reactions: the tray lies over the action bar`);
      if (!(await inside(p, '[data-testid=react-tray] button'))) found.push(`${sc.name} reactions: the tray is off the screen`);
      await p.keyboard.press('Escape');
      if (await p.getByTestId('react-tray').isVisible()) await open.click();
      await expect(p.getByTestId('react-tray')).toHaveCount(0);
    }
    line += 1;
    await say(`${line}번째 줄: 잘 치시네요, 다음 판도 부탁드립니다`);
    const bubble = p.locator('[data-testid^="chat-bubble-"]');
    await expect(bubble).toHaveCount(1);
    // It pops in from a smaller size: measure it standing at its full one, not wherever the pop is just now.
    await bubble.evaluate((el) => el.getAnimations().forEach((pop) => (pop.currentTime = 1_000)));
    if (!(await inside(p, '[data-testid^="chat-bubble-"]'))) found.push(`${sc.name} chat: the bubble is off the screen`);
    if (await over(p, '[data-testid^="chat-bubble-"]', '[data-testid=board] .jc-card[data-card], [data-testid=action-bar] button, [data-testid=action-bar] input')) found.push(`${sc.name} chat: the bubble lies over the board or the controls`);
    await shot('chat');

    // 2. The showdown: its scene, then its result.
    const scene = p.waitForFunction(() => ['highlight', 'settlement'].includes(document.querySelector('[data-testid=table]')?.getAttribute('data-showdown') ?? ''), null, { timeout: 120_000, polling: 'raf' }).then(
      () => true,
      () => false,
    );
    let drawn: boolean | null = null;
    void scene.then(async (ok) => {
      drawn = ok;
      if (ok) await shot('showdown');
    });
    await play(async () => drawn !== null);
    if (!(await scene)) found.push(`${sc.name}: no showdown drawn`);
    await expect(p.getByTestId('winner-banner')).toBeVisible();
    const skip = await over(p, '[data-testid=showdown-skip]', '[data-testid=table] [data-testid^="seat-"] .jc-card, [data-testid=winner-banner]');
    if (skip) found.push(`${sc.name} showdown: the skip button lies over a card or the banner`);
    await p.waitForFunction(() => !document.querySelector('[data-testid=table]')?.getAttribute('data-showdown'), null, { timeout: 8_000, polling: 'raf' });
    await p.waitForTimeout(250);
    if (await p.getByTestId('winner-banner').isVisible()) {
      if (!(await inside(p, '[data-testid=winner-banner]'))) found.push(`${sc.name} result: the banner is off the screen`);
      if (await over(p, '[data-testid=winner-banner]', '[data-testid=board] .jc-card[data-card], [data-testid=table] [data-testid^="seat-"] .jc-card')) found.push(`${sc.name} result: the banner lies over a card`);
      await look('result', /^(card|board)-/);
    } else found.push(`${sc.name} result: the result was gone before it could be read`);

    // 3. A hand the others give up on the flop: the rabbit hunt is offered.
    await play(async () => (await p.locator('[data-testid=board] .jc-card[data-card]').count()) === 3);
    const rabbit = p.getByTestId('rabbit-hunt');
    await expect(async () => {
      if (await rabbit.isVisible()) return;
      for (const o of others) await giveUp(o);
      await checkOrCall(p);
      expect(await rabbit.isVisible()).toBe(true);
    }).toPass({ timeout: 60_000, intervals: [100] });
    await look('rabbit');
    const r = (await rabbit.boundingBox())!;
    if (r && (r.width < 40 || r.height < 40)) found.push(`${sc.name} rabbit: small ${Math.round(r.width)}×${Math.round(r.height)}`);
    if (await over(p, '[data-testid=rabbit-hunt]', '[data-testid=board] .jc-card[data-card], [data-testid=table] [data-testid^="seat-"] .jc-card, [data-testid=winner-banner]')) found.push(`${sc.name} rabbit: the button lies over a card or the banner`);
    await ctx.close();
  }

  for (const p of others) await standUp(p);
  await a.page.goto(`/table/${table}`);
  await standUp(a.page);
  expect(found).toEqual([]);
}

test('요구 화면(휴대폰 세로·가로, 안전 영역): 차례·레이즈·이모지·채팅·쇼다운·결과·래빗이 가려지거나 겹치지 않는다', async ({ browser }) => {
  test.setTimeout(900_000);
  await walk(browser, 'e2e-req', PHONES);
});

test('요구 화면(브라우저 글자 크기 150%): 차례·레이즈·이모지·채팅·쇼다운·결과·래빗이 가려지거나 겹치지 않는다', async ({ browser }) => {
  test.setTimeout(600_000);
  await walk(browser, 'e2e-req-text', TEXT);
});

test('요구 화면(데스크톱, 125%·150% 확대): 차례·레이즈·이모지·채팅·쇼다운·결과·래빗이 가려지거나 겹치지 않는다', async ({ browser }) => {
  test.setTimeout(900_000);
  await walk(browser, 'e2e-req-wide', WIDE);
});

/** Where a bubble's left and right edges lie at the widest moment of its pop-in and at rest: [past the left, past the right], px. */
const bubblePast = (p: Page, seat: number) =>
  p.getByTestId(`chat-bubble-${seat}`).evaluate((el) => {
    const pop = el.getAnimations()[0]!;
    pop.pause();
    return [200, 1_000].map((at) => {
      pop.currentTime = at;
      const r = el.getBoundingClientRect();
      return { at, left: Math.max(0, Math.round(-r.left)), right: Math.max(0, Math.round(r.right - document.documentElement.clientWidth)) };
    });
  });

/**
 * Members write from seats at the table's sides (as seen from seat 0) with the browser's text enlarged, where the seats
 * themselves reach past a phone's sides: each line has to be read whole.
 */
const SIDES = [
  { table: 'e2e-req-text', seats: [1, 5], screens: [{ width: 390, height: 844, font: 24 }, { width: 360, height: 800, font: 32 }] },
  { table: 'e2e-req-nine', seats: [1, 4, 5], screens: [{ width: 320, height: 568, font: 24 }, { width: 390, height: 844, font: 32 }] },
];
for (const { table, seats, screens } of SIDES) {
  test(`큰 글자에서 양옆 좌석의 채팅 말풍선이 화면 밖으로 잘리지 않는다 (${table})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const sit = async (p: Page, seat: number) => {
      await p.goto(`/table/${table}`);
      await p.getByTestId(`sit-${seat}`).click();
      const confirm = p.getByTestId('buyin-confirm');
      await confirm.click();
      await expect(confirm).toHaveCount(0);
    };
    const me = (await signUp(browser)).page;
    await sit(me, 0);
    const writers: { page: Page; seat: number }[] = [];
    for (const seat of seats) {
      const { page } = await signUp(browser);
      await sit(page, seat);
      writers.push({ page, seat });
    }
    const state = await me.context().storageState();
    await me.goto('/');
    const past: string[] = [];
    let line = 0;
    for (const sc of screens) {
      const ctx = await browser.newContext({ storageState: state, viewport: { width: sc.width, height: sc.height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
      const p = await ctx.newPage();
      await (await ctx.newCDPSession(p)).send('Page.setFontSizes', { fontSizes: { standard: sc.font } });
      await p.goto(`/table/${table}`);
      await expect(p.getByTestId('seat-0')).toBeVisible();
      for (const w of writers) {
        const input = w.page.getByTestId('chat-input');
        await w.page.waitForTimeout(1_100); // One line a second is the room's limit.
        await input.fill(`${++line}번째 줄: 잘 치시네요, 다음 판도 부탁드립니다`);
        await input.press('Enter');
        await expect(p.getByTestId(`chat-bubble-${w.seat}`)).toBeVisible();
        for (const x of await bubblePast(p, w.seat)) if (x.left > 1 || x.right > 1) past.push(`${sc.width}px/${sc.font}px 좌석 ${w.seat}: ${JSON.stringify(x)}`);
        await p.screenshot({ path: test.info().outputPath(`bubble-${sc.width}-${w.seat}.png`) });
      }
      await ctx.close();
    }
    for (const w of writers) await standUp(w.page);
    await me.goto(`/table/${table}`);
    await standUp(me);
    expect(past).toEqual([]);
  });
}
