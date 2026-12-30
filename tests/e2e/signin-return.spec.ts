import { expect, type Page } from '@playwright/test';
import { promoteSql } from '../support/grants';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { PASSWORD, signUp, test, widerThanDevice } from './helpers';

const loginButton = (page: Page) => page.getByRole('button', { name: /^(로그인|Log in)$/ });
/** What the page that shows now was opened with (the router's own state): a page signing in led to has none. */
const pageState = (page: Page) => page.evaluate(() => (history.state as { usr?: unknown } | null)?.usr ?? null);

/** Fills in the sign-in form that shows. */
async function logIn(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel(/^(이메일|Email)$/).fill(email);
  await page.getByLabel(/^(비밀번호|Password)$/).fill(password);
  await loginButton(page).click();
}

/** Opens a page signed out. From a blank page: an answer still on its way to the last one would renew its sign-in. */
async function openSignedOut(page: Page, asked: string) {
  await page.goto('about:blank');
  await page.context().clearCookies();
  await page.goto(asked);
}

/** Every read of the account fails until the returned function is called: with this answer, or with none (no network). */
async function failAccount(page: Page, how: { status: number; type: string; body: string } | 'offline', path = '/api/auth/me') {
  const at = (u: URL) => u.pathname === path;
  await page.route(at, (r) =>
    r.request().method() !== 'GET' ? r.fallback() : how === 'offline' ? r.abort('internetdisconnected') : r.fulfill({ status: how.status, contentType: how.type, body: how.body }),
  );
  return () => page.unroute(at);
}
const DOWN = { status: 503, type: 'application/json', body: '{"error":{"code":"internal","message":"down"}}' };
/** What the network in front of the site answers with while it cannot reach it: a page, not JSON. */
const BAD_GATEWAY = { status: 502, type: 'text/html', body: '<html><body>502 Bad Gateway</body></html>' };

test('signing in opens the page asked for, with its query; signed out by hand, the next sign-in opens the lobby', async ({ browser }) => {
  const { page, email } = await signUp(browser);
  for (const asked of ['/me/hands?position=BTN', '/table/e2e-six', '/tournaments']) {
    await openSignedOut(page, asked);
    await expect(page).toHaveURL('/login');
    await logIn(page, email);
    await expect(page).toHaveURL(asked);
    // Nothing is left for the page's own "← back" to take for the page behind it.
    expect(await pageState(page)).toBeNull();
  }
  await expect(page.getByTestId('settings-open')).toBeVisible();

  // Signed out from a page: whoever signs in next starts at the lobby, not where the last one was.
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-logout').click();
  await expect(loginButton(page)).toBeVisible();
  await logIn(page, email);
  await expect(page).toHaveURL('/');
  await page.goto('/me?tab=account');
  await page.getByTestId('me-logout').click();
  await expect(loginButton(page)).toBeVisible();
  await logIn(page, email);
  await expect(page).toHaveURL('/');
});

test('the page asked for is still opened after signing up, and after a password reset on the way', async ({ browser }) => {
  const { page, email } = await signUp(browser, { asked: '/leaderboard' });
  await expect(page.getByTestId('settings-open')).toBeVisible();

  await openSignedOut(page, '/friends/settings');
  // To the sign-up form and back.
  await page.getByRole('link', { name: '회원가입' }).click();
  await expect(page).toHaveURL('/register');
  await page.getByRole('link', { name: '로그인' }).click();
  await expect(page).toHaveURL('/login');
  // To the reset form and back, then through it.
  await page.getByRole('link', { name: '비밀번호를 잊으셨나요?' }).click();
  await page.getByRole('link', { name: '로그인' }).click();
  await expect(page).toHaveURL('/login');
  await page.getByRole('link', { name: '비밀번호를 잊으셨나요?' }).click();
  // The page loads on demand: until it is there the sign-in form still shows, with a field of the same name.
  const request = page.getByRole('button', { name: '재설정 링크 요청' });
  await expect(request).toBeVisible();
  await page.getByLabel('이메일').fill(email);
  await request.click();
  await page.getByRole('link', { name: '/reset?token=…' }).click();
  const next = 'Another456!';
  await page.getByLabel('새 비밀번호', { exact: true }).fill(next);
  await page.getByLabel('비밀번호 확인', { exact: true }).fill(next);
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page).toHaveURL('/login');
  const done = page.getByText('비밀번호가 변경되었습니다. 다시 로그인해 주세요.');
  await expect(done).toBeVisible();
  // Said once: back from the sign-up form it is gone, and the page asked for is not.
  await page.getByRole('link', { name: '회원가입' }).click();
  await expect(page).toHaveURL('/register');
  await page.getByRole('link', { name: '로그인' }).click();
  await expect(page).toHaveURL('/login');
  await expect(done).toHaveCount(0);
  await logIn(page, email, next);
  await expect(page).toHaveURL('/friends/settings');
});

