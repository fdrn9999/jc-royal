import { expect } from '@playwright/test';
import { idOf, seedHands } from './hand-review-seed';
import { signUp, test } from './helpers';

test('an open page starts anew when another member signs in in this browser, and only then', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const c = await signUp(browser);
  seedHands(await idOf(a.page), await idOf(b.page));
  const page = a.page;
  const other = await c.page.context().cookies();
  const lookAgain = () => page.evaluate(() => void window.dispatchEvent(new Event('focus')));

  await page.goto('/me/hands');
  const list = page.getByTestId('hands-list');
  await expect(list).toBeVisible();

  // The same member, the account read again: the page stays the very same one.
  await list.evaluate((el) => el.setAttribute('data-same', ''));
  await expect(async () => {
    const read = page.waitForResponse((r) => r.url().endsWith('/api/auth/me'), { timeout: 3_000 });
    await lookAgain();
    expect((await read).status()).toBe(200);
  }).toPass({ timeout: 30_000 });
  await expect(page.locator('[data-testid="hands-list"][data-same]')).toBeVisible();

  // As another tab would sign in: this one hears of it when it is looked at again. The answer to a look of the member
  // before renews their cookie, and one still on its way would sign them in again: so it is done until it holds.
  await expect(async () => {
    await page.context().addCookies(other);
    await lookAgain();
    await expect(page.getByTestId('hands-empty')).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(list).toHaveCount(0);
});
