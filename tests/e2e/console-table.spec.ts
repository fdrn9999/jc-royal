import { expect, type Browser, type Page } from '@playwright/test';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { PASSWORD, signUp, test } from './helpers';
import { promoteSql } from '../support/grants';

async function call<T>(page: Page, path: string, body?: unknown, method = 'POST'): Promise<{ status: number; body: T }> {
  return page.evaluate(
    async ([p, b, m]) => {
      const r = await fetch(p, b === undefined ? {} : { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      return { status: r.status, body: (await r.json()) as T };
    },
    [path, body, method] as const,
  );
}
const idOf = async (page: Page) => (await call<{ id: string }>(page, '/api/auth/me')).body.id;

/** A cash table of its own for each test, open and empty. */
function table(id: string) {
  sql(`INSERT OR IGNORE INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds) VALUES ('${id}', 'E2E ${id}', 6, 5, 10, 200, 2000, 30)`);
  return id;
}

/** An administrator with these switches (all of them when none are named), signed in to the console. */
async function operator(browser: Browser, grants?: string[]) {
  const op = await signUp(browser);
  const id = await idOf(op.page);
  sql(promoteSql(`email = '${op.email}'`, grants));
  return { page: await adminLogin(browser, op.email), id, email: op.email, nickname: op.nickname };
}

type Saved = { smallBlind: number; bigBlind: number; minBuyIn: number; maxBuyIn: number; handsPaused: boolean; status: string; updatedAt: number };
const saved = async (page: Page, id: string) => (await call<{ table: Saved }>(page, `/api/admin/tables/${id}`)).body.table;

function blinds(page: Page) {
  const form = page.getByTestId('table-blinds');
  return {
    form,
    min: form.getByLabel(/최소 바이인|Min buy-in|Minimum buy-in/),
    max: form.getByLabel(/최대 바이인|Max buy-in|Maximum buy-in/),
    save: () => form.getByRole('button', { name: /^(저장|Save)$/ }).click(),
  };
}
const SAVED = /^(저장되었습니다\.|Saved\.)$/;

/** Sensitive changes ask for the password again unless it was confirmed a few minutes ago. */
async function reauthIfAsked(page: Page) {
  const prompt = page.getByTestId('reauth-confirm');
  if (await prompt.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)) {
    await page.getByRole('dialog').getByLabel(/^(비밀번호|Password)$/).fill(PASSWORD);
    await prompt.click();
  }
}

/** Answers the first POST to `path` that is not a preview as a room that did not confirm, after the server has saved it. */
async function unconfirmedOnce(page: Page, path: string, message: string) {
  const sent: unknown[] = [];
  await page.route(
    (u) => u.pathname === path,
    async (route) => {
      const body = route.request().postDataJSON() as { preview?: boolean } | null;
      if (route.request().method() !== 'POST' || body?.preview) return route.fallback();
      const res = await route.fetch();
      // Not carried out: the password is asked for first, and the same request comes again.
      if (res.status() !== 200) return route.fulfill({ response: res });
      sent.push(body);
      if (sent.length > 1) return route.fulfill({ response: res });
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'room_unavailable', message, details: { saved: true } } }) });
    },
  );
  return sent;
}

test('blinds already saved from this page are not sent again: a later save keeps what another administrator changed since', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = table('e2e-ct-blinds');
  const { page } = await operator(browser);
  const { page: other } = await operator(browser);
  await page.goto(`${ADMIN}/tables/${id}`);
  const f = blinds(page);
  await expect(f.max).toHaveValue('2000');
  await f.max.fill('1500');
  await f.save();
  await expect(page.getByText(SAVED)).toBeVisible();
  await expect(f.max).toHaveValue('1500');

  // The other administrator sets the same number to something else.
  expect((await call(other, '/api/admin/auth/reauth', { password: PASSWORD })).status).toBe(200);
  const { updatedAt } = await saved(other, id);
  const r = await call(other, `/api/admin/tables/${id}`, { maxBuyIn: 1800, ifUpdatedAt: updatedAt }, 'PATCH');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await page.getByTestId('table-changed-refresh').click();
  await expect(f.max).toHaveValue('1800');

  await f.min.fill('300');
  await f.save();
  await expect.poll(async () => (await saved(other, id)).minBuyIn).toBe(300);
  expect((await saved(other, id)).maxBuyIn).toBe(1800);
  await expect(f.max).toHaveValue('1800');
});

