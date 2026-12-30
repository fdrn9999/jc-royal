import { expect, type Locator, type Page } from '@playwright/test';
import { sql } from './analytics-helpers';
import { signUp, test } from './helpers';

/** Fails the matching GET requests until the returned function is called. */
async function failing(page: Page, url: string | RegExp) {
  const handler = (route: Parameters<Parameters<Page['route']>[1]>[0]) =>
    route.request().method() === 'GET' ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"down"}}' }) : route.fallback();
  await page.route(url, handler);
  return () => page.unroute(url, handler);
}

test('a page that cannot load says so and offers a retry, instead of a spinner that never ends; a failed block list never reads as empty', async ({ browser }) => {
  const { page } = await signUp(browser);

  // Messages.
  let restore = await failing(page, '**/api/messages');
  await page.goto('/messages');
  const failed = page.getByTestId('load-failed');
  await expect(failed).toContainText('불러오지 못했습니다');
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await restore();
  await failed.getByTestId('load-failed-retry').click();
  await expect(failed).toHaveCount(0);
  await expect(page.getByTestId('message').first().or(page.getByText(/쪽지가 없습니다|No messages/))).toBeVisible();

  // The board list.
  restore = await failing(page, /\/api\/board\/posts\?/);
  await page.goto('/board');
  await expect(failed).toBeVisible();
  await restore();
  await failed.getByTestId('load-failed-retry').click();
  await expect(failed).toHaveCount(0);
  // The list itself came back (the write button sits in the header whatever the list does). One of the union, as a
  // board with both notices and posts matches more than one.
  await expect(page.getByTestId('post-row').or(page.getByTestId('notice-row')).or(page.getByText(/아직 글이 없습니다|No posts yet/)).first()).toBeVisible();
  await expect(page.getByRole('progressbar')).toHaveCount(0);

  // A post that is gone is "not found", not a retry.
  await page.goto('/board/no-such-post');
  await expect(page.getByText(/찾을 수 없|not found/i)).toBeVisible();
  await expect(failed).toHaveCount(0);

  // Friend settings: the block list that failed is not "you have blocked nobody".
  restore = await failing(page, '**/api/blocks');
  await page.goto('/friends/settings');
  const blocks = page.getByTestId('blocks-failed');
  await expect(blocks).toBeVisible();
  await expect(page.getByText('차단한 플레이어가 없습니다.')).toHaveCount(0);
  await expect(page.getByTestId('settings-friend-requests')).toBeVisible();
  await restore();
  await blocks.getByTestId('blocks-failed-retry').click();
  await expect(page.getByText('차단한 플레이어가 없습니다.')).toBeVisible();

  // A hand that could not load offers a retry; one that is not there is not found.
  await page.goto('/me/hands/no-such-hand');
  await expect(page.getByText(/찾을 수 없|not found/i)).toBeVisible();
});

/** Same-origin JSON call with the page's session. */
async function call<T>(page: Page, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([p, b]) => {
      const r = await fetch(p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      return (await r.json()) as T;
    },
    [path, body] as const,
  );
}

