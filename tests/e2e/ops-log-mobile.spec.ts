import { expect, type Page } from '@playwright/test';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { signUp, test, uid, widerThanDevice } from './helpers';
import { promoteSql } from '../support/grants';

/** The minute cron, on a connection of its own (see ops-log.spec.ts). */
async function check() {
  const r = await fetch(`http://127.0.0.1:8798/cdn-cgi/local/scheduled?cron=${encodeURIComponent('* * * * *')}`, { headers: { connection: 'close' } });
  expect(r.status).toBe(200);
}

/** Every visible control lies within the phone's width, and the page does not scroll sideways. */
async function fitsPhone(page: Page, root: string) {
  expect(await widerThanDevice(page)).toBe(false);
  const width = page.viewportSize()!.width;
  const out = await page.getByTestId(root).evaluate(
    (el, w) =>
      Array.from(el.querySelectorAll('select, input, button, a, li, h1, h2'))
        .filter((x) => (x as HTMLElement).offsetParent !== null)
        .map((x) => ({ id: x.getAttribute('data-testid') ?? x.tagName, r: x.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && (r.left < -0.5 || r.right > w + 0.5))
        .map(({ id, r }) => `${id} ${Math.round(r.left)}..${Math.round(r.right)}`),
    width,
  );
  expect(out, 'past the screen edge').toEqual([]);
}

test('mobile: the ops log, an alert’s screen and the control center’s alerts fit a phone, at 390 and 320', async ({ browser }) => {
  test.setTimeout(150_000);
  const op = await signUp(browser, { mobile: true });
  sql(promoteSql(`email = '${op.email}'`));
  const member = await signUp(browser, { mobile: true });
  const id = uid('e2e-opsm-');
  sql(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds, status) VALUES ('${id}', 'E2E Ops Phone With A Rather Long Table Name', 9, 5, 10, 100, 1000, 30, 'closed')`);
  sql(`INSERT INTO table_sessions (id, table_id, user_id, seat_index, buy_in, status) SELECT '${id}-s', '${id}', id, 0, 100, 'seated' FROM users WHERE email = '${member.email}'`);
  await check();

  const page = await adminLogin(browser, op.email, { mobile: true });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 568 });
    await page.goto(`${ADMIN}/control-center`);
    const ours = page.locator(`[data-testid=cc-ops-alert][data-table="${id}"]`);
    await expect(ours).toBeVisible();
    await fitsPhone(page, 'control-center');
    await page.getByTestId('cc-ops').screenshot({ path: `test-results/ops-cc-${width}.png` });

    await page.goto(`${ADMIN}/ops`);
    await expect(page.locator('[data-testid=ops-alert-row][data-code=seated_on_closed]').filter({ hasText: 'E2E Ops Phone' })).toBeVisible();
    await fitsPhone(page, 'ops-page');
    await page.screenshot({ path: `test-results/ops-log-${width}.png`, fullPage: true });

    await page.locator('[data-testid=ops-alert-row][data-code=seated_on_closed]').filter({ hasText: 'E2E Ops Phone' }).getByTestId('ops-alert-open').click();
    await expect(page.getByTestId('ops-incident-title')).toBeVisible();
    await fitsPhone(page, 'ops-incident');
    // The note's buttons are big enough for a thumb.
    const ack = (await page.getByTestId('ops-handling-ack').boundingBox())!;
    expect(ack.height).toBeGreaterThanOrEqual(32);
    await page.screenshot({ path: `test-results/ops-incident-${width}.png`, fullPage: true });
  }
  sql(`UPDATE table_sessions SET status = 'closed', cash_out = 100, closed_at = ${Date.now()} WHERE id = '${id}-s'`);
  await check();
});

test('mobile: a tournament that needs an operator fits a phone on the same screens, at 390 and 320', async ({ browser }) => {
  test.setTimeout(150_000);
  const op = await signUp(browser, { mobile: true });
  sql(promoteSql(`email = '${op.email}'`));
  // The first has two reasons at once, so the screen of one alert names the other; the second is another tournament, which
  // that screen leaves out. Ids as long as the service's own.
  const run = Date.now().toString(36).slice(-6);
  const ids = [`opsm${run}aa`, `opsm${run}bb`];
  sql(
    ids
      .map(
        (id, i) =>
          `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start, started_at, table_id, paused_at, pause_changed_at)
           VALUES ('${id}', 'E2E Ops Phone', 'running', 2, 2, 1500, '[{"sb":10,"bb":20},{"sb":20,"bb":40}]', 300000, 20, 1, 30000, 60000, 10000, 10, 5000, 0, 0, 1, ${Date.now() - 5 * 60_000}, 'sng-${id}', ${i === 0 ? `${Date.now() - 6 * 60_000}, ${Date.now() - 5 * 60_000}` : 'NULL, NULL'})`,
      )
      .join('; '),
  );
  await check();

  const page = await adminLogin(browser, op.email, { mobile: true });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 568 });
    await page.goto(`${ADMIN}/control-center`);
    await expect(page.locator('[data-testid=cc-ops-alert][data-code=tournament_issue]').filter({ hasText: ids[0]! }).first()).toBeVisible();
    await fitsPhone(page, 'control-center');

    await page.goto(`${ADMIN}/ops`);
    const row = page.locator('[data-testid=ops-alert-row][data-code=tournament_issue]').filter({ hasText: ids[0]! });
    await expect(row).toHaveCount(2);
    await fitsPhone(page, 'ops-page');
    await row.first().getByTestId('ops-alert-open').click();
    await expect(page.getByTestId('ops-incident-table').getByTestId('ops-tournament')).toContainText(ids[0]!);
    await expect(page.getByTestId('ops-related').getByTestId('ops-tournament')).toContainText([ids[0]!]);
    await expect(page.getByTestId('ops-incident').getByRole('link', { name: ids[1]! })).toHaveCount(0);
    await fitsPhone(page, 'ops-incident');
    await page.screenshot({ path: `test-results/ops-tournament-${width}.png`, fullPage: true });

    await page.goto(`${ADMIN}/ops`);
    await page.getByTestId('ops-tab-events').click();
    await expect(page.locator('[data-testid=ops-event-row][data-kind=alert_opened]').filter({ hasText: ids[0]! }).first()).toBeVisible();
    await fitsPhone(page, 'ops-page');
  }
  sql(`UPDATE tournaments SET status = 'aborted', aborted_at = ${Date.now()} WHERE id IN ('${ids.join("', '")}')`);
  await check();
});
