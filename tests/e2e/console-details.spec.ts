import { expect, type Browser, type Page } from '@playwright/test';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { signUp, sitWith, test, uid } from './helpers';
import { ALL_GRANTS, promoteSql } from '../support/grants';

// Small things the console said that were not so: ways into pages that are off for this administrator, "players left" of
// a tournament that never started, a feature that cannot be used without another one, a sign-out that did not happen.

async function operator(browser: Browser, grants: readonly string[] = ALL_GRANTS) {
  const op = await signUp(browser);
  sql(promoteSql(`email = '${op.email}'`, grants));
  const page = await adminLogin(browser, op.email);
  await page.setViewportSize({ width: 1920, height: 1080 });
  return page;
}

test('the dashboard and the control center lead only to pages that are on for the administrator', async ({ browser }) => {
  test.setTimeout(150_000);
  const event = uid('e2e-cd-rec-');
  const id = uid('e2e-cd-');
  sql(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds) VALUES ('${id}', '${id}', 6, 5, 10, 100, 1000, 30)`);
  const member = await signUp(browser);
  await sitWith(member.page, id, 500);
  sql(`INSERT INTO reconciliation_events (id, scope, subject_id, expected, actual, created_at) VALUES ('${event}', 'table', 'nowhere', 1, 0, ${Date.now() - 60_000})`);

  /** The room answers as a tournament's table would; read by asking (its socket is cut), so nothing overwrites it. */
  const asTournament = async (page: Page) => {
    await page.routeWebSocket(/\/ws\/admin\/monitor/, (ws) => ws.close());
    await page.route((u) => u.pathname === '/api/admin/monitor/rooms', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { rooms: Record<string, { room?: { tournament: unknown } }> };
      const room = body.rooms[id]?.room;
      if (room) room.tournament = { id: 'tn-of-it', status: 'running', level: 0, levelCount: 2, smallBlind: 5, bigBlind: 10, levelEndsAt: null, paused: false, playersLeft: 2, entrants: 3 };
      await route.fulfill({ response: res, json: body });
    });
  };
  const ways = (page: Page) => ({
    reconcile: page.locator('main a[href="/reconcile"]'),
    reports: page.locator('main a[href="/reports"]'),
  });
  const panel = (page: Page) => page.getByTestId('cc-panel');

  try {
    // Everything on: the links are there.
    const all = await operator(browser);
    await expect(ways(all).reconcile).toContainText(/정합성|reconciliation/);
    await expect(ways(all).reports).toHaveCount(1);
    await asTournament(all);
    await all.goto(`${ADMIN}/control-center?focus=${id}`);
    await expect(panel(all).getByTestId('cc-seats').getByRole('link', { name: member.nickname })).toBeVisible();
    await expect(panel(all).locator('a[href="/bots"]')).toHaveCount(1);
    await expect(panel(all).locator('a[href="/tournaments/tn-of-it"]')).toHaveCount(1);

    // Only the dashboard and the tables: the same facts, without ways to a page that would refuse them.
    const some = await operator(browser, ['dashboard', 'tables']);
    await expect(some.locator('main')).toContainText(/정합성 불일치 \d+건|reconciliation mismatches: \d+/);
    await expect(ways(some).reconcile).toHaveCount(0);
    await expect(ways(some).reports).toHaveCount(0);
    await asTournament(some);
    await some.goto(`${ADMIN}/control-center?focus=${id}`);
    await expect(panel(some).getByTestId('cc-seats')).toContainText(member.nickname);
    await expect(panel(some).locator('#cc-sec-tournament')).toBeVisible();
    await expect(panel(some).locator('a[href^="/users/"]')).toHaveCount(0);
    await expect(panel(some).locator('a[href="/bots"]')).toHaveCount(0);
    await expect(panel(some).locator('a[href^="/tournaments/"]')).toHaveCount(0);
  } finally {
    sql(`DELETE FROM reconciliation_events WHERE id = '${event}'`);
  }
});

test('a tournament cancelled before it started shows its registrations, as the list does, not players left', async ({ browser }) => {
  const id = uid('').replace(/[^a-z0-9]/g, '').slice(-12).padStart(12, 'x');
  const now = Date.now();
  sql(
    `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms,
                              tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start, is_private, cancelled_at)
     VALUES ('${id}', 'E2E Cancelled ${id}', 'cancelled', 6, 2, 1500, '[{"sb":10,"bb":20},{"sb":20,"bb":40}]', 300000, 20, 1, 30000, 60000, 10000, 10, 5000, 0, 0, 1, 0, ${now})`,
  );
  const page = await operator(browser);
  await page.goto(`${ADMIN}/tournaments/${id}`);
  const stats = page.getByTestId('tn-stats');
  await expect(stats).toContainText(/0\/6명 등록|0\/6 registered/);
  await expect(stats).not.toContainText(/생존| left/);
});

test('the permission editor says that messages need the members feature too', async ({ browser }) => {
  const op = await signUp(browser);
  const boss = await signUp(browser);
  sql(promoteSql(`email = '${op.email}'`, ['dashboard']));
  sql(`UPDATE users SET role = 'super_admin' WHERE email = '${boss.email}'`);
  const page = await adminLogin(browser, boss.email);
  await page.goto(`${ADMIN}/security`);
  const panel = page.getByTestId('admin-grants');
  await panel.getByTestId('grants-q').fill(op.nickname);
  await panel.getByTestId('grants-q').press('Enter');
  const row = panel.getByTestId('grants-admin').filter({ hasText: op.nickname });
  await expect(row).toHaveCount(1);
  await expect(panel.getByTestId('grants-admin')).toHaveCount(1);
  await row.click();
  await expect(panel.getByTestId('grants-name')).toHaveText(op.nickname);
  await panel.getByTestId('grant-messages').check();
  await expect(panel.getByTestId('grant-needs-messages')).toContainText(/회원|Members/);
  await panel.getByTestId('grant-members').check();
  await expect(panel.getByTestId('grant-needs-messages')).toHaveCount(0);
});

test('the console says when signing out did not go through', async ({ browser }) => {
  const page = await operator(browser);
  let down = true;
  await page.route((u) => u.pathname === '/api/admin/auth/logout', (route) =>
    down ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"try again"}}' }) : route.fallback());
  const out = page.getByRole('button', { name: /^(로그아웃|Log out)$/ });
  await out.click();
  await expect(page.getByTestId('logout-failed')).toBeVisible();
  await expect(page.getByTestId('dashboard')).toBeVisible();

  // Tried again with the server back: signed out, and still so after a reload.
  down = false;
  await out.click();
  await expect(page.getByLabel(/이메일|Email/)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(/이메일|Email/)).toBeVisible();
});
