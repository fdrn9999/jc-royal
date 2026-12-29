import { expect, type Page } from '@playwright/test';
import { signUp, test, widerThanDevice } from './helpers';
import { idOf } from './hand-review-seed';
import { seedKinds } from './stats-filter-seed';

/** The number on the "hands played" card of the panel. */
const played = (page: Page) => page.getByTestId('stats').locator('.jc-stat', { hasText: '플레이 핸드' }).locator('.font-mono');

for (const mobile of [false, true]) {
  test(`${mobile ? 'phone' : 'desktop'}: my statistics by blind and by kind of game`, async ({ browser }) => {
    const { page } = await signUp(browser, { mobile });
    seedKinds(await idOf(page));
    const asked: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith('/api/me/stats')) asked.push(u.pathname.slice('/api/me/'.length) + u.search.replace(/tz=-?\d+/, 'tz='));
    });
    await page.goto('/me?tab=history');
    const stats = page.getByTestId('stats');

    // Every cash hand: no tournament hand is in it, and no note about blinds while no blind is chosen.
    await expect(stats).toHaveAttribute('data-blind', 'all');
    await expect(played(page)).toHaveText('6');
    await expect(page.getByTestId('stats-blind')).toContainText(/전체.*BB 10.*BB 2,000/);
    await expect(page.getByTestId('stats-blind-unknown')).toHaveCount(0);

    // One blind: its hands only, and the hands left out are named.
    await page.getByTestId('stats-blind-2000').click();
    await expect(stats).toHaveAttribute('data-blind', '2000');
    await expect(played(page)).toHaveText('2');
    await expect(stats).toContainText('-4,000');
    await expect(page.getByTestId('stats-blind-unknown')).toHaveText('블라인드 기록이 없는 1핸드는 빠져 있습니다.');
    await expect(page.getByTestId('stats-trend-summary')).toContainText('-4,000');
    expect(asked).toContain('stats?bb=2000');
    expect(asked).toContain('stats/trend?days=90&tz=&bb=2000');
    expect(await widerThanDevice(page)).toBe(false);
    await page.getByTestId('stats-period').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/stats-filter-blind-${mobile ? 'phone' : 'desktop'}.png`, animations: 'disabled' });

    // The period keeps the blind.
    await page.getByTestId('stats-days-30').click();
    await expect(stats).toHaveAttribute('data-days', '30');
    await expect(stats).toHaveAttribute('data-blind', '2000');
    await expect(played(page)).toHaveText('2');

    // The SNG: its own hands, no blinds to choose and no chips won or lost, in the figures, the positions or the trend.
    await page.getByTestId('stats-scope-sng').click();
    await expect(stats).toHaveAttribute('data-scope', 'sng');
    await expect(played(page)).toHaveText('2');
    await expect(page.getByTestId('stats-blind')).toHaveCount(0);
    await expect(stats).not.toContainText(/900|손익/);
    await expect(page.getByTestId('stats-trend-metric-net')).toHaveCount(0);
    await expect(page.getByTestId('stats-trend-summary')).toHaveText('2핸드');
    await expect(page.getByTestId('stats-trend-metric-hands')).toHaveAttribute('aria-checked', 'true');
    expect(await widerThanDevice(page)).toBe(false);
    await page.getByTestId('stats-period').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/stats-filter-sng-${mobile ? 'phone' : 'desktop'}.png`, fullPage: true, animations: 'disabled' });

    // Back to ordinary tables: every blind again.
    await page.getByTestId('stats-scope-cash').click();
    await page.getByTestId('stats-days-all').click();
    await expect(stats).toHaveAttribute('data-blind', 'all');
    await expect(played(page)).toHaveText('6');
  });
}

test('my statistics offer neither a blind nor a kind of game to a member with nothing to choose from', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/me?tab=history');
  await expect(page.getByTestId('stats')).toBeVisible();
  await expect(page.getByTestId('stats-period')).toBeVisible();
  await expect(page.getByTestId('stats-scope')).toHaveCount(0);
  await expect(page.getByTestId('stats-blind')).toHaveCount(0);
});