test('signing in never leads to another site', async ({ browser, baseURL }) => {
  const { page, email } = await signUp(browser);
  const site = new URL(baseURL!).origin;
  // An address of this site whose path alone reads as another site's (the server takes the second slash out).
  await openSignedOut(page, `${site}//evil.example/x`);
  await expect(loginButton(page)).toBeVisible();
  await logIn(page, email);
  await expect(page).toHaveURL(`${site}/evil.example/x`);
  // Another site as the page to come back to.
  for (const from of ['https://evil.example/x', '//evil.example/x', '/\\evil.example/x']) {
    await openSignedOut(page, '/login');
    await expect(loginButton(page)).toBeVisible();
    await page.evaluate((f) => history.replaceState({ usr: { from: f }, key: 'k', idx: 0 }, '', '/login'), from);
    await page.reload();
    await logIn(page, email);
    await expect(page, from).toHaveURL(`${site}/`);
  }
});

test('a sign-in that ends at a table asks to sign in once and comes back to the table', async ({ browser }) => {
  const { page, email } = await signUp(browser);
  // The table finds out by itself, not through the account's own socket.
  await page.routeWebSocket(/\/ws\/realtime$/, (ws) => ws.close());
  await page.goto('/table/e2e-six');
  await expect(page.getByTestId('table-title')).toBeVisible();
  const visited: string[] = [];
  page.on('framenavigated', (f) => void (f === page.mainFrame() && visited.push(new URL(f.url()).pathname)));
  expect(await page.evaluate(async () => (await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status)).toBe(200);
  await expect(loginButton(page)).toBeVisible();
  // It stays: the table does not come back by itself, to end the same way again.
  await page.waitForTimeout(5_000);
  await expect(loginButton(page)).toBeVisible();
  expect(new Set(visited)).toEqual(new Set(['/login']));
  await logIn(page, email);
  await expect(page).toHaveURL('/table/e2e-six');
});

test('while the account cannot be read, the page says so and keeps its address; only a 401 asks to sign in', async ({ browser }) => {
  const { page } = await signUp(browser);
  const asked = '/me/hands?position=BTN';
  const failed = page.getByTestId('account-failed');
  const retry = page.getByTestId('account-failed-retry');
  for (const how of [DOWN, BAD_GATEWAY, 'offline'] as const) {
    const restore = await failAccount(page, how);
    await page.goto(asked);
    await expect(failed).toContainText('불러오지 못했습니다');
    await expect(page).toHaveURL(asked);
    await expect(loginButton(page)).toHaveCount(0);
    // Tried again while it still fails: the same words, and the button can be pressed again.
    await retry.click();
    await expect(retry).toBeEnabled();
    await expect(failed).toBeVisible();
    await restore();
    await retry.click();
    await expect(page.getByTestId('hands-position')).toHaveValue('BTN');
    await expect(page).toHaveURL(asked);
  }

  // How it looks, on a desktop and on a phone, in both languages.
  await failAccount(page, DOWN);
  for (const locale of ['ko', 'en'] as const) {
    await page.evaluate((l) => localStorage.setItem('jc.locale', l), locale);
    for (const [name, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(asked);
      await expect(failed).toContainText(locale === 'ko' ? '불러오지 못했습니다' : "Couldn't load");
      expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await widerThanDevice(page)).toBe(false);
      await page.screenshot({ path: `test-results/account-failed-${name}-${locale}.png`, animations: 'disabled' });
    }
  }

  // Coming back to the tab reads the account again, with no press.
  await page.unrouteAll();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByTestId('hands-position')).toHaveValue('BTN');

  // Signed out is a 401.
  await openSignedOut(page, asked);
  await expect(page).toHaveURL('/login');
  await expect(loginButton(page)).toBeVisible();
  await expect(failed).toHaveCount(0);
});

