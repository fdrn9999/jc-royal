import { expect, type Page, type Request } from '@playwright/test';
import { signUp, test, uid } from './helpers';
import { idOf } from './hand-review-seed';
import { sql } from './analytics-helpers';

// What an action says must be where the member looks: next to the button, not at the other end of a long page.

const PHONE = { width: 390, height: 844 };
const N = 14;
const numbers = Array.from({ length: N }, (_, i) => i);

/** `press` sends the matching request, which fails before it reaches the server; the next one goes through. */
async function failing(page: Page, match: (r: Request) => boolean, press: () => Promise<void>) {
  let failed = 0;
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      if (failed || !match(route.request())) return route.fallback();
      failed += 1;
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"internal","message":"test"}}' });
    },
  );
  await press();
  await expect.poll(() => failed).toBe(1);
}

/** Members to be asked, blocked and so on: `<tag>-0` … */
function members(tag: string) {
  const now = Date.now();
  sql(
    `INSERT INTO users (id, email, nickname, password_hash, created_at, updated_at) VALUES ${numbers.map((i) => `('${tag}-${i}', '${tag}-${i}@e2e.dev', '${tag}_${String(i).padStart(2, '0')}', 'x', ${now}, ${now})`).join(', ')}`,
  );
}

test('board: in a long thread a failed reply says so under its comment, a failed deletion under the post’s own buttons', async ({ browser }) => {
  const { page } = await signUp(browser);
  const me = await idOf(page);
  const post = uid('long');
  const now = Date.now();
  sql(`INSERT INTO posts (id, author_id, title, body, created_at, updated_at) VALUES ('${post}', '${me}', 'E2E 긴 글', '본문', ${now}, ${now})`);
  sql(
    `INSERT INTO comments (id, post_id, author_id, body, created_at, updated_at) VALUES ${Array.from({ length: 25 }, (_, i) => `('${post}-${i}', '${post}', '${me}', '댓글 ${i + 1}', ${now + i}, ${now + i})`).join(', ')}`,
  );
  await page.setViewportSize(PHONE);
  await page.goto(`/board/${post}`);
  const alert = page.getByRole('alert');

  await page.getByTestId('comment-reply').first().click();
  const reply = page.locator('form', { has: page.getByTestId('reply-submit') });
  await reply.getByRole('textbox').fill('첫 댓글의 답글');
  await failing(page, (r) => r.method() === 'POST' && r.url().endsWith('/comments'), () => page.getByTestId('reply-submit').click());
  await expect(alert).toHaveCount(1);
  await expect(alert, 'the failed reply').toBeInViewport();
  await expect(reply.getByRole('textbox'), 'what was typed stays').toHaveValue('첫 댓글의 답글');

  page.on('dialog', (d) => void d.accept());
  await failing(
    page,
    (r) => r.method() === 'DELETE' && r.url().endsWith(`/posts/${post}`),
    () => page.locator('article header').getByRole('button', { name: /^(삭제|Delete)$/ }).click(),
  );
  await expect(alert, 'one text at a time').toHaveCount(1);
  await expect(page.locator('article').getByRole('alert'), 'the failed deletion').toBeInViewport();

  // The next try starts without the old text.
  await page.getByTestId('reply-submit').click();
  await expect(page.getByTestId('reply')).toHaveCount(1);
  await expect(alert).toHaveCount(0);
});

test('friends: cancelling a request far down the list says at that row that it failed', async ({ browser }) => {
  const { page } = await signUp(browser);
  const me = await idOf(page);
  const tag = uid('fr');
  members(tag);
  const now = Date.now();
  sql(
    `INSERT INTO friendships (user_a, user_b, requester_id, status, created_at) VALUES ${numbers.map((i) => { const [a, b] = [me, `${tag}-${i}`].sort(); return `('${a}', '${b}', '${me}', 'pending', ${now - i})`; }).join(', ')}`,
  );
  await page.setViewportSize(PHONE);
  await page.goto('/friends');
  const row = page.getByTestId('outgoing-requests').getByTestId('friend-request').last();
  await failing(page, (r) => r.method() === 'DELETE' && r.url().includes('/api/friends/'), () => row.getByRole('button').click());
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(page.getByRole('alert'), 'seen from the row').toBeInViewport();
  await expect(row.getByRole('alert')).toBeVisible();

  // Done at the second try: the row is gone, and so is its text.
  await row.getByRole('button').click();
  await expect(page.getByTestId('outgoing-requests').getByTestId('friend-request')).toHaveCount(N - 1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('friend settings: saving and unblocking say how it went where they were pressed', async ({ browser }) => {
  const { page } = await signUp(browser);
  const me = await idOf(page);
  const tag = uid('bl');
  members(tag);
  const now = Date.now();
  sql(`INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES ${numbers.map((i) => `('${me}', '${tag}-${i}', ${now - i})`).join(', ')}`);
  await page.setViewportSize(PHONE);
  await page.goto('/friends/settings');

  const row = page.getByTestId('blocked-row').last();
  await failing(page, (r) => r.method() === 'DELETE' && r.url().includes(tag), () => row.getByTestId('blocked-unblock').click());
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(page.getByRole('alert'), 'seen from the row').toBeInViewport();
  await expect(row.getByRole('alert')).toBeVisible();

  // Down to where the switch stands at the top of the screen, as after reading the list below it.
  const share = page.getByTestId('settings-share-table');
  await share.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.evaluate(() => scrollBy(0, -80));
  await share.click();
  await expect(page.getByRole('status').filter({ hasText: /저장했습니다|Saved/ })).toBeInViewport();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
