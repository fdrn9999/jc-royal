import { expect, type Browser, type Page, type Request, type Route } from '@playwright/test';
import { signUp, standUp, test } from './helpers';
import { hold, settle } from './stale-helpers';

/** Same-origin JSON call with the page's session. */
async function call<T>(page: Page, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([p, b]) => {
      const r = await fetch(p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      return (await r.json()) as T;
    },
    [path, body] as const,
  );
}

test('friends: request by nickname, accept, 1:1 chat with read receipt, unfriend', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);

  // A sends a request by nickname from the friends page.
  await a.page.getByTestId('nav-friends').click();
  await a.page.getByTestId('friend-nickname').fill(b.nickname);
  await a.page.getByTestId('friend-add').click();
  await expect(a.page.getByRole('status')).toContainText(b.nickname);
  await expect(a.page.getByTestId('outgoing-requests')).toContainText(b.nickname);

  // B sees the pending request on the nav badge, then accepts it.
  await b.page.reload();
  await expect(b.page.getByTestId('friends-badge')).toHaveText('1');
  await b.page.getByTestId('nav-friends').click();
  await expect(b.page.getByTestId('incoming-requests')).toContainText(a.nickname);
  await b.page.getByTestId('friend-accept').click();
  await expect(b.page.getByTestId('friend-list')).toContainText(a.nickname);
  await expect(b.page.getByTestId('friends-badge')).toHaveCount(0);

  // B opens the conversation and writes first.
  await b.page.getByTestId('friend-row').filter({ hasText: a.nickname }).click();
  await expect(b.page.getByTestId('dm-title')).toHaveText(a.nickname);
  await b.page.getByTestId('dm-input').fill('안녕하세요! 한 판 할래요?');
  await b.page.getByTestId('dm-send').click();
  await expect(b.page.getByTestId('dm-mine')).toHaveText(/한 판 할래요/);
  await expect(b.page.getByTestId('dm-input')).toHaveValue('');

  // A: the friend row shows the preview and an unread count; opening it marks it read.
  await a.page.reload();
  const row = a.page.getByTestId('friend-row').filter({ hasText: b.nickname });
  await expect(row).toContainText('한 판 할래요');
  await expect(row.getByTestId('friend-unread')).toHaveText('1');
  await expect(a.page.getByTestId('friends-badge')).toHaveText('1');
  await row.click();
  await expect(a.page.getByTestId('dm-theirs')).toHaveText(/한 판 할래요/);
  await expect(a.page.getByTestId('friends-badge')).toHaveCount(0);

  // B's open conversation picks up the read receipt and A's reply by polling.
  await expect(b.page.getByTestId('dm-read')).toBeVisible({ timeout: 15_000 });
  await a.page.getByTestId('dm-input').fill('좋아요 :)');
  await a.page.getByTestId('dm-input').press('Enter');
  await expect(b.page.getByTestId('dm-theirs')).toHaveText(/좋아요 :\)/, { timeout: 15_000 });
  await b.page.screenshot({ path: 'test-results/dm-conversation.png' });

  // A writes while B's page is between polls, then B sends a newer message: A's is still picked up afterwards.
  const polls = /\/api\/dm\/[^/?]+\?afterSeq=/;
  await b.page.route(polls, (r) => r.abort());
  await a.page.getByTestId('dm-input').fill('먼저 보낸 메시지');
  await a.page.getByTestId('dm-input').press('Enter');
  await expect(a.page.getByTestId('dm-mine').last()).toHaveText(/먼저 보낸/);
  await b.page.getByTestId('dm-input').fill('나중에 보낸 메시지');
  await b.page.getByTestId('dm-send').click();
  await expect(b.page.getByTestId('dm-mine').last()).toHaveText(/나중에 보낸/);
  await b.page.unroute(polls);
  await expect(b.page.getByTestId('dm-theirs').filter({ hasText: '먼저 보낸' })).toBeVisible({ timeout: 15_000 });

  // A unfriends: B can still read the history but can no longer send.
  a.page.once('dialog', (d) => void d.accept());
  await a.page.getByTestId('unfriend').click();
  await expect(a.page).toHaveURL(/\/friends$/);
  await expect(a.page.getByTestId('friend-list')).toHaveCount(0);
  await expect(b.page.getByTestId('dm-not-friends')).toBeVisible({ timeout: 15_000 });
  await expect(b.page.getByTestId('dm-input')).toHaveCount(0);
  await expect(b.page.getByTestId('dm-mine').first()).toHaveText(/한 판 할래요/);
});

