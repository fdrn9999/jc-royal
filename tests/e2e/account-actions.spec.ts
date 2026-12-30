import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { promoteSql } from '../support/grants';
import { adminLogin, sql } from './analytics-helpers';
import { PASSWORD, signUp, switchMember, test, uid, widerThanDevice } from './helpers';

/** Same-origin JSON call with the page's session. */
async function call<T = any>(page: Page, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([p, b]) => {
      const r = await fetch(p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      return (await r.json()) as T;
    },
    [path, body] as const,
  );
}
const idOf = async (page: Page) => (await call<{ id: string }>(page, '/api/auth/me')).id;

const loginButton = (page: Page) => page.getByRole('button', { name: /^(로그인|Log in)$/ });
async function logIn(page: Page, email: string) {
  await page.getByLabel(/^(이메일|Email)$/).fill(email);
  await page.getByLabel(/^(비밀번호|Password)$/).fill(PASSWORD);
  await loginButton(page).click();
}

type How = 'down' | 'offline';
const DOWN = { status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"down"}}' };
/** Every such request fails until the returned function is called: with a 503, or with no answer at all. */
async function fail(page: Page, method: string, path: string | RegExp, how: How = 'down') {
  const at = (u: URL) => (typeof path === 'string' ? u.pathname === path : path.test(u.pathname + u.search));
  await page.route(at, (r) => (r.request().method() !== method ? r.fallback() : how === 'offline' ? r.abort('internetdisconnected') : r.fulfill(DOWN)));
  return () => page.unroute(at);
}
/** Every such request waits until the returned function is called, and then goes on as it would have. */
async function hold(page: Page, method: string, path: string | RegExp) {
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  await page.route(
    (u) => (typeof path === 'string' ? u.pathname === path : path.test(u.pathname)),
    async (r) => {
      if (r.request().method() === method) await held;
      await r.fallback();
    },
  );
  return go;
}
/** The first such request reaches the server, and its answer waits until `go`. `taken`: the server has answered it. */
async function holdAnswer(page: Page, method: string, path: string) {
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  const state = { go, taken: false };
  let first = true;
  await page.route(
    (u) => u.pathname === path,
    async (r) => {
      if (r.request().method() !== method || !first) return r.fallback();
      first = false;
      const response = await r.fetch();
      state.taken = true;
      await held;
      await r.fulfill({ response });
    },
  );
  return state;
}

