import { expect, type Page } from '@playwright/test';
import { previousSeason, seasonOf, seasonRange } from '@jc/types';
import { sql } from './analytics-helpers';
import { playOneHand, signUp, sitWith, test, uid, widerThanDevice } from './helpers';

/** Same-origin JSON call with the page's session. */
async function call<T = any>(page: Page, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([p, b]) => {
      const r = await fetch(p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      return (await r.json()) as T;
    },
    [path, body] as const,
  );
}

/** Nothing scrolls sideways and the card's panels stay inside the screen. */
async function fits(page: Page, width: number) {
  expect(await widerThanDevice(page)).toBe(false);
  for (const id of ['card-achievements', 'card-stats']) {
    const b = (await page.getByTestId(id).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(width);
  }
}

test('profile card, friend table alert and leaderboard: what a member chose to show, on a phone and a desktop', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await signUp(browser, { mobile: true });
  const b = await signUp(browser);
  const aId = (await call<{ id: string }>(a.page, '/api/auth/me')).id;
  const bId = (await call<{ id: string }>(b.page, '/api/auth/me')).id;
  await call(b.page, '/api/friends/requests', { userId: aId });
  await call(a.page, `/api/friends/${bId}/accept`, {});

  // Stats start hidden from others; A turns them on in the friends settings.
  await b.page.goto(`/players/${aId}`);
  await expect(b.page.getByTestId('player-card')).toContainText(a.nickname);
  await expect(b.page.getByTestId('card-stats')).toHaveCount(0);
  await expect(b.page.getByTestId('card-only-me')).toHaveCount(0);
  await a.page.goto('/friends/settings');
  await expect(a.page.getByTestId('settings-show-stats')).not.toBeChecked();
  await expect(a.page.getByTestId('settings-show-achievements')).toBeChecked();
  await expect(a.page.getByTestId('settings-share-table')).toBeChecked();
  await expect(a.page.getByTestId('settings-show-ranking')).toBeChecked();
  const saved = a.page.waitForResponse((r) => r.url().endsWith('/api/friends/settings') && r.request().method() === 'PATCH' && r.ok());
  // The switch follows the server (as the other settings do): it turns on when the save comes back.
  await a.page.getByTestId('settings-show-stats').click();
  await saved;
  await expect(a.page.getByTestId('settings-show-stats')).toBeChecked();
  expect(await widerThanDevice(a.page)).toBe(false);
  await a.page.screenshot({ path: 'test-results/players-settings-390.png', animations: 'disabled', fullPage: true });

  // A sits at a public table: B's bell gets the friend's table, and the item opens it.
  await b.page.goto('/');
  // The welcome 쪽지 and A's acceptance are read first, so the friend's table is the only unread item.
  await call(b.page, '/api/notifications/read', { all: true });
  await expect(b.page.getByTestId('bell-badge')).toHaveCount(0);
  await sitWith(a.page, 'e2e-card', 1000);
  await expect(b.page.getByTestId('bell-badge')).toHaveText('1', { timeout: 40_000 });
  await b.page.getByTestId('bell').click();
  const item = b.page.getByTestId('bell-panel').getByTestId('inbox-item').first();
  await expect(item).toContainText(a.nickname);
  await expect(item).toContainText('E2E Card');
  await b.page.screenshot({ path: 'test-results/players-friend-table-bell.png', animations: 'disabled' });
  await item.click();
  await expect(b.page).toHaveURL(/\/table\/e2e-card$/);

  // One hand together: both have played their first hand.
  await sitWith(b.page, 'e2e-card', 1000);
  await playOneHand(a.page, b.page);

  await b.page.goto(`/players/${aId}`);
  await expect(b.page.locator('[data-testid="card-achievement"][data-code="first_hand"]')).toHaveAttribute('data-earned', '', { timeout: 15_000 });
  await expect(b.page.getByTestId('card-stats')).toContainText('1');
  await b.page.screenshot({ path: 'test-results/players-card-desktop.png', animations: 'disabled', fullPage: true });

  // A's own card from the profile page, on phones of every size and one on its side.
  await a.page.goto('/me');
  await a.page.getByTestId('me-card').click();
  await expect(a.page).toHaveURL(new RegExp(`/players/${aId}$`));
  await expect(a.page.getByTestId('card-privacy')).toBeVisible();
  await expect(a.page.locator('[data-testid="card-achievement"][data-earned]')).not.toHaveCount(0);
  await fits(a.page, 390);
  await a.page.screenshot({ path: 'test-results/players-card-390.png', animations: 'disabled', fullPage: true });
  for (const [w, h] of [
    [320, 568],
    [360, 640],
    [844, 390],
  ] as const) {
    await a.page.setViewportSize({ width: w, height: h });
    await fits(a.page, w);
    await a.page.screenshot({ path: `test-results/players-card-${w}x${h}.png`, animations: 'disabled', fullPage: true });
  }

  // The leaderboard: from the tournaments page, this month first, earlier months with the arrow.
  await a.page.setViewportSize({ width: 390, height: 844 });
  await a.page.goto('/tournaments');
  await a.page.getByTestId('tn-leaderboard').click();
  await expect(a.page).toHaveURL(/\/leaderboard$/);
  const season = a.page.getByTestId('board-season');
  await expect(season).toBeVisible();
  const now = await season.textContent();
  await a.page.getByTestId('board-prev').click();
  await expect(season).not.toHaveText(now!);
  expect(await widerThanDevice(a.page)).toBe(false);
  await a.page.setViewportSize({ width: 320, height: 568 });
  expect(await widerThanDevice(a.page)).toBe(false);
  await a.page.screenshot({ path: 'test-results/players-leaderboard-320.png', animations: 'disabled', fullPage: true });
  await b.page.setViewportSize({ width: 1920, height: 1080 });
  await b.page.goto('/leaderboard');
  await expect(b.page.getByTestId('board-season')).toBeVisible();
  await b.page.screenshot({ path: 'test-results/players-leaderboard-1920.png', animations: 'disabled' });
});

