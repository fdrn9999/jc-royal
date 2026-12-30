import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { PASSWORD, signUp, test, uid } from './helpers';
import { promoteSql } from '../support/grants';

async function operator(browser: Browser, opts: { mobile?: boolean } = {}) {
  const op = await signUp(browser);
  sql(promoteSql(`email = '${op.email}'`));
  return adminLogin(browser, op.email, opts);
}

/** Keeps every POST to `path` waiting until `release()`, and counts them. */
async function holdPosts(page: Page, path: (pathname: string) => boolean) {
  let sent = 0;
  let release = () => {};
  const go = new Promise<void>((r) => (release = r));
  await page.route(
    (u) => path(u.pathname),
    async (route) => {
      if (route.request().method() === 'POST') {
        sent += 1;
        await go;
      }
      await route.continue();
    },
  );
  return { sent: () => sent, release: () => release() };
}

/** Two presses before the page could draw anything in between: only the first one may count. */
const pressTwice = (b: Locator) => b.evaluate((el: HTMLElement) => { el.click(); el.click(); });

/** A new member's page in the console. */
async function memberPage(browser: Browser) {
  const member = await signUp(browser);
  const id = await member.page.evaluate(async () => ((await (await fetch('/api/auth/me')).json()) as { id: string }).id);
  const page = await operator(browser);
  await page.goto(`${ADMIN}/users/${id}`);
  await expect(page.getByTestId('reset-link')).toBeVisible();
  return { page, id };
}

test('a table is opened once however often Save is pressed, and the button waits while it is sent', async ({ browser }) => {
  const page = await operator(browser);
  await page.goto(`${ADMIN}/tables`);
  const posts = await holdPosts(page, (p) => p === '/api/admin/tables');
  const name = uid('E2E 한번만 ');
  await page.getByTestId('create-table').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^이름$|^Name$/).fill(name);
  const save = dialog.getByRole('button', { name: /^저장$|^Save$/ });
  await pressTwice(save);
  await expect.poll(posts.sent).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(posts.sent(), 'requests for one table').toBe(1);
  await expect(save).toBeDisabled();
  await dialog.getByLabel(/^이름$|^Name$/).press('Enter');
  posts.release();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('feedback')).toHaveText(/저장|Saved/);
  expect(posts.sent()).toBe(1);
  const total = await page.evaluate(async (q) => ((await (await fetch(`/api/admin/tables?paged=1&q=${encodeURIComponent(q)}`)).json()) as { total: number }).total, name);
  expect(total, 'tables with the name').toBe(1);

  // The next table is a new one: the guard ends with the answer.
  await page.getByTestId('create-table').click();
  await expect(save).toBeEnabled();
});

for (const mobile of [false, true]) {
  test(`a refused table says why inside its dialog, which stays open with what was typed${mobile ? ' (phone size)' : ''}`, async ({ browser }) => {
    const page = await operator(browser, { mobile });
    await page.goto(`${ADMIN}/tables`);
    const name = uid('E2E 거절 ');
    await page.getByTestId('create-table').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^이름$|^Name$/).fill(name);
    const small = dialog.getByLabel(/^SB$|스몰 블라인드|Small blind/i);
    await small.fill('50');
    const save = dialog.getByRole('button', { name: /^저장$|^Save$/ });
    await save.click();
    const why = dialog.getByRole('alert');
    await expect(why).toContainText('입력값이 올바르지 않습니다');
    await expect(why).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(save).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(dialog.getByLabel(/^이름$|^Name$/)).toHaveValue(name);
    await expect(small).toHaveValue('50');
    await page.screenshot({ path: `test-results/console-create-refused-${mobile ? 'phone' : 'desktop'}.png` });

    await small.fill('5');
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('link', { name })).toBeVisible();

    // A refusal does not wait in the dialog for the next table, nor on the page once the dialog is closed.
    await page.getByTestId('create-table').click();
    await small.fill('50');
    await save.click();
    await expect(why).toBeVisible();
    await dialog.getByRole('button', { name: /^취소$|^Cancel$/ }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByTestId('create-table').click();
    await expect(dialog).toBeVisible();
    await expect(why).toHaveCount(0);
  });
}