const SIZES = [
  ['desktop', 1440, 900],
  ['phone', 390, 844],
] as const;
/** How it looks on a desktop and on a phone; what failed is in view on both, and the page is no wider than the screen. */
async function look(page: Page, name: string, seen: Locator) {
  for (const [size, width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await seen.scrollIntoViewIfNeeded();
    await expect(seen).toBeInViewport();
    expect(await widerThanDevice(page)).toBe(false);
    await page.screenshot({ path: `test-results/actions-${name}-${size}.png`, animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

const NOT_OUT = '로그아웃하지 못했습니다';

test('a sign-out that fails says so and leaves the page as it is; pressed again, it signs out', async ({ browser }) => {
  test.setTimeout(150_000);
  const { page, email } = await signUp(browser);
  const said = page.locator('header').getByRole('alert');
  const inHeader = page.locator('header').getByRole('button', { name: '로그아웃', exact: true });
  const fromSettings = async () => {
    await page.getByTestId('settings-open').click();
    await page.getByTestId('settings-logout').click();
  };
  for (const how of ['down', 'offline'] as const) {
    await page.goto('/');
    const restore = await fail(page, 'POST', '/api/auth/logout', how);
    await fromSettings();
    await expect(said).toContainText(NOT_OUT);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL('/');
    // It belongs to the page it was said on.
    await page.getByTestId('nav-tournaments').click();
    await expect(page).toHaveURL('/tournaments');
    await expect(said).toHaveCount(0);
    await inHeader.click();
    await expect(said).toContainText(NOT_OUT);
    await expect(inHeader).toBeEnabled();
    await restore();
  }
  // On a phone, where the settings have the only button, and scrolled down the page.
  const restore = await fail(page, 'POST', '/api/auth/logout');
  await page.goto('/');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await fromSettings();
  await expect(said).toBeInViewport();
  await look(page, 'logout-failed', said);
  await restore();
  await inHeader.click();
  await expect(loginButton(page)).toBeVisible();
  await logIn(page, email);
  await expect(page).toHaveURL('/');

  // My Page has a button of its own; that is said in the header too, once.
  await page.goto('/me?tab=account');
  const again = await fail(page, 'POST', '/api/auth/logout');
  await page.getByTestId('me-logout').click();
  await expect(said).toContainText(NOT_OUT);
  await expect(said).toBeInViewport();
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(page).toHaveURL('/me?tab=account');
  await look(page, 'me-logout-failed', said);
  await again();
  // The sign-in was gone already: that is signed out too.
  await page.route('**/api/auth/logout', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":{"code":"unauthorized","message":"login required"}}' }));
  await page.getByTestId('me-logout').click();
  await expect(loginButton(page)).toBeVisible();
});

test('a sign-out asked for on My Page that fails after the page was left is said on the page that shows by then', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/me?tab=account');
  await fail(page, 'POST', '/api/auth/logout', 'offline');
  const go = await hold(page, 'POST', '/api/auth/logout');
  await page.getByTestId('me-logout').click();
  await expect(page.getByTestId('me-logout')).toBeDisabled();
  await page.getByTestId('nav-tournaments').click();
  await expect(page).toHaveURL('/tournaments');
  await expect(page.getByTestId('me-logout')).toHaveCount(0);
  go();
  await expect(page.getByRole('alert').filter({ hasText: NOT_OUT })).toBeInViewport();
});

test('a sign-out that waits for a setting not saved yet shows that it is at work', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.route(
    (u) => u.pathname === '/api/me/settings',
    (r) => (r.request().method() === 'PUT' ? undefined : r.fallback()),
  );
  await page.getByTestId('settings-open').click();
  await page.getByRole('dialog').getByLabel('4색 덱', { exact: true }).check();
  const button = page.getByTestId('settings-logout');
  await button.click();
  await expect(button).toBeDisabled({ timeout: 1_500 });
  await page.screenshot({ path: 'test-results/actions-logout-waits-desktop.png' });
  await expect(loginButton(page)).toBeVisible();
});

test('ending the sign-in of another device: a failure is said and the device stays listed; pressed again, it goes', async ({ browser }) => {
  const { page, email } = await signUp(browser);
  const other = await (await browser.newContext()).newPage();
  await other.goto('/login');
  await logIn(other, email);
  await expect(other).toHaveURL('/');

  await page.goto('/me?tab=account');
  const account = page.getByTestId('me-panel-account');
  const end = account.getByRole('listitem').getByRole('button', { name: '로그아웃', exact: true });
  await expect(end).toHaveCount(1);
  for (const how of ['down', 'offline'] as const) {
    const restore = await fail(page, 'DELETE', /^\/api\/auth\/me\/sessions\//, how);
    await end.click();
    await expect(account.getByRole('alert')).toContainText('로그아웃하지 못했습니다');
    await expect(end).toBeEnabled();
    if (how === 'down') await look(page, 'revoke-failed', account.getByRole('alert'));
    await restore();
  }
  // It goes from the list even when the list cannot be read again.
  await fail(page, 'GET', '/api/auth/me/sessions');
  await end.click();
  await expect(end).toHaveCount(0);
  await expect(account.getByRole('alert')).toHaveCount(0);
  await other.reload();
  await expect(loginButton(other)).toBeVisible();
});

test('a password reset in a browser still signed in ends at the sign-in page, which says that it worked', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/reset?token=used-here-only');
  // The server ends the member's sign-ins with the reset.
  await page.route('**/api/auth/password-reset/confirm', async (r) => {
    await page.context().clearCookies();
    await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.getByLabel('새 비밀번호', { exact: true }).fill('Another456!');
  await page.getByLabel('비밀번호 확인', { exact: true }).fill('Another456!');
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page).toHaveURL('/login');
  const done = page.getByRole('status').filter({ hasText: '비밀번호가 변경되었습니다' });
  await expect(done).toBeVisible();
  await look(page, 'reset-done', done);
  // A sign-in that is refused takes its place.
  await page.getByLabel('이메일', { exact: true }).fill('nobody@e2e.dev');
  await page.getByLabel('비밀번호', { exact: true }).fill('Wrong12345!');
  await loginButton(page).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(done).toHaveCount(0);
});

test('My Page: what was refused is an error to the eye and to a screen reader, what was saved is not; a deleted account leaves', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/me?tab=account');
  const account = page.getByTestId('me-panel-account');
  const alert = account.getByRole('alert');
  const saved = account.getByRole('status').filter({ hasText: '저장되었습니다.' });
  const change = page.getByRole('button', { name: '비밀번호 변경', exact: true });
  const next = 'Another456!';
  const fill = async (current: string) => {
    await page.getByLabel('현재 비밀번호', { exact: true }).fill(current);
    await page.getByLabel('새 비밀번호', { exact: true }).fill(next);
    await page.getByLabel('비밀번호 확인', { exact: true }).fill(next);
    await change.click();
  };
  await fill('Wrong12345!');
  await expect(alert).toContainText('올바르지 않습니다');
  await expect(alert).toHaveClass(/text-danger/);
  await look(page, 'password-refused', alert);
  await fill(PASSWORD);
  await expect(saved).toBeVisible();
  await expect(alert).toHaveCount(0);

  await page.goto('/me?tab=account');
  const save = page.getByRole('button', { name: '저장', exact: true });
  const restore = await fail(page, 'PATCH', '/api/auth/me');
  await save.click();
  await expect(alert).toHaveClass(/text-danger/);
  await restore();
  await save.click();
  await expect(saved).toBeVisible();
  await expect(alert).toHaveCount(0);

  await page.getByRole('button', { name: '회원 탈퇴', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('비밀번호', { exact: true }).fill('Wrong12345!');
  await dialog.getByRole('button', { name: '회원 탈퇴', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('올바르지 않습니다');
  // Deleted, and the sign-out after it gets no answer: the page does not go on as that member.
  await fail(page, 'POST', '/api/auth/logout', 'offline');
  await dialog.getByLabel('비밀번호', { exact: true }).fill(next);
  await dialog.getByRole('button', { name: '회원 탈퇴', exact: true }).click();
  await expect(loginButton(page)).toBeVisible();
});

test('a player card: a request or a block that failed is said as an error, beside the button to press again', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const post = await call<{ id: string }>(b.page, '/api/board/posts', { title: 'E2E 카드 확인', body: '작성자 이름을 눌러 봅니다' });
  await a.page.goto(`/board/${post.id}`);
  await a.page.getByTestId('author-name').first().click();
  const card = a.page.getByTestId('player-card');
  const alert = card.getByRole('alert');

  let restore = await fail(a.page, 'POST', '/api/friends/requests');
  await card.getByTestId('player-befriend').click();
  await expect(alert).toHaveClass(/text-danger/);
  await restore();
  await card.getByTestId('player-befriend').click();
  await expect(card.getByRole('status')).toContainText('친구 요청을 보냈습니다');
  await expect(alert).toHaveCount(0);

  restore = await fail(a.page, 'PUT', /^\/api\/blocks\//);
  await card.getByTestId('player-block').click();
  const yes = card.getByTestId('block-confirm-yes');
  await yes.click();
  await expect(alert).toHaveClass(/text-danger/);
  await expect(card.getByTestId('player-blocked')).toHaveCount(0);
  // Under the button that was pressed, which is still there.
  expect((await alert.boundingBox())!.y).toBeGreaterThan((await yes.boundingBox())!.y);
  await look(a.page, 'block-failed', alert);
  await restore();
  await yes.click();
  await expect(card.getByTestId('player-blocked')).toBeVisible();
  await expect(card.getByRole('status')).toContainText('차단했습니다');
  await expect(alert).toHaveCount(0);
});

test('messages: reading all or deleting one that failed is said, and changes the list only when it worked', async ({ browser }) => {
  const { page } = await signUp(browser);
  const crashes: string[] = [];
  page.on('pageerror', (e) => crashes.push(e.message));
  await page.goto('/messages');
  const message = page.getByTestId('message');
  const dot = message.getByRole('img', { name: '읽지 않음' });
  const alert = page.getByRole('main').getByRole('alert');
  await expect(message).toHaveCount(1);

  // Opening one marks it read by the way: that says nothing, and the next opening sends it again.
  const restoreRead = await fail(page, 'POST', /^\/api\/messages\/[^/]+\/read$/);
  await message.getByRole('button').first().click();
  await expect(message.getByRole('button', { name: '삭제' })).toBeVisible();
  await expect(dot).toBeVisible();
  await expect(alert).toHaveCount(0);

  const restoreAll = await fail(page, 'POST', '/api/messages/read-all');
  await page.getByRole('button', { name: '모두 읽음' }).click();
  await expect(alert).toBeVisible();
  await expect(dot).toBeVisible();
  await look(page, 'messages-read-failed', alert);

  const restoreDelete = await fail(page, 'DELETE', /^\/api\/messages\//, 'offline');
  await message.getByRole('button', { name: '삭제' }).click();
  await expect(message.getByRole('alert')).toBeVisible();
  await expect(alert).toHaveCount(1);
  await look(page, 'message-delete-failed', alert);

  // Closed before the answer came: it is said all the same.
  const go = await hold(page, 'DELETE', /^\/api\/messages\//);
  await message.getByRole('button', { name: '삭제' }).click();
  await message.getByRole('button').first().click();
  await expect(message.getByRole('button', { name: '삭제' })).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  go();
  await expect(alert).toBeVisible();
  await message.getByRole('button').first().click();
  await expect(alert).toHaveCount(0);

  // Both take effect on the page even when the list cannot be read again.
  await restoreRead();
  await restoreAll();
  await restoreDelete();
  await fail(page, 'GET', '/api/messages');
  await page.getByRole('button', { name: '모두 읽음' }).click();
  await expect(dot).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  await message.getByRole('button', { name: '삭제' }).click();
  await expect(message).toHaveCount(0);
  expect(crashes).toEqual([]);
});

test('messages: one that arrives while all are being marked read stays unread', async ({ browser }) => {
  const { page } = await signUp(browser);
  const id = await idOf(page);
  const operator = await signUp(browser);
  sql(promoteSql(`email = '${operator.email}'`));
  const desk = await adminLogin(browser, operator.email);
  await page.goto('/messages');
  const message = page.getByTestId('message');
  const dot = message.getByRole('img', { name: '읽지 않음' });
  await expect(dot).toHaveCount(1);

  // The server has marked what it had; the next one arrives, and shows, before its answer.
  const all = await holdAnswer(page, 'POST', '/api/messages/read-all');
  await page.getByRole('button', { name: '모두 읽음' }).click();
  await expect.poll(() => all.taken).toBe(true);
  await call(desk, '/api/admin/messages', { userIds: [id], category: 'notice', title: '방금 온 쪽지', body: '내용' });
  const late = message.filter({ hasText: '방금 온 쪽지' });
  await expect(late).toBeVisible();
  await expect(dot).toHaveCount(1);

  // The list cannot be read again after that answer, so what the page made of it is what shows.
  await fail(page, 'GET', '/api/messages');
  const again = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/messages');
  all.go();
  await again;
  await page.waitForTimeout(300);
  await expect(message).toHaveCount(2);
  await expect(late.getByRole('img', { name: '읽지 않음' })).toBeVisible();
  // Opened, it is marked read on the server too.
  const read = page.waitForResponse((r) => /\/api\/messages\/[^/]+\/read$/.test(r.url()));
  await late.getByRole('button').first().click();
  expect((await read).status()).toBe(200);
  await expect(dot).toHaveCount(0);
});

test('older 1:1 messages that did not load are said, and load when asked again', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const [aId, bId] = [await idOf(a.page), await idOf(b.page)];
  await call(a.page, '/api/friends/requests', { userId: bId });
  await call(b.page, `/api/friends/${aId}/accept`, {});
  await call(b.page, `/api/dm/${aId}`, { text: '새 메시지' });
  // A conversation of more than one page.
  await a.page.route(
    (u) => u.pathname === `/api/dm/${bId}`,
    async (r) => {
      if (r.request().method() !== 'GET' || r.request().url().includes('afterSeq')) return r.fallback();
      const res = await r.fetch();
      const c = (await res.json()) as { messages: { seq: number }[]; hasMore: boolean };
      const more = r.request().url().includes('beforeSeq');
      const older = { id: 'older', seq: 0, fromMe: false, body: '오래된 메시지', kind: 'text', tableId: null, at: Date.now() - 86_400_000, readAt: Date.now() };
      return r.fulfill({ json: more ? { ...c, messages: [older], hasMore: false } : { ...c, hasMore: true } });
    },
  );
  await a.page.goto(`/friends/${bId}`);
  await expect(a.page.getByTestId('dm-theirs')).toHaveCount(1);
  const older = a.page.getByRole('button', { name: '이전 메시지 더 보기' });
  const alert = a.page.getByRole('main').getByRole('alert');
  const restore = await fail(a.page, 'GET', /beforeSeq/);
  await older.click();
  await expect(alert).toBeVisible();
  await look(a.page, 'older-failed', alert);
  await restore();
  await older.click();
  await expect(a.page.getByTestId('dm-theirs').first()).toContainText('오래된 메시지');
  await expect(alert).toHaveCount(0);
});

test('a wide window names the page it shows in the bar on top', async ({ browser }) => {
  const { page } = await signUp(browser);
  const section = page.getByTestId('header-section');
  for (const [path, name] of [
    ['/messages', '쪽지함'],
    ['/notifications', '알림'],
    ['/me/hands', '마이페이지'],
    ['/me', '마이페이지'],
    ['/friends/settings', '친구'],
    ['/', '로비'],
  ] as const) {
    await page.goto(path);
    await expect(section, path).toHaveText(name);
  }
  await page.goto('/messages');
  await expect(page.getByTestId('message')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/actions-section-desktop.png', animations: 'disabled' });
});

test('notifications: reading all that failed leaves them unread and says so; a next page that failed is said by its button', async ({ browser }) => {
  const { page } = await signUp(browser);
  // The list goes on after its first page.
  let items: { id: string }[] = [];
  await page.route(
    (u) => u.pathname === '/api/notifications' && !u.searchParams.has('limit'),
    async (r) => {
      if (r.request().url().includes('before=')) return r.fulfill({ json: { items: [{ ...items[0]!, id: 'older' }], next: null } });
      const page1 = (await (await r.fetch()).json()) as { items: { id: string }[] };
      items = page1.items;
      return r.fulfill({ json: { ...page1, next: page1.items.length ? '1:x' : null } });
    },
  );
  await page.goto('/notifications');
  const main = page.getByRole('main');
  const alert = main.getByRole('alert');
  const unread = main.locator('[data-testid=inbox-item][data-unread=true]');
  const readAll = page.getByTestId('inbox-read-all');
  await expect(unread).toHaveCount(1);
  for (const how of ['down', 'offline'] as const) {
    const restore = await fail(page, 'POST', '/api/notifications/read', how);
    const list = how === 'offline' ? await fail(page, 'GET', '/api/notifications', how) : null;
    await readAll.click();
    await expect(alert).toBeVisible();
    await expect(unread).toHaveCount(1);
    await expect(readAll).toBeEnabled();
    if (how === 'down') await look(page, 'notifications-read-failed', alert);
    await list?.();
    await restore();
  }

  const more = page.getByTestId('inbox-more');
  const restoreMore = await fail(page, 'GET', /[?&]before=/);
  await more.click();
  await expect(more).toHaveText('다시 시도');
  // A line of its own by the button; the one about reading all, still true, stays at the top.
  const moreAlert = alert.filter({ hasText: '불러오지 못했습니다' });
  await expect(moreAlert).toHaveCount(1);
  await expect(alert).toHaveCount(2);
  const [said, button] = [(await moreAlert.boundingBox())!, (await more.boundingBox())!];
  expect(Math.abs(said.y + said.height - button.y)).toBeLessThan(24);
  await look(page, 'notifications-more-failed', moreAlert);
  // Another tab starts anew: neither line comes along while it loads.
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  await page.route(/\/api\/notifications\?filter=/, async (r) => {
    await held;
    await r.fallback();
  });
  await page.getByTestId('inbox-tab-account').click();
  await expect(main.getByRole('progressbar')).toBeVisible();
  await expect(alert).toHaveCount(0);
  go();
  await page.getByTestId('inbox-tab-all').click();
  await restoreMore();
  await more.click();
  await expect(main.getByTestId('inbox-item')).toHaveCount(items.length + 1);
  await expect(alert).toHaveCount(0);

  // The bell's own button.
  const panel = page.getByTestId('bell-panel');
  const bellUnread = panel.locator('[data-testid=inbox-item][data-unread=true]');
  await page.getByTestId('bell').click();
  await expect(bellUnread).toHaveCount(1);
  const restoreRead = await fail(page, 'POST', '/api/notifications/read', 'offline');
  const restoreList = await fail(page, 'GET', '/api/notifications', 'offline');
  await page.getByTestId('bell-read-all').click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(bellUnread).toHaveCount(1);
  await look(page, 'bell-read-failed', panel.getByRole('alert'));
  await restoreRead();
  await restoreList();
  await page.getByTestId('bell-read-all').click();
  await expect(bellUnread).toHaveCount(0);
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('notifications: reading all that fails once another tab is open is not said on that tab', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/notifications');
  const main = page.getByRole('main');
  const alert = main.getByRole('alert');
  const unread = main.locator('[data-testid=inbox-item][data-unread=true]');
  await expect(unread).toHaveCount(1);
  await fail(page, 'POST', '/api/notifications/read');
  const go = await hold(page, 'POST', '/api/notifications/read');
  const ofTab = () => page.waitForResponse((r) => r.url().includes('/api/notifications?filter=account'));
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/notifications/read'));
  await page.getByTestId('inbox-read-all').click();
  await sent;
  const shown = ofTab();
  await page.getByTestId('inbox-tab-account').click();
  await shown;
  await expect(page.getByTestId('inbox-tab-account')).toHaveAttribute('aria-selected', 'true');
  await expect(main.getByTestId('inbox-item').first()).toBeVisible();
  // The failure comes now; the open tab is read again after it.
  const again = ofTab();
  go();
  await again;
  await expect(page.getByTestId('inbox-tab-account')).toHaveAttribute('aria-selected', 'true');
  await expect(alert).toHaveCount(0);
  // Nothing was read, and the tab it was asked on shows it.
  await page.getByTestId('inbox-tab-all').click();
  await expect(unread).toHaveCount(1);
  await expect(page.getByTestId('inbox-read-all')).toBeEnabled();
});

test('the language: the last one chosen stays, and one the account could not take is sent again', async ({ browser }) => {
  const { page } = await signUp(browser);
  const html = page.locator('html');
  const ofAccount = () => page.evaluate(async () => ((await (await fetch('/api/auth/me')).json()) as { locale: string }).locale);
  const choose = (name: string) => page.locator('header').getByRole('button', { name, exact: true }).click();

  // Chosen, and chosen back before the first answer came.
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  const first = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/api/auth/me'));
  await page.route('**/api/auth/me', async (r) => {
    if (r.request().method() === 'PATCH') await held;
    await r.fallback();
  });
  await choose('EN');
  await first;
  await expect(html).toHaveAttribute('lang', 'en');
  await choose('한국어');
  await expect(html).toHaveAttribute('lang', 'ko');
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/auth/me'));
  go();
  await answered;
  await page.waitForTimeout(1_000);
  await expect(html).toHaveAttribute('lang', 'ko');
  await expect.poll(ofAccount).toBe('ko');

  // Not saved: the page keeps it, and it goes to the account when the member comes back to the page.
  const restore = await fail(page, 'PATCH', '/api/auth/me');
  await choose('EN');
  await expect(html).toHaveAttribute('lang', 'en');
  await page.waitForTimeout(500);
  await restore();
  expect(await ofAccount()).toBe('ko');
  await page.waitForTimeout(2_100);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(ofAccount).toBe('en');
  await page.reload();
  await expect(page.getByTestId('settings-open')).toBeVisible();
  await expect(html).toHaveAttribute('lang', 'en');
});

test('the language: a choice still waiting when another member signs in in this browser is not saved to theirs', async ({ browser }) => {
  const { page } = await signUp(browser);
  const next = await signUp(browser);
  const theirs = await next.page.context().cookies();
  const html = page.locator('html');
  const choose = (name: string) => page.locator('header').getByRole('button', { name, exact: true }).click();
  let saves = 0;
  page.on('response', (r) => void (r.request().method() === 'PATCH' && r.url().endsWith('/api/auth/me') && saves++));

  // The account took the first choice, its answer waits, and the last choice waits for that answer.
  const first = await holdAnswer(page, 'PATCH', '/api/auth/me');
  await choose('EN');
  await expect.poll(() => first.taken).toBe(true);
  await choose('한국어');
  await choose('EN');
  await expect(html).toHaveAttribute('lang', 'en');

  // As another tab would sign in, before this one hears of it.
  await switchMember(page, theirs);
  const look = await hold(page, 'GET', '/api/auth/me');
  first.go();
  await expect.poll(() => saves).toBe(2);
  expect((await call<{ locale: string }>(next.page, '/api/auth/me')).locale).toBe('ko');

  // Once it does, it shows the language of who is signed in now.
  look();
  await expect(html).toHaveAttribute('lang', 'ko');
});

test('the language: a save of the member before that is never answered does not keep the next member from saving theirs', async ({ browser }) => {
  const { page } = await signUp(browser);
  const next = await signUp(browser);
  const html = page.locator('html');
  const choose = (name: string) => page.locator('header').getByRole('button', { name, exact: true }).click();
  const theirs = async () => (await call<{ locale: string }>(next.page, '/api/auth/me')).locale;

  // The first save hears nothing.
  const held: Route[] = [];
  await page.route(
    (u) => u.pathname === '/api/auth/me',
    (r) => (r.request().method() === 'PATCH' && !held.length ? void held.push(r) : r.fallback()),
  );
  await choose('EN');
  await expect.poll(() => held.length).toBe(1);

  // Another member signs in on the same page, which was not loaded again in between.
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-logout').click();
  await expect(loginButton(page)).toBeVisible();
  await logIn(page, next.email);
  await expect(page.getByTestId('settings-open')).toBeVisible();
  await expect(html).toHaveAttribute('lang', 'ko');
  await choose('EN');
  await expect(html).toHaveAttribute('lang', 'en');
  await expect.poll(theirs).toBe('en');

  // The first one goes on after all: it is refused, and changes nothing for who is signed in now.
  const late = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/auth/me'));
  await held[0]!.continue();
  expect((await late).status()).toBe(409);
  await page.waitForTimeout(500);
  await expect(html).toHaveAttribute('lang', 'en');
  expect(await theirs()).toBe('en');
});

test('My Page: a nickname saved after another member signed in in this browser is not given to them', async ({ browser }) => {
  const { page } = await signUp(browser);
  const next = await signUp(browser);
  await page.goto('/me?tab=account');
  const field = page.getByLabel('닉네임', { exact: true });
  await field.fill(uid('n'));

  // As another tab would sign in, before this one hears of it.
  await switchMember(page, await next.page.context().cookies());
  const answer = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/auth/me'));
  await page.locator('form', { has: field }).getByRole('button', { name: '저장', exact: true }).click();
  await answer;
  expect((await call<{ nickname: string }>(next.page, '/api/auth/me')).nickname).toBe(next.nickname);

  // The page is theirs now.
  await expect(field).toHaveValue(next.nickname);
});

test('My Page: a check again that failed says so under what still shows', async ({ browser }) => {
  const { page } = await signUp(browser);
  // The chips at a table could not be counted: the refill waits for another check.
  await page.route('**/api/me/refill', async (r) => {
    const s = (await (await r.fetch()).json()) as { policy: unknown };
    const policy = s.policy ?? { version: 1, enabled: true, below: 1_000, amount: 2_000, cooldownMs: 21_600_000 };
    await r.fulfill({ json: { ...s, policy: { ...policy, enabled: true }, tables: null, eligible: false, reason: 'held', hold: 'unreachable' } });
  });
  await page.goto('/me');
  for (const [box, button, path] of [
    ['refill-card', 'refill-check', '/api/me/refill'],
    ['challenges', 'challenges-refresh', '/api/me/challenges'],
  ] as const) {
    const alert = page.getByTestId(box).getByRole('alert');
    const press = page.getByTestId(button);
    await expect(press).toBeEnabled();
    const restore = await fail(page, 'GET', path);
    await press.click();
    await expect(alert).toBeVisible();
    await look(page, `${button}-failed`, alert);
    // Pressed again, the line goes while the answer is out: another failure is told anew.
    const go = await hold(page, 'GET', path);
    await press.click();
    await expect(press).toBeDisabled();
    await expect(alert).toHaveCount(0);
    go();
    await expect(alert).toBeVisible();
    await restore();
    await press.click();
    await expect(alert).toHaveCount(0);
  }
});