test('reports: a post, a comment and a player at the table; the author card offers a friend request', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const { id: postId } = await call<{ id: string }>(b.page, '/api/board/posts', { title: 'E2E 신고 대상 글', body: '광고성 본문입니다.' });
  await call(b.page, `/api/board/posts/${postId}/comments`, { body: '광고 댓글입니다.' });

  // The author's name opens their card with a friend request.
  await a.page.goto(`/board/${postId}`);
  await a.page.getByTestId('author-name').first().click();
  await expect(a.page.getByTestId('player-card')).toContainText(b.nickname);
  await a.page.getByTestId('player-befriend').click();
  await expect(a.page.getByTestId('player-card')).toContainText(b.nickname);
  await expect(a.page.getByRole('dialog').getByRole('button', { name: /요청 보냄|Request sent/ })).toBeDisabled();
  await a.page.keyboard.press('Escape');

  // Report the post: a reason is required; the second report on the same post is refused.
  await a.page.getByTestId('report-post').click();
  await expect(a.page.getByTestId('report-submit')).toBeDisabled();
  await expect(a.page.getByRole('radio', { name: /부정 플레이|Cheating/ })).toHaveCount(0);
  await a.page.getByRole('radio', { name: /스팸|Spam/ }).check();
  await a.page.getByRole('textbox', { name: /상세 내용|Details/ }).fill('같은 광고를 반복합니다.');
  await a.page.getByTestId('report-submit').click();
  await expect(a.page.getByTestId('report-done')).toBeVisible();
  await a.page.getByTestId('report-done').getByRole('button').click();
  await a.page.getByTestId('report-post').click();
  await a.page.getByRole('radio', { name: /스팸|Spam/ }).check();
  await a.page.getByTestId('report-submit').click();
  await expect(a.page.getByRole('dialog').getByRole('alert')).toContainText(/이미 신고|already reported/);
  await a.page.keyboard.press('Escape');

  // Report the comment.
  await a.page.getByTestId('comment').getByTestId('report-comment').click();
  await expect(a.page.getByRole('dialog')).toContainText('광고 댓글입니다.');
  await a.page.getByRole('radio', { name: /욕설|Abuse/ }).check();
  await a.page.getByTestId('report-submit').click();
  await expect(a.page.getByTestId('report-done')).toBeVisible();
  await a.page.keyboard.press('Escape');
  // My own content has no report button.
  await b.page.goto(`/board/${postId}`);
  await expect(b.page.getByTestId('post-title')).toBeVisible();
  await expect(b.page.getByTestId('report-post')).toHaveCount(0);
  await expect(b.page.getByTestId('report-comment')).toHaveCount(0);

  // At the table: B sits and chats; A watches, taps B's seat and reports for cheating.
  await b.page.goto('/table/e2e-social?sit=1');
  await b.page.getByTestId('buyin-confirm').click();
  await expect(b.page.locator('[data-testid^=seat-]').filter({ hasText: b.nickname })).toBeVisible();
  const chat = b.page.getByRole('textbox', { name: /채팅|Chat/ });
  await chat.fill('수상한 채팅');
  await chat.press('Enter');
  await a.page.goto('/table/e2e-social');
  await expect(a.page.getByText('수상한 채팅')).toBeVisible();
  // My own seat opens my own card (my HUD), where there is nobody to report.
  await expect(b.page.locator('[data-testid^=seat-pick-]')).toHaveCount(1);
  await b.page.locator('[data-testid^=seat-pick-]').click();
  await expect(b.page.getByTestId('player-card')).toContainText(b.nickname);
  await expect(b.page.getByTestId('player-card').getByTestId('player-report')).toHaveCount(0);
  await b.page.keyboard.press('Escape');
  await expect(b.page.getByTestId('player-card')).toHaveCount(0);
  await a.page.locator('[data-testid^=seat-pick-]').first().click();
  await expect(a.page.getByTestId('player-card')).toContainText(b.nickname);
  await a.page.getByTestId('player-report').click();
  await expect(a.page.getByTestId('report-form')).toContainText(b.nickname);
  await a.page.getByRole('radio', { name: /부정 플레이|Cheating/ }).check();
  await a.page.getByTestId('report-submit').click();
  await expect(a.page.getByTestId('report-done')).toBeVisible();
  await a.page.keyboard.press('Escape');
  // The chat author's name opens the same card.
  await a.page.getByTestId('chat-author').filter({ hasText: b.nickname }).first().click();
  await expect(a.page.getByTestId('player-card')).toContainText(b.nickname);
  await a.page.keyboard.press('Escape');

  await standUp(b.page);
  await expect(b.page.locator('[data-testid^=seat-]').filter({ hasText: b.nickname })).toHaveCount(0);
});

