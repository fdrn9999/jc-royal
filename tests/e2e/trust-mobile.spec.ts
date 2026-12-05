import { expect } from '@playwright/test';
import { signUp, test, widerThanDevice } from './helpers';

test('mobile: the trust badges wrap inside the phone, tappable, above the bottom bar', async ({ page, browser }) => {
  await page.goto('/login');
  const badges = page.getByTestId('trust-badges');
  await expect(badges).toBeVisible();
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(300);
    expect(await widerThanDevice(page), `login at ${width}px`).toBe(false);
    for (const link of await badges.getByRole('link').all()) {
      const box = (await link.boundingBox())!;
      expect(box.x, `${await link.textContent()} at ${width}px`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${await link.textContent()} at ${width}px`).toBeLessThanOrEqual(width);
      expect(box.height).toBeGreaterThanOrEqual(40);
    }
    await page.screenshot({ path: `test-results/trust-mobile-login-${width}.png`, fullPage: true });
  }
  await badges.getByTestId('trust-rng').tap();
  await expect(page).toHaveURL(/\/trust#rng$/);
  await expect(page.locator('section#rng')).toBeInViewport();
  expect(await widerThanDevice(page)).toBe(false);
  await page.screenshot({ path: 'test-results/trust-mobile-page.png', fullPage: true });

  // Signed in: the footer's badges are not under the fixed bottom navigation when scrolled to.
  const { page: me } = await signUp(browser, { mobile: true });
  const footer = me.getByTestId('trust-badges');
  await footer.scrollIntoViewIfNeeded();
  await me.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await me.waitForTimeout(300);
  for (const link of await footer.getByRole('link').all()) {
    const box = (await link.boundingBox())!;
    const hit = await me.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid^="trust-"]')?.getAttribute('data-testid') ?? null, [box.x + box.width / 2, box.y + box.height / 2]);
    expect(hit, `${await link.textContent()} is not covered`).toBe(await link.getAttribute('data-testid'));
  }
  expect(await widerThanDevice(me)).toBe(false);
  await me.screenshot({ path: 'test-results/trust-mobile-lobby.png' });
});
