import { expect, type Locator } from '@playwright/test';
import { signUp, test } from './helpers';

/**
 * The turn bar is one CSS animation set from the server's clock when it is drawn (Seat.tsx TimerBar), not a state
 * ticking on the page. A table opened before that clock is measured (a device whose clock is ahead, the status answer
 * late) draws it from the device's clock; when the measure lands, the bar must start again from the room's time, on the
 * acting seat and on the action dock alike.
 */
test("turn clock: a bar drawn before the server clock is measured moves to the room's time when the measure comes", async ({ browser }) => {
  const { page } = await signUp(browser);
  const ctx = page.context();
  // This device's clock runs 45 s ahead of the server's; the room gives 60 s a turn.
  await ctx.addInitScript(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + 45_000;
  });
  let release!: () => void;
  const measured = new Promise<void>((r) => (release = r));
  await ctx.route('**/api/service/status', async (route) => {
    await measured;
    await route.continue().catch(() => {});
  });

  await page.goto('/table/e2e-clock?sit=1');
  await page.getByTestId('buyin-confirm').click();
  const dock = page.getByTestId('dock-timer').locator('.jc-timer-fill');
  const seat = page.getByTestId('turn-timer').locator('.jc-timer-fill');
  await expect(dock).toBeVisible({ timeout: 45_000 });
  const at = async (l: Locator) => Number.parseFloat(await l.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--turn-at')));

  // Not measured yet: by the device's clock 45 of the 60 seconds are gone, the last quarter (red).
  expect(await at(dock)).toBeLessThanOrEqual(-44_000);
  expect(await at(seat)).toBeLessThanOrEqual(-44_000);
  await expect(dock).toHaveAttribute('data-phase', '2');
  await expect(seat).toHaveAttribute('data-phase', '2');

  release();
  // Measured: both bars start again from where the room's turn really is, seconds in. The held answer's measure can be
  // off by half the hold (its round trip), so the page takes another 5 s later (service.ts REMEASURE_MS), well within
  // these polls; each new measure draws the bars again.
  await expect.poll(() => at(dock), { timeout: 15_000 }).toBeGreaterThan(-20_000);
  await expect.poll(() => at(seat), { timeout: 15_000 }).toBeGreaterThan(-20_000);
  // Seconds into a 60-second turn: gold again (no phase), on both.
  await expect(dock).not.toHaveAttribute('data-phase', /./);
  await expect(seat).not.toHaveAttribute('data-phase', /./);
});