test('player card: a friend or a blocked player is never offered as a stranger when that could not be read; it can be read again', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const [aId, bId] = [(await call<{ id: string }>(page, '/api/auth/me')).id, (await call<{ id: string }>(b.page, '/api/auth/me')).id];
  await call(b.page, '/api/friends/requests', { userId: aId });
  await call(page, `/api/friends/${bId}/accept`, {});
  const { id: postId } = await call<{ id: string }>(b.page, '/api/board/posts', { title: 'E2E 친구의 글', body: '본문입니다.' });
  const relation = `**/api/friends/${bId}/relation`;
  const down = (r: Route) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"down"}}' });
  const card = page.getByTestId('player-card');
  const failed = card.getByTestId('relation-failed');
  const befriend = card.getByTestId('player-befriend');

  await page.goto(`/board/${postId}`);
  await page.route(relation, down);
  await page.getByTestId('author-name').first().click();
  await expect(card).toContainText(b.nickname);
  await expect(failed).toBeVisible();
  await expect(befriend).toHaveCount(0);
  // Still down: it says so again.
  await card.getByTestId('relation-failed-retry').click();
  await expect(failed).toBeVisible();
  await expect(befriend).toHaveCount(0);
  await page.unroute(relation, down);
  await card.getByTestId('relation-failed-retry').click();
  await expect(card.getByTestId('player-chat')).toBeVisible();
  await expect(failed).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Blocking stays possible while it is unknown, and settles it.
  await page.route(relation, down);
  await page.getByTestId('author-name').first().click();
  await expect(failed).toBeVisible();
  await card.getByTestId('player-block').click();
  await card.getByTestId('block-confirm-yes').click();
  await expect(card.getByTestId('player-blocked')).toBeVisible();
  await expect(failed).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByTestId('author-name').first().click();
  await expect(failed).toBeVisible();
  await expect(befriend).toHaveCount(0);
  await page.unroute(relation, down);
  await card.getByTestId('relation-failed-retry').click();
  await expect(card.getByTestId('player-unblock')).toBeVisible();
});

/** A post by one member with a comment by another, open for a third: two names whose cards open one after the other. */
async function twoNames(browser: Browser) {
  const [a, b, c] = [await signUp(browser), await signUp(browser), await signUp(browser)];
  const page = a.page;
  const [bId, cId] = [(await call<{ id: string }>(b.page, '/api/auth/me')).id, (await call<{ id: string }>(c.page, '/api/auth/me')).id];
  const { id: postId } = await call<{ id: string }>(b.page, '/api/board/posts', { title: 'E2E 두 사람의 글', body: '본문입니다.' });
  await call(c.page, `/api/board/posts/${postId}/comments`, { body: 'E2E 댓글' });
  const open = (nickname: string) => page.getByTestId('author-name').filter({ hasText: nickname }).click();
  return { page, card: page.getByTestId('player-card'), open, b: { ...b, id: bId }, c: { ...c, id: cId }, url: `/board/${postId}` };
}

