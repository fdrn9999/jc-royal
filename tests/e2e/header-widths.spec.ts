import { expect, type Page } from '@playwright/test';
import { signUp, test, widerThanDevice } from './helpers';

/**
 * The signed-in header between the phone layout (bottom tabs below 640px) and a wide window. Six links plus the
 * wordmark, balance, inbox, language switch, settings and logout did not fit there: Korean labels broke one letter a
 * line and in English the page grew wider than the window, pushing the settings and logout out of it. From 1280px the
 * six links stand in the side nav instead (the header is then the status bar), held to the same: whole labels, inside
 * the window.
 */
const WIDTHS = [640, 700, 768, 844, 915, 1024, 1280, 1440];
/** Where the side nav takes the links from the header strip (AppShell's WIDE). */
const SIDE_NAV_FROM = 1280;

/**
 * Labels of the header's links and buttons (and the side nav's, when it holds the links) that wrapped onto a second line,
 * and controls that leave the window.
 */
function headerProblems(page: Page) {
  return page.evaluate(() => {
    const row = document.querySelector('header')!.firstElementChild!;
    const side = document.querySelector('[data-testid=side-nav]');
    const shown = (el: Element) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
    // A label wrapped when one of its text nodes lays out on more than one line (a badge beside it is another node).
    const wraps = (el: Element) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!t.textContent!.trim()) continue;
        const r = document.createRange();
        r.selectNodeContents(t);
        if (new Set(Array.from(r.getClientRects(), (x) => Math.round(x.top))).size > 1) return true;
      }
      return false;
    };
    const nav = row.querySelector('[data-testid=header-nav]');
    const controls = [...Array.from(row.querySelectorAll('a,button')), ...Array.from(side?.querySelectorAll('a') ?? [])].filter(shown);
    return {
      wrapped: controls.filter(wraps).map((el) => el.textContent!.trim()),
      // A link scrolled out of the strip is clipped by it, not outside the window.
      outside: controls
        .filter((el) => !nav?.contains(el))
        .filter((el) => {
          const x = el.getBoundingClientRect();
          return x.left < 0 || x.right > window.innerWidth;
        })
        .map((el) => el.textContent!.trim() || el.getAttribute('aria-label')),
    };
  });
}

async function checkWidths(page: Page, lang: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 700 });
    await expect(page.getByTestId(width >= SIDE_NAV_FROM ? 'side-nav' : 'header-nav')).toBeVisible();
    if (width >= SIDE_NAV_FROM) await expect(page.getByTestId('side-nav').getByRole('link')).toHaveCount(6);
    expect(await widerThanDevice(page), `${lang} ${width}px: page wider than the window`).toBe(false);
    expect(await headerProblems(page), `${lang} ${width}px`).toEqual({ wrapped: [], outside: [] });
    await expect(page.getByTestId('settings-open')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('inbox-link')).toBeInViewport({ ratio: 1 });
  }
}

test('header between the phone layout and a wide window: no wrapped label, nothing outside the window, every link reachable', async ({ browser }) => {
  const { page } = await signUp(browser);
  await checkWidths(page, 'ko');

  // Narrow: the strip scrolls, and the last link reached with Tab comes fully into it.
  await page.setViewportSize({ width: 640, height: 700 });
  const nav = page.getByTestId('header-nav');
  const last = nav.getByRole('link').last();
  for (let i = 0; i < 20 && !(await last.evaluate((a) => a === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(last).toBeFocused();
  const [n, a] = [(await nav.boundingBox())!, (await last.boundingBox())!];
  expect(a.x).toBeGreaterThanOrEqual(n.x);
  expect(a.x + a.width).toBeLessThanOrEqual(n.x + n.width);

  // Without the header's language switch and logout, the settings still have both.
  await page.setViewportSize({ width: 844, height: 700 });
  await expect(page.getByRole('button', { name: 'EN', exact: true })).toBeHidden();
  await page.getByTestId('settings-open').click();
  await expect(page.getByLabel('언어')).toBeVisible();
  await expect(page.getByTestId('settings-logout')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-logout')).toBeHidden();

  // English labels are the longer ones.
  await page.setViewportSize({ width: 1440, height: 900 });
  await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/auth/me') && r.request().method() === 'PATCH'), page.getByRole('button', { name: 'EN', exact: true }).click()]);
  await expect(page.getByTestId('side-nav')).toContainText('Tournaments');
  await checkWidths(page, 'en');
  await page.setViewportSize({ width: 844, height: 700 });
  await page.screenshot({ path: test.info().outputPath('header-844-en.png'), clip: { x: 0, y: 0, width: 844, height: 64 } });
});

test("header strip on a phone on its side: the current page's link is whole in it, as the phone turns and on each new page", async ({ browser }) => {
  const { page } = await signUp(browser, { mobile: true });
  const nav = page.getByTestId('header-nav');
  const whole = async () => {
    const n = (await nav.boundingBox())!;
    const a = (await nav.locator('[aria-current=page]').boundingBox())!;
    return a.x >= n.x - 0.5 && a.x + a.width <= n.x + n.width + 0.5;
  };
  await page.goto('/me');
  await expect(nav).toBeHidden();
  // Turned on its side, the strip shows, cut short: the last link, the page's own, was cut in half.
  for (const [w, h] of [[667, 375], [640, 360]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await expect(nav).toBeVisible();
    expect(await nav.evaluate((s) => s.scrollWidth > s.clientWidth), `${w}px: the strip is cut short`).toBe(true);
    await expect.poll(whole, `${w}px: 마이페이지 whole`).toBe(true);
  }
  await page.screenshot({ path: test.info().outputPath('header-640-me.png'), clip: { x: 0, y: 0, width: 640, height: 64 } });
  // The first link, then back: each page's link comes whole into the strip, which went to its start meanwhile.
  await nav.getByRole('link', { name: '로비' }).tap();
  await expect(page).toHaveURL('/');
  await expect.poll(whole, 'the lobby whole').toBe(true);
  await page.goBack();
  await expect(page).toHaveURL('/me');
  await expect.poll(whole, 'back on My Page, its link whole').toBe(true);
});