test('an open page stays, with what was typed, when a later read of the account fails', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/board/write');
  const title = page.getByRole('textbox').first();
  await title.fill('쓰던 글');
  for (const how of [DOWN, 'offline'] as const) {
    const restore = await failAccount(page, how);
    const read = how === 'offline' ? page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/auth/me')) : page.waitForResponse((r) => r.url().endsWith('/api/auth/me'));
    // One read for each time the tab comes back, 2 s apart at least (AuthProvider).
    await page.waitForTimeout(2_100);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await read;
    await page.waitForTimeout(500);
    await expect(page).toHaveURL('/board/write');
    await expect(title).toHaveValue('쓰던 글');
    await restore();
  }
});

test('the console: a failed read of the administrator keeps the page, or says so and offers to load it again; only a refusal signs out', async ({ browser }) => {
  const { email } = await signUp(browser);
  sql(promoteSql(`email = '${email}'`));
  const page = await adminLogin(browser, email);
  const ME = '/api/admin/auth/me';
  const failed = page.getByTestId('account-failed');
  const search = page.getByRole('textbox').first();

  // Open, with something typed: another request finds a switch turned off, which reads the administrator again.
  await page.getByRole('link', { name: '회원', exact: true }).click();
  await search.fill('쓰던 검색');
  let restore = await failAccount(page, DOWN, ME);
  await page.route(/\/api\/admin\/users\?/, (r) => r.fulfill({ status: 403, contentType: 'application/json', body: '{"error":{"code":"permission_off","message":"switched off"}}' }));
  const read = page.waitForResponse((r) => r.url().endsWith(ME));
  await search.press('Enter');
  await read;
  await page.waitForTimeout(500);
  await expect(search).toHaveValue('쓰던 검색');
  await expect(loginButton(page)).toHaveCount(0);
  await page.unroute(/\/api\/admin\/users\?/);
  // Signed out by hand after such a failure: the sign-in form, not the failure.
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(loginButton(page)).toBeVisible();
  await expect(failed).toHaveCount(0);
  await restore();
  await logIn(page, email);
  await expect(page.getByTestId('select-all')).toBeVisible();

  // The first read of a page.
  for (const how of [DOWN, 'offline'] as const) {
    await restore();
    restore = await failAccount(page, how, ME);
    await page.goto(`${ADMIN}/users`);
    await expect(failed).toBeVisible();
    await expect(loginButton(page)).toHaveCount(0);
    expect((await page.getByTestId('account-failed-reload').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  for (const [name, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: `test-results/admin-account-failed-${name}.png`, animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await restore();
  await page.getByTestId('account-failed-reload').click();
  await expect(page.getByTestId('select-all')).toBeVisible();
  await expect(page).toHaveURL(`${ADMIN}/users`);

  // No longer an administrator (403), then signed out (401).
  sql(`UPDATE users SET role = 'user' WHERE email = '${email}'`);
  await page.reload();
  await expect(loginButton(page)).toBeVisible();
  await page.context().clearCookies();
  await page.reload();
  await expect(loginButton(page)).toBeVisible();
  await expect(failed).toHaveCount(0);
});