test('one press sequence on the reset link asks for one link', async ({ browser }) => {
  const { page } = await memberPage(browser);
  const posts = await holdPosts(page, (p) => p.endsWith('/reset-link'));
  const button = page.getByTestId('reset-link');
  await pressTwice(button);
  await expect.poll(posts.sent).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(posts.sent(), 'requests for one link').toBe(1);
  await expect(button).toBeDisabled();
  posts.release();
  // The password is asked once and the link comes with the same press.
  await page.getByTestId('reauth-password').fill(PASSWORD);
  await page.getByTestId('reauth-confirm').click();
  await expect(page.getByTestId('reset-result')).toBeVisible();
  await expect(button).toBeEnabled();
});

/** Two actions sent together, neither with a recent password: the disconnect is refused first, the reset link while the password is already asked. */
async function twoWaiting(page: Page) {
  let bothSent = () => {};
  const both = new Promise<void>((r) => (bothSent = r));
  let disconnected = () => {};
  const first = new Promise<void>((r) => (disconnected = r));
  await page.route(
    (u) => u.pathname.endsWith('/disconnect'),
    async (route) => {
      if ((route.request().postDataJSON() as { preview?: boolean }).preview) return route.continue();
      await both;
      const answer = await route.fetch();
      await route.fulfill({ response: answer });
      disconnected();
    },
  );
  let refused = 0;
  await page.route(
    (u) => u.pathname.endsWith('/reset-link'),
    async (route) => {
      bothSent();
      await first;
      if (refused === 0) await expect(page.getByTestId('reauth-confirm')).toBeVisible();
      refused += 1;
      const answer = await route.fetch();
      await route.fulfill({ response: answer });
    },
  );
  const form = page.getByTestId('disconnect-form');
  await form.getByLabel(/사유|Reason/).fill('E2E 두 요청');
  await form.getByTestId('disconnect').click();
  await page.getByTestId('confirm-end').click();
  await page.getByTestId('reset-link').click();
  await expect(page.getByTestId('reauth-confirm')).toBeVisible();
  await expect.poll(() => refused).toBe(1);
  await page.waitForTimeout(300);
}

test('two actions that wait for the password both go on with the one answer', async ({ browser }) => {
  const { page } = await memberPage(browser);
  await twoWaiting(page);
  await page.getByTestId('reauth-password').fill(PASSWORD);
  await page.getByTestId('reauth-confirm').click();
  await expect(page.getByTestId('reset-result')).toBeVisible();
  await expect(page.getByTestId('kick-result')).toBeVisible();
  await expect(page.getByTestId('reauth-confirm')).toHaveCount(0);
  await expect(page.getByTestId('reset-link')).toBeEnabled();
});

test('two actions that wait for the password both end when it is cancelled', async ({ browser }) => {
  const { page } = await memberPage(browser);
  await twoWaiting(page);
  await page.getByRole('dialog').getByRole('button', { name: /^취소$|^Cancel$/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('feedback')).toContainText('비밀번호 재확인을 취소했습니다');
  await expect(page.getByTestId('reset-link')).toBeEnabled();
  await expect(page.getByTestId('reset-result')).toHaveCount(0);
});

test('no answer to the action repeated after the password: the console says the server is away, until the next answer', async ({ browser }) => {
  const { page } = await memberPage(browser);
  await page.getByTestId('reset-link').click();
  await expect(page.getByTestId('reauth-confirm')).toBeVisible();
  await expect(page.getByTestId('conn-banner')).toHaveCount(0);
  const link = (u: URL) => u.pathname.endsWith('/reset-link');
  await page.route(link, (r) => r.abort('connectionrefused'));
  await page.getByTestId('reauth-password').fill(PASSWORD);
  await page.getByTestId('reauth-confirm').click();
  await expect(page.getByTestId('feedback')).toContainText('서버에 연결하지 못했습니다');
  await expect(page.getByTestId('conn-banner')).toContainText('서버에 연결하지 못했습니다');
  await page.unroute(link);
  await page.getByTestId('reset-link').click();
  await expect(page.getByTestId('reset-result')).toBeVisible();
  await expect(page.getByTestId('conn-banner')).toHaveCount(0);
});

/** Answers every POST to `path` as a server that is under maintenance does, until `end()`. */
async function refusePosts(page: Page, path: string) {
  const match = (u: URL) => u.pathname === path;
  await page.route(match, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'refused by the test' } }) })
      : route.continue(),
  );
  return { end: () => page.unroute(match) };
}