test('player card: a block answered after its card was closed says nothing on the next player’s card', async ({ browser }) => {
  const { page, card, open, b, c, url } = await twoNames(browser);
  const blocks = await hold(page, (r) => r.method() === 'PUT' && r.url().endsWith(`/api/blocks/${b.id}`));
  const relation = await hold(page, (r) => r.url().endsWith(`/api/friends/${c.id}/relation`));
  await page.goto(url);
  await open(b.nickname);
  await card.getByTestId('player-block').click();
  await card.getByTestId('block-confirm-yes').click();
  await expect.poll(() => blocks.asked.length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await open(c.nickname);
  await expect.poll(() => relation.asked.length).toBe(1);
  blocks.release();
  await settle(page);
  relation.release();
  await expect(card.getByTestId('player-befriend')).toBeVisible();
  await expect(card.getByTestId('player-blocked')).toHaveCount(0);
  await expect(card).not.toContainText(b.nickname);
  await page.keyboard.press('Escape');
  // The block itself stands.
  await open(b.nickname);
  await expect(card.getByTestId('player-blocked')).toBeVisible();
});

test('player card: a friend request that fails after its card was closed says nothing on the next player’s card', async ({ browser }) => {
  const { page, card, open, b, c, url } = await twoNames(browser);
  const requests = await hold(page, (r) => r.method() === 'POST' && r.url().endsWith('/api/friends/requests'));
  await page.goto(url);
  await open(b.nickname);
  await card.getByTestId('player-befriend').click();
  await expect.poll(() => requests.asked.length).toBe(1);
  await page.keyboard.press('Escape');
  await open(c.nickname);
  await expect(card.getByTestId('player-befriend')).toBeVisible();
  requests.release(503);
  await expect(card.getByTestId('player-befriend')).toBeEnabled();
  await expect(card.getByRole('status')).toHaveCount(0);
});

test('player card: read again while a block is on its way, what was read before the block does not take its place', async ({ browser }) => {
  const { page, card, open, b, url } = await twoNames(browser);
  const blocks = await hold(page, (r) => r.method() === 'PUT' && r.url().endsWith(`/api/blocks/${b.id}`));
  const relation = `**/api/friends/${b.id}/relation`;
  await page.route(relation, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"down"}}' }));
  await page.goto(url);
  await open(b.nickname);
  await expect(card.getByTestId('relation-failed')).toBeVisible();
  await page.unroute(relation);
  let reading = false;
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(relation, async (r) => {
    reading = true;
    await answered;
    await r.fulfill({ json: { relation: 'none' } });
  });
  await card.getByTestId('player-block').click();
  await card.getByTestId('block-confirm-yes').click();
  await expect.poll(() => blocks.asked.length).toBe(1);
  await card.getByTestId('relation-failed-retry').click();
  await expect.poll(() => reading).toBe(true);
  blocks.release();
  await expect(card.getByTestId('player-blocked')).toBeVisible();
  answer();
  await settle(page);
  await expect(card.getByTestId('player-blocked')).toBeVisible();
  await expect(card.getByTestId('player-befriend')).toHaveCount(0);
});

test('1:1 chat sync with the realtime socket down: no polling while the tab is hidden; coming back or reconnecting catches up at once', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const idOf = async (p: Page) => (await call<{ id: string }>(p, '/api/auth/me')).id;
  const [aId, bId] = [await idOf(a.page), await idOf(b.page)];
  await call(a.page, '/api/friends/requests', { userId: bId });
  await call(b.page, `/api/friends/${aId}/accept`, {});

  // B's realtime socket is refused: the conversation keeps itself current by polling alone (every 4 s). With the socket
  // up it polls only every 30 s and events do the rest (the test below).
  await b.page.routeWebSocket(/\/ws\/realtime/, (ws) => ws.close());
  // B's clock moves only when the test moves it, so every request below is one the page chose to make.
  await b.page.clock.install();
  await b.page.goto(`/friends/${aId}`);
  await expect(b.page.getByTestId('dm-title')).toHaveText(a.nickname);
  await b.page.clock.pauseAt(Date.now() + 1_000);
  const dmPolls: string[] = [];
  const badgePolls: string[] = [];
  b.page.on('request', (r) => {
    const u = new URL(r.url());
    if (/^\/api\/dm\/[^/]+$/.test(u.pathname) && u.searchParams.has('afterSeq')) dmPolls.push(u.search);
    if (u.pathname === '/api/messages/unread-count') badgePolls.push(u.pathname);
  });
  const setVisible = (on: boolean) =>
    b.page.evaluate((v) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (v ? 'visible' : 'hidden') });
      document.dispatchEvent(new Event('visibilitychange'));
    }, on);

  // Visible: the conversation polls on its interval.
  await b.page.clock.runFor(4_500);
  await expect.poll(() => dmPolls.length).toBeGreaterThan(0);

  // Hidden: two minutes pass without a request, even with a message waiting.
  await setVisible(false);
  await b.page.waitForTimeout(300);
  dmPolls.length = 0;
  badgePolls.length = 0;
  await call(a.page, `/api/dm/${bId}`, { text: '숨긴 동안 온 메시지' });
  await b.page.clock.runFor(120_000);
  await b.page.waitForTimeout(500);
  expect(dmPolls).toEqual([]);
  expect(badgePolls).toEqual([]);
  await expect(b.page.getByTestId('dm-theirs')).toHaveCount(0);

  // Visible again: one request at once, from where it left off, without waiting for the next tick.
  await setVisible(true);
  await expect(b.page.getByTestId('dm-theirs')).toHaveText(/숨긴 동안/);
  expect(dmPolls).toEqual(['?afterSeq=0']);

  // Offline: a poll fails and the page keeps its place. Back online, it asks again at once and nothing repeats.
  await b.page.context().setOffline(true);
  await b.page.clock.runFor(4_500);
  await call(a.page, `/api/dm/${bId}`, { text: '끊긴 동안 온 메시지' });
  await b.page.context().setOffline(false);
  await expect(b.page.getByTestId('dm-theirs').filter({ hasText: '끊긴 동안' })).toBeVisible();
  await expect(b.page.getByTestId('dm-theirs')).toHaveCount(2);
  expect(dmPolls.at(-1)).toBe('?afterSeq=1');
});

