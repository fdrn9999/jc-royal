// Requests nothing comes back for (a phone that changed network without noticing, a hotspot's own sign-in page): a read
// is given up after 30 s of silence (apps/web/src/lib/api.ts), so no page waits for ever and no poll stops for good.
// The page's clock is moved by the test instead of waiting.
import { expect, type Page } from '@playwright/test';
import { signUp, test } from './helpers';

/** Leaves the reads of `path` unanswered while `hold` is set; `n` counts them. Reads asked after it is cleared go through. */
async function unanswered(page: Page, path: string | RegExp, hold = true) {
  const s = { hold, n: 0 };
  await page.route(
    (u) => (typeof path === 'string' ? u.pathname === path : path.test(u.pathname + u.search)),
    (route) => {
      if (route.request().method() !== 'GET' || !s.hold) return route.fallback();
      s.n += 1;
    },
  );
  return s;
}

/** The page's clock stands still from here on, moved only by the test. */
async function stopClock(page: Page) {
  await page.clock.pauseAt(Date.now() + 2_000);
  await page.waitForTimeout(300);
}

/** Moves the clock past the time limit of a read asked `asked` ms ago or later, and lets the page take note. */
async function giveUp(page: Page, asked = 0) {
  await page.clock.runFor(31_000 - asked);
  await page.waitForTimeout(300);
}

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
const idOf = async (page: Page) => (await call<{ id: string }>(page, '/api/auth/me')).id;

test('start-up: an account read that is never answered ends the start screen, and the page opens once the account can be read', async ({ browser }) => {
  const { page: first } = await signUp(browser);
  const page = await first.context().newPage();
  const account = await unanswered(page, '/api/auth/me');
  await page.clock.install();
  await page.goto('/');
  await expect.poll(() => account.n).toBeGreaterThan(0);
  // The start screen offers nothing; a slow answer still has time.
  await page.clock.runFor(20_000);
  await expect(page.locator('#root button')).toHaveCount(0);

  await giveUp(page);
  // What an account that could not be read shows: the notice with its retry, or the sign-in page.
  await expect(page.locator('#root button').first()).toBeVisible();

  account.hold = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByTestId('bell')).toBeVisible();
});

test('a page whose list is never answered says it could not load, with a retry', async ({ browser }) => {
  const { page } = await signUp(browser);
  const list = await unanswered(page, '/api/messages');
  await page.clock.install();
  await page.goto('/messages');
  await expect(page.getByRole('progressbar')).toBeVisible();
  await page.clock.runFor(20_000);
  await expect(page.getByRole('progressbar')).toBeVisible();

  await giveUp(page);
  const failed = page.getByTestId('load-failed');
  await expect(failed).toContainText('불러오지 못했습니다');
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  list.hold = false;
  await failed.getByTestId('load-failed-retry').click();
  await expect(page.getByTestId('message').first().or(page.getByText('쪽지가 없습니다'))).toBeVisible();
});

test('the tournament list says when it is never answered, though it asks again meanwhile', async ({ browser }) => {
  const { page: first } = await signUp(browser);
  const page = await first.context().newPage();
  // Without the realtime socket the list is asked for every 15 s: sooner than a read is given up.
  await page.routeWebSocket(/\/ws\/realtime/, (ws) => ws.close());
  const list = await unanswered(page, '/api/tournaments');
  await page.clock.install();
  await page.goto('/tournaments');
  const spinner = page.locator('main .animate-spin');
  const failed = page.getByTestId('tn-error');
  await expect(spinner).toBeVisible();
  await stopClock(page);
  await page.clock.runFor(20_000);
  await expect.poll(() => list.n).toBeGreaterThan(1);
  await expect(failed).toHaveCount(0);
  // The other tab is asked for anew: what the tab left was waiting for is not its failure.
  await page.getByTestId('tn-tab-ended').click();
  await giveUp(page, 15_000);
  await expect(spinner).toBeVisible();
  await expect(failed).toHaveCount(0);
  await page.getByTestId('tn-tab-active').click();
  await giveUp(page);
  await expect(failed).toContainText('불러오지 못했습니다');
  await expect(spinner).toHaveCount(0);
  list.hold = false;
  await failed.getByRole('button', { name: '다시 시도' }).click();
  await expect(page.getByTestId('tn-list').or(page.getByTestId('tn-empty'))).toBeVisible();
  // A list on screen that is no longer answered for says so too, until it is.
  list.hold = true;
  await page.clock.runFor(15_000);
  await giveUp(page);
  await expect(page.getByTestId('tn-stale')).toBeVisible();
  list.hold = false;
  await page.clock.runFor(15_000);
  await expect(page.getByTestId('tn-stale')).toHaveCount(0);
});