for (const mobile of [false, true]) {
  const size = mobile ? ' (phone size)' : '';

  test(`a refused board notice says why inside its dialog, which keeps the text${size}`, async ({ browser }) => {
    const page = await operator(browser, { mobile });
    await page.goto(`${ADMIN}/board`);
    const refused = await refusePosts(page, '/api/admin/board/notices');
    const title = uid('E2E 게시판 거절 ');
    await page.getByTestId('new-notice').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByTestId('board-notice-title').fill(title);
    await dialog.getByLabel(/^내용$|^Body$/).fill('본문은 거절된 뒤에도 남습니다.');
    const save = dialog.getByTestId('board-notice-save');
    await save.click();
    const why = dialog.getByRole('alert');
    await expect(why).toBeVisible();
    await expect(why).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(dialog.getByTestId('board-notice-title')).toHaveValue(title);
    await page.screenshot({ path: `test-results/console-board-refused-${mobile ? 'phone' : 'desktop'}.png` });

    // Neither the next notice nor the page keeps the refusal of the one that was given up.
    await dialog.getByRole('button', { name: /^취소$|^Cancel$/ }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByTestId('new-notice').click();
    await expect(dialog).toBeVisible();
    await expect(why).toHaveCount(0);

    await refused.end();
    await dialog.getByTestId('board-notice-title').fill(title);
    await dialog.getByLabel(/^내용$|^Body$/).fill('본문');
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('feedback')).toHaveText(/저장|Saved/);
  });

  test(`a refused service notice says why inside its dialog, which keeps the text${size}`, async ({ browser }) => {
    const page = await operator(browser, { mobile });
    await page.goto(`${ADMIN}/service`);
    const refused = await refusePosts(page, '/api/admin/service/notices');
    const title = uid('E2E 거절 ');
    await page.getByTestId('notice-new').click();
    const form = page.getByRole('dialog').filter({ has: page.getByTestId('notice-form') });
    await form.getByTestId('notice-title-ko').fill(title);
    await form.getByTestId('notice-title-en').fill(`${title} en`);
    await form.getByLabel(/내용 \(한국어|Body \(Korean/).fill('본문');
    await form.getByLabel(/내용 \(영어|Body \(English/).fill('Body');
    const save = form.getByTestId('notice-save');
    await save.click();
    const why = form.getByRole('alert');
    await expect(why).toBeVisible();
    await expect(why).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(form.getByTestId('notice-title-ko')).toHaveValue(title);
    await page.screenshot({ path: `test-results/console-notice-refused-${mobile ? 'phone' : 'desktop'}.png` });

    // The same after the question that a message to every inbox asks first.
    await form.getByTestId('notice-inbox').check();
    await expect(why).toBeVisible();
    await save.click();
    await page.getByTestId('notice-confirm').click();
    await expect(page.getByTestId('notice-confirm')).toHaveCount(0);
    await expect(why).toBeInViewport({ ratio: 1 });

    await form.getByRole('button', { name: /^취소$|^Cancel$/ }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByTestId('notice-new').click();
    await expect(form).toBeVisible();
    await expect(why).toHaveCount(0);

    await refused.end();
    await form.getByTestId('notice-title-ko').fill(title);
    await form.getByTestId('notice-title-en').fill(`${title} en`);
    await form.getByLabel(/내용 \(한국어|Body \(Korean/).fill('본문');
    await form.getByLabel(/내용 \(영어|Body \(English/).fill('Body');
    await save.click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('notice-msg')).toHaveText(/저장|Saved/);
    // It is live now: no other test shall meet it on its pages.
    sql(`DELETE FROM service_notices WHERE title_ko = '${title}'`);
  });
}