test('1:1 chat sync with the realtime socket up: a message announced while the tab is hidden is read once it is shown; an unfriending shows without a poll', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const idOf = async (p: Page) => (await call<{ id: string }>(p, '/api/auth/me')).id;
  const [aId, bId] = [await idOf(a.page), await idOf(b.page)];
  await call(a.page, '/api/friends/requests', { userId: bId });
  await call(b.page, `/api/friends/${aId}/accept`, {});

  // What B's realtime socket receives.
  const frames: string[] = [];
  const up = new Promise<void>((resolve) =>
    b.page.on('websocket', (ws) => {
      if (!ws.url().includes('/ws/realtime')) return;
      ws.on('framereceived', (f) => {
        frames.push(String(f.payload));
        if (String(f.payload).includes('"hello"')) resolve();
      });
    }),
  );
  await b.page.clock.install();
  await b.page.goto(`/friends/${aId}`);
  await expect(b.page.getByTestId('dm-title')).toHaveText(a.nickname);
  await up;
  // B's clock stops: the 30-s fallback poll never comes, so a request below is one an event (or the tab) asked for.
  await b.page.clock.pauseAt(Date.now() + 1_000);
  await b.page.waitForTimeout(1_000);
  const dmPolls: string[] = [];
  b.page.on('request', (r) => {
    const u = new URL(r.url());
    if (/^\/api\/dm\/[^/]+$/.test(u.pathname) && u.searchParams.has('afterSeq')) dmPolls.push(u.search);
  });
  const setVisible = (on: boolean) =>
    b.page.evaluate((v) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (v ? 'visible' : 'hidden') });
      document.dispatchEvent(new Event('visibilitychange'));
    }, on);
  const announced = async (type: string, from: number) => {
    await expect.poll(() => frames.slice(from).some((f) => f.includes(`"${type}"`))).toBe(true);
    await b.page.waitForTimeout(500);
  };

  // Hidden: the message is announced, and nothing is read until the tab is shown.
  await setVisible(false);
  let from = frames.length;
  await call(a.page, `/api/dm/${bId}`, { text: '숨긴 동안 알린 메시지' });
  await announced('social.dm.created', from);
  expect(dmPolls).toEqual([]);
  await expect(b.page.getByTestId('dm-theirs')).toHaveCount(0);

  // Shown: one request at once.
  await setVisible(true);
  await expect(b.page.getByTestId('dm-theirs')).toHaveText(/숨긴 동안 알린/);
  expect(dmPolls).toEqual(['?afterSeq=0']);

  // A unfriends: B's open conversation stops offering to send once the change is announced, with no poll due.
  from = frames.length;
  expect(await a.page.evaluate(async (id) => (await fetch(`/api/friends/${id}`, { method: 'DELETE' })).status, bId)).toBe(200);
  await announced('social.friend.changed', from);
  await expect(b.page.getByTestId('dm-not-friends')).toBeVisible({ timeout: 5_000 });
  await expect(b.page.getByTestId('dm-input')).toHaveCount(0);
});