test('a tournament page says when it is never answered, though it asks again meanwhile', async ({ browser }) => {
  const { page: first } = await signUp(browser);
  const page = await first.context().newPage();
  // Without the realtime socket it asks every 5 s.
  await page.routeWebSocket(/\/ws\/realtime/, (ws) => ws.close());
  const one = await unanswered(page, '/api/tournaments/nothere00000');
  await page.clock.install();
  await page.goto('/tournaments/nothere00000');
  const failed = page.getByTestId('tn-error');
  await expect(page.locator('main .animate-spin')).toBeVisible();
  await stopClock(page);
  await page.clock.runFor(20_000);
  await expect.poll(() => one.n).toBeGreaterThan(1);
  await expect(failed).toHaveCount(0);

  await giveUp(page);
  await expect(failed).toContainText('불러오지 못했습니다');
  one.hold = false;
  await failed.getByRole('button', { name: '다시 시도' }).click();
  // Answered now: there is no such tournament.
  await expect(failed).toContainText('대회를 찾을 수 없습니다');
});

test('the lobby goes on refreshing its list after a request that is never answered', async ({ browser }) => {
  const { page: first } = await signUp(browser);
  const page = await first.context().newPage();
  // Without the realtime socket the list is polled every 5 s.
  await page.routeWebSocket(/\/ws\/realtime/, (ws) => ws.close());
  const list = await unanswered(page, '/api/tables', false);
  let answered = 0;
  page.on('response', (r) => {
    if (new URL(r.url()).pathname === '/api/tables') answered += 1;
  });
  await page.clock.install();
  await page.goto('/');
  await expect(page.getByTestId('lobby-table').first()).toBeVisible();
  await stopClock(page);

  list.hold = true;
  await page.clock.runFor(5_000);
  await expect.poll(() => list.n).toBe(1);
  // One at a time still: the polls that come due while it is out are skipped.
  await page.clock.runFor(20_000);
  await page.waitForTimeout(300);
  expect(list.n).toBe(1);

  list.hold = false;
  const before = answered;
  await giveUp(page, 20_000);
  await page.clock.runFor(5_000);
  await expect.poll(() => answered).toBeGreaterThan(before);
});

test('a conversation and the header counters go on after a request that is never answered', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const c = await signUp(browser);
  const [aId, bId] = [await idOf(a.page), await idOf(b.page)];
  await call(a.page, '/api/friends/requests', { userId: bId });
  await call(b.page, `/api/friends/${aId}/accept`, {});

  const page = b.page;
  await page.routeWebSocket(/\/ws\/realtime/, (ws) => ws.close());
  const chat = await unanswered(page, /^\/api\/dm\/[^/]+\?afterSeq=/, false);
  const counters = await unanswered(page, '/api/messages/unread-count', false);
  await page.clock.install();
  await page.goto(`/friends/${aId}`);
  await expect(page.getByTestId('dm-title')).toHaveText(a.nickname);
  await expect(page.getByTestId('friends-badge')).toHaveCount(0);
  await stopClock(page);

  chat.hold = counters.hold = true;
  await page.clock.runFor(30_000);
  await expect.poll(() => counters.n).toBeGreaterThan(0);
  expect(chat.n).toBeGreaterThan(0);
  // Meanwhile a message comes in this conversation, and a friend request.
  await call(a.page, `/api/dm/${bId}`, { text: '답이 없던 동안 온 메시지' });
  await call(c.page, '/api/friends/requests', { userId: bId });

  chat.hold = counters.hold = false;
  await giveUp(page);
  await page.clock.runFor(5_000);
  await expect(page.getByTestId('dm-theirs')).toHaveText(/답이 없던 동안 온 메시지/);
  await expect(page.getByTestId('friends-badge')).toHaveText('1');
});

test('the maintenance page says when the status is never answered, and reads it again when asked', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' })).newPage();
  const status = await unanswered(page, '/api/service/status');
  await page.clock.install();
  await page.goto('/maintenance');
  const box = page.getByTestId('maintenance-page');
  await expect(box.getByRole('progressbar', { name: '불러오는 중…' })).toBeVisible();

  await giveUp(page);
  const failed = page.getByTestId('maintenance-failed');
  await expect(failed).toContainText('불러오지 못했습니다');
  await expect(box.getByRole('progressbar')).toHaveCount(0);
  // Not inside a live region of its own: the alert is read out once.
  await expect(page.locator('[aria-live] [data-testid=maintenance-failed]')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/maintenance-failed-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/maintenance-failed-390.png' });

  // The page's own poll (every 30 s) has asked again by now, unanswered too: pressing does not wait for that one.
  expect(status.n).toBeGreaterThan(1);
  status.hold = false;
  await failed.getByTestId('maintenance-failed-retry').click();
  await expect(page.getByTestId('maintenance-none').or(page.getByTestId('maintenance-state'))).toBeVisible();
  await expect(failed).toHaveCount(0);
});