/** What the page shows around `part`, at a desktop and at a phone width. */
async function shots(page: Page, name: string, part: Locator) {
  const middle = () => part.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await middle();
  await page.screenshot({ path: `test-results/${name}-desktop.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  await middle();
  await page.screenshot({ path: `test-results/${name}-390.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('my page: the figures of a period, their trend and a list that failed are each tried again in place, and a list being read says so', async ({ browser }) => {
  const { page } = await signUp(browser);

  // The statistics are there; a shorter period and the trend are not.
  const figures = await failing(page, /\/api\/me\/stats\?days=/);
  const trend = await failing(page, /\/api\/me\/stats\/trend\?/);
  await page.goto('/me?tab=history');
  await expect(page.getByTestId('stats')).toHaveAttribute('data-days', 'all');
  const trendFailed = page.getByTestId('trend-failed');
  await expect(trendFailed).toContainText('불러오지 못했습니다');
  await page.getByTestId('stats-days-7').click();
  const figuresFailed = page.getByTestId('stats-failed');
  await expect(figuresFailed).toBeVisible();
  await expect(trendFailed).toBeVisible();
  await shots(page, 'me-stats-failed', figuresFailed);

  // Pressed while it still fails: it says so again.
  await figuresFailed.getByTestId('stats-failed-retry').click();
  await expect(figuresFailed).toBeVisible();
  await figures();
  await figuresFailed.getByTestId('stats-failed-retry').click();
  await expect(page.getByTestId('stats')).toHaveAttribute('data-days', '7');
  await expect(figuresFailed).toHaveCount(0);
  // Each has its own: the trend was not read again with them.
  await expect(trendFailed).toBeVisible();
  await trend();
  await trendFailed.getByTestId('trend-failed-retry').click();
  await expect(page.getByTestId('stats-trend')).toContainText('이 기간에 플레이한 핸드가 없습니다.');
  await expect(trendFailed).toHaveCount(0);

  // The ledger: a panel with only its title said nothing while it was read, on the first read and on a retry.
  const ledger = /\/api\/me\/ledger/;
  const restore = await failing(page, ledger);
  await page.goto('/me');
  const panel = page.locator('section', { has: page.getByTestId('ledger') });
  await expect(panel.getByTestId('load-failed')).toBeVisible();
  let answer!: () => void;
  const answered = new Promise<void>((r) => (answer = r));
  await restore();
  await page.route(ledger, async (route) => {
    await answered;
    await route.fallback();
  });
  await panel.getByTestId('load-failed-retry').click();
  await expect(panel.getByRole('progressbar', { name: '불러오는 중…' })).toBeVisible();
  await expect(panel.getByTestId('load-failed')).toHaveCount(0);
  await shots(page, 'me-ledger-loading', panel);
  answer();
  await expect(page.getByTestId('ledger').locator('li').first()).toBeVisible();
  await expect(panel.getByRole('progressbar')).toHaveCount(0);
});

test('the bell and the dialogs that read a list offer a retry where it failed, and keep saying why an action was refused', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const bId = (await call<{ id: string }>(b.page, '/api/auth/me')).id;
  const aId = (await call<{ id: string }>(page, '/api/auth/me')).id;
  await call(page, '/api/friends/requests', { userId: bId });
  await call(b.page, `/api/friends/${aId}/accept`, {});

  // The bell's panel.
  let restore = await failing(page, /\/api\/notifications(\?|$)/);
  await page.goto('/friends');
  await page.getByTestId('bell').click();
  const bell = page.getByTestId('bell-failed');
  await expect(bell).toContainText('알림을 불러오지 못했습니다.');
  await expect(page.getByTestId('bell-see-all')).toBeVisible();
  await shots(page, 'bell-failed', bell);
  await restore();
  await bell.getByTestId('bell-failed-retry').click();
  await expect(page.getByTestId('bell-panel').getByTestId('inbox-item').first()).toBeVisible();
  await expect(bell).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Inviting a friend to a table: the list of tables.
  await expect(page.getByTestId('friend-item')).toBeVisible();
  restore = await failing(page, '**/api/tables');
  await page.getByTestId('friend-invite').click();
  const picker = page.getByTestId('invite-picker');
  const tables = picker.getByTestId('invite-failed');
  await expect(tables).toBeVisible();
  await expect(picker.getByRole('alert')).toHaveCount(1);
  await shots(page, 'invite-failed', tables);
  await restore();
  await tables.getByTestId('invite-failed-retry').click();
  await expect(picker.getByTestId('invite-table').first()).toBeVisible();
  await expect(tables).toHaveCount(0);
  // An invite that is refused says why under the list, which stays.
  await page.route('**/api/friends/*/invite', (r) => r.fulfill({ status: 429, json: { error: { code: 'rate_limited', message: 'slow down' } } }));
  await picker.getByTestId('invite-table').filter({ hasText: 'E2E Together' }).click();
  await expect(picker.getByRole('alert')).toHaveText('요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.');
  await expect(picker.getByTestId('invite-table').first()).toBeVisible();
  await expect(tables).toHaveCount(0);

  // A private tournament: the formats to choose from.
  restore = await failing(page, '**/api/tournaments/private/templates');
  await page.goto('/tournaments');
  await page.getByTestId('tn-private-open').click();
  const formats = page.getByTestId('tn-private-failed');
  await expect(formats).toBeVisible();
  await expect(page.getByTestId('tn-private-create')).toBeDisabled();
  await shots(page, 'tn-private-failed', formats);
  await restore();
  await formats.getByTestId('tn-private-failed-retry').click();
  await expect(page.getByTestId('tn-private-template').first().or(page.getByText('지금 열 수 있는 형식이 없습니다.'))).toBeVisible();
  await expect(formats).toHaveCount(0);

  // Inviting friends to a tournament: the friends.
  const id = Array.from({ length: 12 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
  sql(
    `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms,
                              tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start)
     VALUES ('${id}', 'E2E 재시도 ${id.slice(0, 5)}', 'registering', 9, 2, 1500, '[{"sb":10,"bb":20},{"sb":15,"bb":30}]', 300000, 20, 1, 30000, 60000, 10000, 10, 5000, 0, 0, 0)`,
  );
  await page.goto(`/tournaments/${id}`);
  await expect(page.getByTestId('tn-invite')).toBeVisible();
  restore = await failing(page, '**/api/friends');
  await page.getByTestId('tn-invite').click();
  const friends = page.getByTestId('tn-invite-failed');
  await expect(friends).toBeVisible();
  await shots(page, 'tn-invite-failed', friends);
  await restore();
  await friends.getByTestId('tn-invite-failed-retry').click();
  await expect(page.getByTestId('tn-invite-friend').filter({ hasText: b.nickname })).toBeVisible();
  await expect(friends).toHaveCount(0);
});