test('a number typed while a save is under way stays in the form and goes with the next save', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = table('e2e-ct-typing');
  const { page } = await operator(browser);
  await page.goto(`${ADMIN}/tables/${id}`);
  const f = blinds(page);
  await expect(f.max).toHaveValue('2000');
  let release = () => {};
  const go = new Promise<void>((r) => (release = r));
  let held = 0;
  await page.route(
    (u) => u.pathname === `/api/admin/tables/${id}`,
    async (route) => {
      if (route.request().method() === 'PATCH' && ++held === 1) await go;
      await route.continue();
    },
  );
  await f.max.fill('1500');
  await f.save();
  await expect.poll(() => held).toBe(1);
  await f.min.fill('300');
  release();
  await expect(page.getByText(SAVED)).toBeVisible();
  await expect(f.max).toHaveValue('1500');
  await expect(f.min).toHaveValue('300');
  expect((await saved(page, id)).minBuyIn).toBe(200);
  await f.save();
  await expect.poll(async () => (await saved(page, id)).minBuyIn).toBe(300);
});

test('blinds that were saved stay in the form when the page could not be read again after the save', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = table('e2e-ct-unread');
  const { page } = await operator(browser);
  await page.goto(`${ADMIN}/tables/${id}`);
  const f = blinds(page);
  await expect(f.max).toHaveValue('2000');
  let refuse = false;
  await page.route(
    (u) => u.pathname === `/api/admin/tables/${id}`,
    async (route) => {
      if (refuse && route.request().method() === 'GET') return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"unavailable"}}' });
      if (route.request().method() === 'PATCH') refuse = true;
      return route.continue();
    },
  );
  await f.max.fill('1500');
  await f.save();
  await expect(page.getByText(SAVED)).toBeVisible();
  await expect(page.getByTestId('retry')).toBeVisible();
  const reader = await page.context().newPage();
  await reader.goto(ADMIN);
  expect((await saved(reader, id)).maxBuyIn).toBe(1500);
  await expect(f.max).toHaveValue('1500');
  // Read again: the table's own number, also when it was changed since.
  sql(`UPDATE tables SET max_buy_in = 1700, updated_at = updated_at + 1 WHERE id = '${id}'`);
  refuse = false;
  await page.getByTestId('retry').click();
  await expect(f.max).toHaveValue('1700');
});

test('a pause the table did not confirm can be sent again from its page, not only undone', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = table('e2e-ct-pause');
  const { page } = await operator(browser);
  await page.goto(`${ADMIN}/tables/${id}`);
  await expect(page.getByTestId('emergency')).toBeVisible();
  await expect(page.getByTestId('control-resend')).toBeHidden();
  const sent = await unconfirmedOnce(page, `/api/admin/tables/${id}/control`, 'saved, but the table did not confirm; try again');
  await page.getByTestId('control-reason').fill('E2E 확인되지 않은 일시정지');
  await page.getByTestId('toggle-pause').click();
  await page.getByTestId('confirm-control').click();
  await reauthIfAsked(page);

  // Saved, so the page shows it paused; what the table has not confirmed is offered once more as it was.
  await expect(page.getByText(/반영을 확인하지 않았습니다|did not confirm the change/)).toBeVisible();
  const again = page.getByTestId('control-resend');
  await expect(again).toHaveText(/새 핸드 중단|Pause new hands/);
  await page.screenshot({ path: 'test-results/console-table-resend.png', fullPage: true });
  await again.click();
  await page.getByTestId('confirm-control').click();
  await reauthIfAsked(page);
  await expect(page.getByText(SAVED)).toBeVisible();
  expect(sent).toEqual([
    { action: 'pause', reason: 'E2E 확인되지 않은 일시정지' },
    { action: 'pause', reason: 'E2E 확인되지 않은 일시정지' },
  ]);
  await expect(again).toBeHidden();
  expect((await saved(page, id)).handsPaused).toBe(true);
});