/** Two friends; B's conversation with A is open with the realtime socket up, and B's clock moves only when the test moves it. */
async function openChat(browser: Parameters<typeof signUp>[0]) {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const idOf = async (p: Page) => (await call<{ id: string }>(p, '/api/auth/me')).id;
  const [aId, bId] = [await idOf(a.page), await idOf(b.page)];
  await call(a.page, '/api/friends/requests', { userId: bId });
  await call(b.page, `/api/friends/${aId}/accept`, {});
  const up = new Promise<void>((resolve) =>
    b.page.on('websocket', (ws) => {
      if (ws.url().includes('/ws/realtime')) ws.on('framereceived', (f) => void (String(f.payload).includes('"hello"') && resolve()));
    }),
  );
  await b.page.clock.install();
  await b.page.goto(`/friends/${aId}`);
  await expect(b.page.getByTestId('dm-title')).toHaveText(a.nickname);
  await up;
  await b.page.clock.pauseAt(Date.now() + 1_000);
  await b.page.waitForTimeout(1_000);
  const polls: string[] = [];
  const isPoll = (u: URL) => /^\/api\/dm\/[^/]+$/.test(u.pathname) && u.searchParams.has('afterSeq');
  b.page.on('request', (r) => {
    const u = new URL(r.url());
    if (isPoll(u)) polls.push(u.search);
  });
  return { b, polls, isPoll, write: (text: string) => call(a.page, `/api/dm/${bId}`, { text }) };
}

test('1:1 chat sync with the realtime socket up: a message whose read failed shows within seconds, then the conversation is polled as rarely as before', async ({ browser }) => {
  const { b, polls, isPoll, write } = await openChat(browser);
  // The read the event asks for is lost; the socket stays up, so no other event or reconnection will ask again.
  await b.page.route(isPoll, (r) => r.abort());
  await write('읽기가 실패한 메시지');
  await expect.poll(() => polls).toEqual(['?afterSeq=0']);
  await b.page.waitForTimeout(500);
  await b.page.unroute(isPoll);
  await expect(b.page.getByTestId('dm-theirs')).toHaveCount(0);

  await b.page.clock.runFor(4_500);
  await expect(b.page.getByTestId('dm-theirs')).toHaveText(/읽기가 실패한/);
  expect(polls).toEqual(['?afterSeq=0', '?afterSeq=0']);

  // Read: back to one fallback poll every 30 s.
  await b.page.waitForTimeout(500);
  await b.page.clock.runFor(20_000);
  await b.page.waitForTimeout(500);
  expect(polls).toHaveLength(2);
});

test('1:1 chat sync: when a later page of new messages fails, the ones read before it are not skipped', async ({ browser }) => {
  const { b, polls, isPoll, write } = await openChat(browser);
  // The first page arrives and says more remain; the next one fails.
  await b.page.route(isPoll, async (r) => {
    if (polls.length > 1) return r.abort();
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...((await res.json()) as object), hasMore: true } });
  });
  await write('첫 페이지의 메시지');
  await expect.poll(() => polls).toEqual(['?afterSeq=0', '?afterSeq=1']);
  await b.page.waitForTimeout(500);
  await b.page.unroute(isPoll);

  // Past the 30-s fallback poll too.
  await b.page.clock.runFor(31_000);
  await expect(b.page.getByTestId('dm-theirs')).toHaveText(/첫 페이지의/);
});

/** A member with two friends, at the conversation with the first; `tap` is a tapped push: the open page goes to another conversation in place (lib/push-nav.ts). */
async function twoChats(browser: Parameters<typeof signUp>[0]) {
  const [a, b, c] = [await signUp(browser), await signUp(browser), await signUp(browser)];
  const idOf = async (p: Page) => (await call<{ id: string }>(p, '/api/auth/me')).id;
  const [aId, bId, cId] = [await idOf(a.page), await idOf(b.page), await idOf(c.page)];
  for (const [page, id] of [
    [b.page, bId],
    [c.page, cId],
  ] as const) {
    await call(page, '/api/friends/requests', { userId: aId });
    await call(a.page, `/api/friends/${id}/accept`, {});
  }
  const go = (url: string) => a.page.evaluate((u) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'jc-navigate', url: u } })), url);
  const tap = async (id: string, nickname: string) => {
    await go(`/friends/${id}`);
    await expect(a.page.getByTestId('dm-title')).toHaveText(nickname);
  };
  await a.page.goto(`/friends/${bId}`);
  await expect(a.page.getByTestId('dm-title')).toHaveText(b.nickname);
  return { page: a.page, bId, cId, go, tapB: () => tap(bId, b.nickname), tapC: () => tap(cId, c.nickname), fromB: (text: string) => call(b.page, `/api/dm/${aId}`, { text }) };
}