test('profile: the arrow of a card opened by its address leads to the leaderboard; opened from a page, back to that page as it was', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const me = await call<{ id: string; nickname: string }>(page, '/api/auth/me');
  const friend = (await call<{ id: string }>(b.page, '/api/auth/me')).id;
  await call(b.page, '/api/friends/requests', { userId: me.id });
  await call(page, `/api/friends/${friend}/accept`, {});
  const arrow = (p: Page) => p.getByTestId('player-card').locator('header').locator('a, button');

  // A new tab: no page of the site is behind this one.
  const tab = await page.context().newPage();
  await tab.goto(`/players/${me.id}`);
  await arrow(tab).click();
  await expect(tab).toHaveURL('/leaderboard');
  await expect(tab.getByTestId('leaderboard')).toBeVisible();
  await tab.close();

  // A season with one ranked member, which would take several finished tournaments.
  const row = { rank: 1, user: { id: me.id, nickname: me.nickname, avatarUrl: null }, tournaments: 5, wins: 1, score: 600 };
  await page.route(
    (url) => url.pathname === '/api/leaderboard',
    (r) => r.fulfill({ json: { season: new URL(r.request().url()).searchParams.get('season'), from: 0, to: 0, rows: [row], ranked: 1, me: null, hidden: false } }),
  );
  for (const [from, link, id] of [
    ['/me?tab=activity', 'me-card', me.id],
    ['/friends/settings', 'settings-my-card', me.id],
    [`/friends/${friend}`, 'dm-card', friend],
    ['/leaderboard', 'board-row', me.id],
  ] as const) {
    await page.goto(from);
    await page.getByTestId(link).click();
    await expect(page).toHaveURL(`/players/${id}`);
    await expect(arrow(page)).toHaveAccessibleName('뒤로');
    await arrow(page).click();
    await expect(page).toHaveURL(from);
    // It was the browser's back, so forward leads to the card again.
    await page.goForward();
    await expect(page).toHaveURL(`/players/${id}`);
  }
});

test('leaderboard: the season chosen is in the address, so a card opened from it and a reload lead back to that season', async ({ browser }) => {
  const [a, b, c] = [await signUp(browser), await signUp(browser), await signUp(browser)];
  const page = a.page;
  const ids: string[] = [];
  for (const m of [a, b, c]) ids.push((await call<{ id: string }>(m.page, '/api/auth/me')).id);
  const now = seasonOf(Date.now());
  const last = previousSeason(now);
  const at = seasonRange(last).from + 86_400_000;
  const tn = uid('lb').toLowerCase();
  sql(
    `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms,
                              tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start, created_at, updated_at, finished_at, winner_id)
     VALUES ('${tn}', '${tn}', 'finished', 6, 2, 1500, '[]', 60000, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, ${at}, ${at}, ${at}, '${ids[0]}');
     INSERT INTO tournament_entries (tournament_id, user_id, status, place, registered_at)
     VALUES ${ids.map((id, i) => `('${tn}', '${id}', '${i === 0 ? 'won' : 'eliminated'}', ${i + 1}, ${at - 60_000})`).join(', ')};`,
  );
  const season = page.getByTestId('board-season');
  const mine = page.getByTestId('leaderboard').locator(`a[href="/players/${ids[0]}"]`);

  await page.goto('/leaderboard');
  const current = (await season.textContent())!;
  await page.getByTestId('board-prev').click();
  await expect(page).toHaveURL(`/leaderboard?season=${last}`);
  await expect(season).not.toHaveText(current);
  const chosen = (await season.textContent())!;
  await mine.first().click();
  await expect(page).toHaveURL(`/players/${ids[0]}`);
  await page.getByTestId('player-card').locator('header').locator('a, button').click();
  await expect(page).toHaveURL(`/leaderboard?season=${last}`);
  await expect(season).toHaveText(chosen);
  await page.reload();
  await expect(season).toHaveText(chosen);

  // This month needs no season in the address, and one that is none, or still to come, is this month.
  await page.getByRole('button', { name: /^(다음 시즌|Next season)$/ }).click();
  await expect(page).toHaveURL('/leaderboard');
  await expect(season).toHaveText(current);
  for (const bad of ['2026-13', 'x', '9999-01']) {
    await page.goto(`/leaderboard?season=${bad}`);
    await expect(season, bad).toHaveText(current);
    await expect(page.getByTestId('board-failed'), bad).toHaveCount(0);
  }
});