test('a close the table did not confirm can be sent again from its page', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = table('e2e-ct-close');
  const { page } = await operator(browser);
  await page.goto(`${ADMIN}/tables/${id}`);
  await expect(page.getByTestId('emergency')).toBeVisible();
  const path = `/api/admin/tables/${id}/close`;
  // The room is never asked the first time, as when it cannot be reached: the row alone says closing.
  let closes = 0;
  let carriedOut = 0;
  await page.route(
    (u) => u.pathname === path,
    async (route) => {
      const body = route.request().postDataJSON() as { preview?: boolean } | null;
      if (body?.preview) return route.continue();
      if (++closes > 1) {
        // The password may be asked for first, and the same request comes again: only one that was carried out counts.
        const res = await route.fetch();
        if (res.status() === 200) carriedOut++;
        return route.fulfill({ response: res });
      }
      sql(`UPDATE tables SET status = 'closing', entry_blocked = 1, updated_at = ${Date.now()} WHERE id = '${id}'`);
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'room_unavailable', message: 'the table did not confirm the close; try again' } }) });
    },
  );
  await page.getByTestId('close-table').click();
  await page.getByTestId('confirm-close').click();
  await reauthIfAsked(page);
  await expect(page.getByText(/반영을 확인하지 않았습니다|did not confirm the change/)).toBeVisible();
  const again = page.getByTestId('control-resend');
  await expect(again).toHaveText(/종료|Close/);
  await again.click();
  await expect(page.getByTestId('close-preview')).toBeVisible();
  await page.getByTestId('confirm-close').click();
  await reauthIfAsked(page);
  await expect.poll(async () => (await saved(page, id)).status, { timeout: 30_000 }).toBe('closed');
  expect(carriedOut).toBe(1);
});

test('an administrator without table control is told so on the table page and is offered none of it', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = table('e2e-ct-watch');
  const { page } = await operator(browser, ['dashboard', 'tables']);
  await page.goto(`${ADMIN}/tables/${id}`);
  await expect(page.getByTestId('table-blinds')).toBeVisible();
  await expect(page.getByTestId('control-none')).toHaveText(/테이블 제어|table control/);
  await expect(page.getByTestId('table-timer')).toBeVisible();
  for (const button of ['control-reason', 'toggle-pause', 'toggle-block', 'close-table', 'timer-recover']) {
    await expect(page.getByTestId(button)).toHaveCount(0);
  }
  await page.screenshot({ path: 'test-results/console-table-watch.png', fullPage: true });
});

test('another administrator’s page and a report on them offer nothing only a super admin may do; a member’s still do', async ({ browser }) => {
  test.setTimeout(150_000);
  const { page } = await operator(browser);
  const boss = await operator(browser);
  const member = await signUp(browser);
  const bossId = boss.id;
  const memberId = await idOf(member.page);

  await page.goto(`${ADMIN}/users/${memberId}`);
  await expect(page.getByTestId('suspend')).toBeVisible();
  await expect(page.getByTestId('reset-link')).toBeVisible();
  await expect(page.locator('#member-chips')).toBeVisible();

  await page.goto(`${ADMIN}/users/${bossId}`);
  await expect(page.getByRole('heading', { name: boss.nickname })).toBeVisible();
  await expect(page.getByTestId('suspend')).toHaveCount(0);
  await expect(page.getByTestId('reset-link')).toHaveCount(0);
  await expect(page.locator('#member-chips')).toHaveCount(0);

  const report = (target: string, reporter: string) => {
    sql(
      `INSERT INTO reports (id, reporter_id, target_type, target_id, target_user_id, reason, status, created_at) VALUES ('e2e-ct-${target}', '${reporter}', 'player', '${target}', '${target}', 'abuse', 'open', ${Date.now()})`,
    );
  };
  report(bossId, memberId);
  report(memberId, bossId);
  const suspendIn = (p: Page, target: string) => p.locator(`[data-report="e2e-ct-${target}"]`).getByTestId('report-suspend');
  const listed = async (p: Page) => {
    await p.goto(`${ADMIN}/reports`);
    await expect(p.locator(`[data-report="e2e-ct-${bossId}"]`)).toBeVisible();
    await expect(p.locator(`[data-report="e2e-ct-${memberId}"]`)).toBeVisible();
  };
  await listed(page);
  await expect(suspendIn(page, memberId)).toBeVisible();
  await expect(suspendIn(page, bossId)).toHaveCount(0);

  // An API from before the report said the member's role: the button is there as it was, and the server decides.
  await page.route((u) => u.pathname === '/api/admin/reports', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { items: { target: { role?: string } }[] };
    for (const r of body.items) delete r.target.role;
    await route.fulfill({ response: res, json: body });
  });
  await listed(page);
  await expect(suspendIn(page, memberId)).toBeVisible();

  // Reads reports, but may not suspend anyone.
  const reader = await operator(browser, ['dashboard', 'reports']);
  await listed(reader.page);
  await expect(suspendIn(reader.page, memberId)).toHaveCount(0);
});