test('1:1 chat: a push tapped in one conversation opens the other without its draft or its open block question', async ({ browser }) => {
  const { page, tapC } = await twoChats(browser);
  await page.getByTestId('dm-input').fill('이 친구에게만 쓰던 글');
  await page.getByTestId('dm-block').click();
  await expect(page.getByTestId('dm-block')).toHaveAttribute('aria-expanded', 'true');

  await tapC();
  await expect(page.getByTestId('dm-input')).toHaveValue('');
  await expect(page.getByTestId('dm-block')).toHaveAttribute('aria-expanded', 'false');
});

test('1:1 chat: a message still being sent when a push is tapped stays in its own conversation', async ({ browser }) => {
  const { page, bId, tapB, tapC } = await twoChats(browser);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const asked: string[] = [];
  await page.route(`**/api/dm/${bId}`, async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    asked.push(r.request().url());
    await held;
    await r.continue();
  });
  await page.getByTestId('dm-input').fill('늦게 도착한 답');
  await page.getByTestId('dm-send').click();
  await expect.poll(() => asked.length).toBe(1);

  await tapC();
  await page.getByTestId('dm-input').fill('다른 친구에게 쓰는 글');
  const sent = page.waitForResponse((r) => r.url().endsWith(`/api/dm/${bId}`) && r.request().method() === 'POST');
  release();
  expect((await sent).status()).toBe(201);
  await page.waitForTimeout(500);
  await expect(page.getByTestId('dm-mine')).toHaveCount(0);
  await expect(page.getByTestId('dm-input')).toHaveValue('다른 친구에게 쓰는 글');

  await tapB();
  await expect(page.getByTestId('dm-mine')).toHaveText(/늦게 도착한 답/);
});

test('1:1 chat: a friend still being removed when a push is tapped does not close the conversation it opened', async ({ browser }) => {
  const { page, bId, cId, tapC } = await twoChats(browser);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const asked: string[] = [];
  await page.route(`**/api/friends/${bId}`, async (r) => {
    if (r.request().method() !== 'DELETE') return r.continue();
    asked.push(r.request().url());
    await held;
    await r.continue();
  });
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('unfriend').click();
  await expect.poll(() => asked.length).toBe(1);

  await tapC();
  const removed = page.waitForResponse((r) => r.url().endsWith(`/api/friends/${bId}`) && r.request().method() === 'DELETE');
  release();
  expect((await removed).status()).toBe(200);
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(new RegExp(`/friends/${cId}$`));
  await expect(page.getByTestId('dm-input')).toBeVisible();
});

test('1:1 chat: a message whose read was still out when the conversation was left stays unread', async ({ browser }) => {
  const { page, go, fromB } = await twoChats(browser);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const isPoll = (u: URL) => /^\/api\/dm\/[^/]+$/.test(u.pathname) && u.searchParams.has('afterSeq');
  const polls: string[] = [];
  await page.route(isPoll, async (r) => {
    polls.push(r.request().url());
    const res = await r.fetch();
    await held;
    await r.fulfill({ response: res });
  });
  const reads: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/dm\/[^/]+\/read$/.test(r.url())) reads.push(r.url());
  });
  await fromB('나간 뒤에 도착한 메시지');
  await expect.poll(() => polls.length).toBe(1);

  await go('/friends');
  await expect(page.getByTestId('friend-row').first()).toBeVisible();
  // Not response.finished(): it never ends when the browser reports the request as aborted.
  const ended = new Promise<void>((done) => {
    const on = (r: Request) => void (isPoll(new URL(r.url())) && done());
    page.on('requestfinished', on);
    page.on('requestfailed', on);
  });
  release();
  await ended;
  await page.waitForTimeout(1_000);
  expect(reads).toEqual([]);
  await expect(page.getByTestId('friends-badge')).toHaveText('1');
});
