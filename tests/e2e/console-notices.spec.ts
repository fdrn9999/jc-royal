import { expect, type Browser, type Page } from '@playwright/test';
import { signUp, test, uid } from './helpers';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { promoteSql } from '../support/grants';

/** An administrator with these features only, on the notices and maintenance page. */
async function servicePage(browser: Browser, grants?: string[]) {
  const op = await signUp(browser);
  sql(promoteSql(`email = '${op.email}'`, grants));
  await op.page.close();
  const page = await adminLogin(browser, op.email);
  await page.goto(`${ADMIN}/service`);
  return page;
}

async function fillNotice(page: Page, title: string) {
  await page.getByTestId('notice-new').click();
  const form = page.getByTestId('notice-form');
  await form.getByTestId('notice-title-ko').fill(title);
  await form.getByTestId('notice-title-en').fill(`${title} en`);
  await form.getByLabel(/내용 \(한국어|Body \(Korean/).fill('본문');
  await form.getByLabel(/내용 \(영어|Body \(English/).fill('Body');
}

/** The server takes the first notice saved; its answer never arrives. */
async function loseFirstAnswer(page: Page) {
  let lost = 0;
  await page.route('**/api/admin/service/notices', async (r) => {
    if (r.request().method() !== 'POST' || lost++) return r.fallback();
    await r.fetch();
    await r.abort('connectionreset');
  });
}

for (const [grant, mine, other] of [
  ['notices', 'notices-panel', 'maintenance-panel'],
  ['maintenance', 'maintenance-panel', 'notices-panel'],
] as const) {
  test(`an administrator with only the ${grant} feature sees that part of the page and no refusal`, async ({ browser }) => {
    const page = await servicePage(browser, ['dashboard', grant]);
    await expect(page.getByTestId(mine)).toBeVisible();
    await expect(page.getByTestId(mine).getByTestId('page-loading')).toHaveCount(0);
    await expect(page.getByTestId(other)).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}

test('a notice saved again, its first answer lost, is posted once', async ({ browser }) => {
  const page = await servicePage(browser);
  const title = uid('E2E 다시 ');
  try {
    await fillNotice(page, title);
    await loseFirstAnswer(page);
    const save = page.getByTestId('notice-save');
    await save.click();
    await expect(page.getByTestId('notice-form-error')).toBeVisible();
    await save.click();
    await expect(page.getByTestId('notice-form')).toHaveCount(0);
    await expect(page.getByTestId('notice-msg')).toHaveText(/저장|Saved/);
    await expect(page.getByTestId('notice-row').filter({ hasText: title })).toHaveCount(1);

    // The next notice is another one.
    await fillNotice(page, `${title} 둘째`);
    await save.click();
    await expect(page.getByTestId('notice-row').filter({ hasText: title })).toHaveCount(2);
  } finally {
    sql(`DELETE FROM service_notices WHERE title_ko LIKE '${title}%'`);
  }
});

test('a notice changed after its first answer was lost says it was posted already', async ({ browser }) => {
  const page = await servicePage(browser);
  const title = uid('E2E 바꿈 ');
  try {
    await fillNotice(page, title);
    await loseFirstAnswer(page);
    const save = page.getByTestId('notice-save');
    await save.click();
    await expect(page.getByTestId('notice-form-error')).toBeVisible();
    await page.getByTestId('notice-title-ko').fill(`${title} 둘째`);
    await save.click();
    await expect(page.getByTestId('notice-form-error')).toHaveText(/이미 올라간|already posted/);
    // The list behind shows the one that was, to be edited there.
    await page.getByRole('dialog').getByRole('button', { name: /^취소$|^Cancel$/ }).click();
    const row = page.getByTestId('notice-row').filter({ hasText: title });
    await expect(row).toHaveCount(1);
    await expect(row).not.toContainText('둘째');
  } finally {
    sql(`DELETE FROM service_notices WHERE title_ko LIKE '${title}%'`);
  }
});

test('ending a notice asks first', async ({ browser }) => {
  const page = await servicePage(browser);
  const title = uid('E2E 내리기 ');
  try {
    await fillNotice(page, title);
    await page.getByTestId('notice-save').click();
    const row = page.getByTestId('notice-row').filter({ hasText: title });
    await expect(row).toContainText(/게시 중|Live/);
    await row.getByTestId('notice-end').click();
    const ask = page.getByRole('dialog').filter({ has: page.getByTestId('notice-confirm') });
    await expect(ask).toContainText(title);
    await ask.getByRole('button', { name: /^취소$|^Cancel$/ }).click();
    await expect(ask).toHaveCount(0);
    await expect(row).toContainText(/게시 중|Live/);

    await row.getByTestId('notice-end').click();
    await page.getByTestId('notice-confirm').click();
    await expect(row).toContainText(/게시 종료|Ended/);
    await expect(row.getByTestId('notice-end')).toHaveCount(0);
  } finally {
    sql(`DELETE FROM service_notices WHERE title_ko LIKE '${title}%'`);
  }
});

test('changing maintenance under way names the time it started', async ({ browser }) => {
  const page = await servicePage(browser);
  const id = uid('e2e-maint-');
  const now = Date.now();
  // Straight into the database: no table is told, and none of the other tests meets it.
  sql(`INSERT INTO maintenance_windows (id, starts_at, ends_at, block_login, created_by, created_at, updated_at) VALUES ('${id}', ${now - 95 * 60_000}, ${now + 60 * 60_000}, 0, 'e2e', ${now}, ${now})`);
  try {
    await page.reload();
    const span = await page.getByTestId('maint-current').locator('.font-mono').innerText();
    const start = span.split(' – ')[0]!;
    await page.getByTestId('maint-edit').click();
    await page.getByTestId('maint-reason').fill('E2E 연장');
    await page.getByTestId('maint-save').click();
    const ask = page.getByRole('dialog').filter({ has: page.getByTestId('maint-confirm') });
    await expect(ask).toContainText(start);
  } finally {
    sql(`DELETE FROM maintenance_windows WHERE id = '${id}'`);
  }
});
