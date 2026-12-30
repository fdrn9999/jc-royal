import { expect, type Browser, type Page } from '@playwright/test';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { PASSWORD, signUp, test, uid } from './helpers';
import { promoteSql } from '../support/grants';

// A console page about one record (a member, an alert): its address says which one, and what is shown, typed or still on
// its way belongs to that one only. And a list read again after an action is the list of the filter chosen now.

async function operator(browser: Browser) {
  const op = await signUp(browser);
  sql(promoteSql(`email = '${op.email}'`));
  return adminLogin(browser, op.email);
}

const idOf = (page: Page) => page.evaluate(async () => ((await (await fetch('/api/auth/me')).json()) as { id: string }).id);

/** Two members; the second signed up with the first one's code, so the first one's console page links to the second's. */
async function pair(browser: Browser) {
  const a = await signUp(browser);
  const code = await a.page.evaluate(async () => ((await (await fetch('/api/me/referral')).json()) as { code: string }).code);
  const b = await signUp(browser, { ref: code });
  return { a: { id: await idOf(a.page), nickname: a.nickname }, b: { id: await idOf(b.page), nickname: b.nickname } };
}

/** Keeps the POSTs to the paths that match waiting until `release()`, and counts them. */
async function holdPosts(page: Page, match: (pathname: string) => boolean) {
  let sent = 0;
  let release = () => {};
  const go = new Promise<void>((r) => (release = r));
  await page.route((u) => match(u.pathname), async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent += 1;
    await go;
    await route.continue();
  });
  return { sent: () => sent, release: () => release() };
}

/** Refuses the reads of one path until `allow()`. */
async function refuseReads(page: Page, pathname: string) {
  let refuse = true;
  await page.route((u) => u.pathname === pathname, (route) =>
    refuse && route.request().method() === 'GET'
      ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"refused"}}' })
      : route.fallback());
  return () => void (refuse = false);
}

/** Issues a reset link from the member page that is open; the first one of a session asks for the password again. */
async function issueReset(page: Page) {
  await page.getByTestId('reset-link').click();
  await page.getByTestId('reauth-password').fill(PASSWORD);
  await page.getByTestId('reauth-confirm').click();
  await expect(page.getByTestId('reset-result')).toBeVisible();
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });

test("a member's page shows only the member in its address", async ({ browser }) => {
  const { a, b } = await pair(browser);
  const page = await operator(browser);
  await page.goto(`${ADMIN}/users/${a.id}`);
  await expect(heading(page, a.nickname)).toBeVisible();
  await page.getByTestId('chip-amount').fill('777');
  await issueReset(page);

  const allow = await refuseReads(page, `/api/admin/users/${b.id}`);
  await page.getByTestId('member-referral').getByRole('link', { name: b.nickname, exact: true }).click();
  await expect(page).toHaveURL(`${ADMIN}/users/${b.id}`);
  // The next member could not be read: the page says so, and nothing of the one before is left to act on.
  await expect(page.getByTestId('load-error').first()).toBeVisible();
  await expect(heading(page, a.nickname)).toHaveCount(0);
  await expect(page.getByTestId('reset-result')).toHaveCount(0);

  allow();
  await page.getByTestId('retry').first().click();
  await expect(heading(page, b.nickname)).toBeVisible();
  await expect(page.getByTestId('chip-amount')).toHaveValue('');
  await expect(page.getByTestId('reset-result')).toHaveCount(0);
});

test("an answer that comes after moving on does not land on the next member's page", async ({ browser }) => {
  const { a, b } = await pair(browser);
  const page = await operator(browser);
  await page.goto(`${ADMIN}/users/${a.id}`);
  await issueReset(page);
  // Says whose it is, so a link copied from the screen is never taken for another member's.
  await expect(page.getByTestId('reset-result')).toContainText(a.nickname);

  const path = `/api/admin/users/${a.id}/reset-link`;
  const held = await holdPosts(page, (p) => p === path);
  await page.getByTestId('reset-link').click();
  await expect.poll(held.sent).toBe(1);
  await page.getByTestId('member-referral').getByRole('link', { name: b.nickname, exact: true }).click();
  await expect(heading(page, b.nickname)).toBeVisible();
  const answered = page.waitForEvent('requestfinished', (r) => new URL(r.url()).pathname === path);
  held.release();
  await answered;
  // The answer is in; give the page the time to draw it, had it been its own.
  await page.waitForTimeout(500);
  await expect(heading(page, b.nickname)).toBeVisible();
  await expect(page.getByTestId('reset-result')).toHaveCount(0);
});

test('a list read again after an action is the one of the filter chosen now', async ({ browser }) => {
  const author = await signUp(browser);
  const mark = uid('Listed');
  const statuses = await author.page.evaluate(async (titles) => {
    const out: number[] = [];
    for (const title of titles) {
      const r = await fetch('/api/board/posts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, body: 'text' }) });
      out.push(r.status);
    }
    return out;
  }, [`${mark} one`, `${mark} two`]);
  expect(statuses.every((s) => s < 300)).toBe(true);

  const page = await operator(browser);
  await page.goto(`${ADMIN}/board`);
  await page.getByTestId('board-q').fill(mark);
  await page.getByTestId('board-q').press('Enter');
  const rows = page.getByTestId('board-row');
  await expect(rows).toHaveCount(2);

  const held = await holdPosts(page, (p) => /^\/api\/admin\/board\/posts\/[^/]+\/status$/.test(p));
  await rows.filter({ hasText: `${mark} one` }).getByRole('button', { name: /^(숨기기|숨김|Hide)$/ }).click();
  await expect.poll(held.sent).toBe(1);
  await page.locator('select').filter({ has: page.locator('option[value="hidden"]') }).selectOption('hidden');
  await expect(rows).toHaveCount(0); // nothing is hidden yet
  held.release();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(`${mark} one`);
});

test('an alert\'s page shows only the alert in its address', async ({ browser }) => {
  const now = Date.now();
  const table = uid('t');
  const [one, two] = [uid('al'), uid('al')];
  sql(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds, status) VALUES ('${table}', '${table}', 6, 5, 10, 100, 1000, 30, 'closed')`);
  const row = (id: string, code: string, severity: string) => `('${id}', '${id}', '${code}', '${severity}', '${table}', '${code} ${table}', ${now - 60_000}, ${now - 60_000}, ${now}, 1)`;
  sql(`INSERT INTO ops_alerts (id, dedupe_key, code, severity, table_id, summary, first_seen_at, confirmed_at, last_seen_at, seen) VALUES ${row(one, 'seated_on_closed', 'critical')}, ${row(two, 'close_overdue', 'error')}`);

  const page = await operator(browser);
  await page.goto(`${ADMIN}/ops/alerts/${one}`);
  const title = page.getByTestId('ops-incident-title');
  await expect(title).toBeVisible();
  const first = (await title.textContent())!;

  const allow = await refuseReads(page, `/api/admin/monitor/alerts/${two}`);
  await page.getByTestId('ops-related').locator(`a[href="/ops/alerts/${two}"]`).click();
  await expect(page).toHaveURL(`${ADMIN}/ops/alerts/${two}`);
  await expect(page.getByTestId('load-error').first()).toBeVisible();
  await expect(title).toHaveCount(0);

  allow();
  await page.getByTestId('retry').first().click();
  await expect(title).toBeVisible();
  await expect(title).not.toHaveText(first);
});
