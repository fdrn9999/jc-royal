import { expect, type Browser, type Page } from '@playwright/test';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { signUp, test, uid } from './helpers';
import { promoteSql } from '../support/grants';

/** What the screens that watch the tables say when an answer is old, missing or only a part. */

/** The api's minute cron on request (as in ops-log.spec.ts), over a connection of its own. */
async function check() {
  const r = await fetch(`http://127.0.0.1:8798/cdn-cgi/local/scheduled?cron=${encodeURIComponent('* * * * *')}`, { headers: { connection: 'close' } });
  expect(r.status).toBe(200);
}

function newTable(name: string, more: { cols: string; values: string } = { cols: '', values: '' }) {
  const id = uid('e2e-watch-');
  sql(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds${more.cols}) VALUES ('${id}', '${name}', 6, 5, 10, 100, 1000, 30${more.values})`);
  return id;
}

/** A console page of a new administrator, and their member page's e-mail. */
async function operator(browser: Browser) {
  const op = await signUp(browser);
  sql(promoteSql(`email = '${op.email}'`));
  const page = await adminLogin(browser, op.email);
  await page.setViewportSize({ width: 1440, height: 1000 });
  return page;
}

const ALERTS = '**/api/admin/monitor/alerts?*';
const refuse = { status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: 'try again' } }) };
const alertReads = (page: Page) => {
  const seen = { n: 0 };
  page.on('response', (r) => {
    if (r.url().includes('/api/admin/monitor/alerts') && r.request().method() === 'GET') seen.n += 1;
  });
  return seen;
};

test('a page left open reads the last server check again by itself: a check that runs is never called late, and one that stopped is', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await operator(browser);
  await check();
  await page.clock.install();
  const reads = alertReads(page);

  for (const [path, id] of [
    ['/ops', 'ops-watch'],
    ['/ops?tab=events', 'ops-watch'],
    ['/control-center', 'cc-ops-watch'],
  ] as const) {
    await page.goto(`${ADMIN}${path}`);
    const line = page.getByTestId(id);
    await expect(line).toHaveAttribute('data-late', '0');
    // Four minutes on this page while the server checked a moment ago: not late, and read again.
    const before = reads.n;
    await page.clock.fastForward('04:00');
    await expect.poll(() => reads.n, { message: `${path} reads the alerts again` }).toBeGreaterThan(before);
    await expect(line).toHaveAttribute('data-late', '0');
  }

  // The check stops: nothing announces that, so the page has to find it.
  await page.goto(`${ADMIN}/ops`);
  await expect(page.getByTestId('ops-watch')).toHaveAttribute('data-late', '0');
  try {
    sql(`UPDATE ops_watch SET checked_at = ${Date.now() - 10 * 60_000}`);
    await page.clock.fastForward('01:05');
    await expect(page.getByTestId('ops-watch')).toHaveAttribute('data-late', '1');
    await expect(page.getByTestId('ops-watch')).toContainText(/서버 점검이 1\d분째 없습니다|No server check for 1\d min/);
  } finally {
    await check();
  }
});

test('an alert\'s own page, left open, finds a check that stopped as the list does', async ({ browser }) => {
  test.setTimeout(120_000);
  const table = newTable('E2E Watch Alert');
  const alert = uid('al');
  const now = Date.now();
  sql(
    `INSERT INTO ops_alerts (id, dedupe_key, code, severity, table_id, summary, first_seen_at, confirmed_at, last_seen_at, seen)
     VALUES ('${alert}', '${alert}', 'close_overdue', 'error', '${table}', 'close_overdue ${table}', ${now - 60_000}, ${now - 60_000}, ${now}, 1)`,
  );
  const page = await operator(browser);
  await check();
  await page.clock.install();
  await page.goto(`${ADMIN}/ops/alerts/${alert}`);
  const line = page.getByTestId('ops-watch');
  await expect(line).toHaveAttribute('data-late', '0');
  try {
    sql(`UPDATE ops_watch SET checked_at = ${Date.now() - 10 * 60_000}`);
    await page.clock.fastForward('01:05');
    await expect(line).toHaveAttribute('data-late', '1');
  } finally {
    await check();
  }
});

test('a screen nobody touches stops reading, so it does not keep the sign-in alive, and reads at once when it is used again', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await operator(browser);
  await check();
  await page.clock.install();
  const reads = alertReads(page);
  await page.goto(`${ADMIN}/ops`);
  await expect(page.getByTestId('ops-watch')).toHaveAttribute('data-late', '0');
  await page.clock.fastForward('06:00');
  await page.waitForTimeout(1_000);
  const idle = reads.n;
  await page.clock.fastForward('10:00');
  await page.waitForTimeout(1_000);
  expect(reads.n).toBe(idle);
  // It says how old the reading is, not that the check stopped.
  await expect(page.getByTestId('ops-watch')).toHaveAttribute('data-late', '0');
  await expect(page.getByTestId('ops-watch')).toContainText(/분 전에 읽음|read \d+ min ago/);
  await page.mouse.move(300, 300);
  await page.mouse.move(320, 320);
  await expect.poll(() => reads.n).toBeGreaterThan(idle);
  await expect(page.getByTestId('ops-watch')).not.toContainText(/분 전에 읽음|read \d+ min ago/);
});

test('alerts that could not be read are not shown as no check, no alerts or a table in good health', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = newTable('E2E Watch Unread');
  const page = await operator(browser);
  await check();
  await page.route(ALERTS, (r) => r.fulfill(refuse));
  const never = /점검 기록이 아직 없습니다|No server check recorded yet/;

  await page.goto(`${ADMIN}/ops`);
  await expect(page.getByTestId('retry')).toBeVisible();
  await expect(page.getByText(never)).toHaveCount(0);

  // The log tab reads its lines from elsewhere: they are here, and the failed read is said beside them.
  await page.goto(`${ADMIN}/ops?tab=events`);
  await expect(page.getByTestId('retry')).toBeVisible();
  await expect(page.getByText(never)).toHaveCount(0);

  await page.goto(`${ADMIN}/control-center?focus=${id}`);
  await expect(page.getByTestId('cc-detail')).toHaveAttribute('data-table', id);
  await expect(page.getByTestId('health-sync')).toHaveAttribute('data-state', 'ok');
  await expect(page.getByTestId('health-errors')).toHaveAttribute('data-state', 'unknown');
  await expect(page.getByTestId('health-settlement')).toHaveAttribute('data-state', 'unknown');
  await expect(page.getByTestId('cc-ops-count')).not.toContainText('0');
  await page.screenshot({ path: 'test-results/console-watch-unread.png' });

  // Read after all: the table is well, and says so.
  await page.unroute(ALERTS);
  await page.reload();
  await expect(page.getByTestId('health-errors')).toHaveAttribute('data-state', 'ok');
  await expect(page.getByTestId('cc-ops-count')).toContainText(/\d/);

  // A later read that fails leaves what was read in place, under the error.
  await page.clock.install();
  await page.reload();
  await expect(page.getByTestId('cc-ops-none').or(page.getByTestId('cc-ops-alert').first())).toBeVisible();
  await page.route(ALERTS, (r) => r.fulfill(refuse));
  await page.clock.fastForward('01:05');
  await expect(page.getByTestId('cc-ops-error')).toBeVisible();
  await expect(page.getByTestId('cc-ops-none').or(page.getByTestId('cc-ops-alert').first())).toBeVisible();
});

test('a list that could not be read shows no figures instead of zeros', async ({ browser }) => {
  test.setTimeout(90_000);
  newTable('E2E Watch Figures');
  const page = await operator(browser);
  await page.route('**/api/admin/monitor/tables*', (r) => r.fulfill(refuse));
  await page.goto(`${ADMIN}/control-center`);
  const figures = page.getByRole('region', { name: /^(관제 요약|Summary)$/ });
  await expect(page.getByRole('alert').filter({ hasText: /불러오지 못|load/i }).first()).toBeVisible();
  await expect(figures).toContainText('–');
  await expect(figures).not.toContainText(/\d/);
  await expect(page.getByTestId('cc-alerts-count')).toHaveText('–');
  await page.screenshot({ path: 'test-results/console-watch-figures.png' });
  await page.unroute('**/api/admin/monitor/tables*');
  await page.getByRole('button', { name: /^(새로 고침|Refresh)$/ }).first().click();
  await expect(figures).toContainText(/[1-9]/);
  await expect(page.getByTestId('cc-alerts-count')).toContainText(/\d/);
});

test('the control center connects once the network is back, also when it was gone as the page opened', async ({ browser }) => {
  test.setTimeout(90_000);
  const page = await operator(browser);
  // Requests still pass: only what the browser says of the network, which the live link asks before it connects.
  await page.addInitScript(() => {
    (window as unknown as { __online: boolean }).__online = false;
    Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => (window as unknown as { __online: boolean }).__online });
  });
  await page.goto(`${ADMIN}/control-center`);
  const link = page.getByTestId('cc-link');
  await expect(link).toBeVisible();
  await page.waitForTimeout(2_000);
  await expect(link).not.toHaveAttribute('data-state', 'live');
  await page.evaluate(() => {
    (window as unknown as { __online: boolean }).__online = true;
    window.dispatchEvent(new Event('online'));
  });
  await expect(link).toHaveAttribute('data-state', 'live', { timeout: 15_000 });
});

test('a search in the control center leaves the alerts of the other tables, and the notes on them, as they were', async ({ browser }) => {
  test.setTimeout(120_000);
  // Three seated and one connected by the counts of the table's row, which is all the page reads of it here.
  const id = newTable('E2E Watch Kept', { cols: ', live_seated, live_connections', values: ', 3, 1' });
  newTable('E2E Watch Other');
  const page = await operator(browser);
  await page.route('**/api/admin/monitor/rooms', (r) => r.fulfill(refuse));
  await page.goto(`${ADMIN}/control-center`);
  const kept = page.locator(`[data-testid=cc-alert][data-table="${id}"][data-code=disconnected]`);
  await expect(kept).toHaveCount(1);
  await kept.getByTestId('cc-alert-ack').click();
  await expect(kept).toHaveAttribute('data-handling', 'ack');

  await page.getByTestId('cc-search').fill('E2E Watch Other');
  await expect(page.locator(`[data-testid=cc-card][data-table="${id}"]`)).toHaveCount(0);
  await expect(page.locator('[data-testid=cc-card]').first()).toBeVisible();
  await expect(kept).toHaveCount(1);
  await expect(kept).toHaveAttribute('data-handling', 'ack');
  await page.getByTestId('cc-search').fill('');
  await expect(page.locator(`[data-testid=cc-card][data-table="${id}"]`)).toHaveCount(1);
  await expect(kept).toHaveAttribute('data-handling', 'ack');
  await expect(page.locator(`[data-testid=cc-alert-gone][data-table="${id}"]`)).toHaveCount(0);
});
