import { expect } from '@playwright/test';
import { signUp, test } from './helpers';

const OPENSSF = 'https://www.bestpractices.dev/projects/17462';

test('footer trust badges: only what holds, each linking to how it is so', async ({ page, browser }) => {
  // Signed out: the sign-in page shows them under the play-money line.
  await page.goto('/login');
  const badges = page.getByTestId('trust-badges');
  await expect(badges).toBeVisible();
  const openssf = badges.getByTestId('trust-openssf');
  await expect(openssf).toHaveText(/OpenSSF Best Practices\s*통과/);
  await expect(openssf).toHaveAttribute('href', OPENSSF);
  await expect(openssf).toHaveAttribute('target', '_blank');
  await expect(openssf).toHaveAttribute('rel', /noopener/);
  await expect(badges.getByTestId('trust-rng')).toHaveText('암호학적 보안 난수');
  await expect(badges.getByTestId('trust-play-money')).toHaveText('플레이 머니 전용');
  // Nothing the site does not have: no Provably Fair, and no secure connection over plain HTTP (this test server).
  await expect(badges).not.toContainText(/provably/i);
  expect(await page.evaluate(() => location.protocol)).toBe('http:');
  await expect(badges.getByTestId('trust-secure')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/trust-login.png', fullPage: true });

  // Each badge opens its own section of /trust.
  await badges.getByTestId('trust-rng').click();
  await expect(page).toHaveURL(/\/trust#rng$/);
  const rng = page.locator('section#rng');
  await expect(rng).toBeInViewport();
  await expect(rng).toContainText('crypto.getRandomValues');
  await expect(rng).toContainText('Provably Fair');
  await expect(rng.getByRole('link', { name: /셔플 소스 코드/ })).toHaveAttribute('href', /packages\/poker-engine\/src\/deck\.ts$/);
  await expect(page.locator('section#openssf').getByRole('link', { name: /bestpractices\.dev/ })).toHaveAttribute('href', OPENSSF);
  await page.screenshot({ path: 'test-results/trust-page-ko.png', fullPage: true });
  await page.getByRole('button', { name: 'EN' }).click();
  await expect(page.getByTestId('trust-page').getByRole('heading', { level: 1 })).toHaveText('Trust & security');
  await expect(page.locator('section#play-money')).toContainText('no cash value');

  // Signed in: every page's footer has them too.
  const { page: me } = await signUp(browser);
  const footer = me.getByTestId('trust-badges');
  await footer.scrollIntoViewIfNeeded();
  await expect(footer).toBeVisible();
  await footer.getByTestId('trust-play-money').click();
  await expect(me).toHaveURL(/\/trust#play-money$/);
  await expect(me.locator('section#play-money')).toBeInViewport();
});
