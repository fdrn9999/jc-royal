import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { signUp, test, uid } from './helpers';
import { call, hold, settle, tapPush } from './stale-helpers';

test('board: write, comment, edit own content; others cannot edit', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  await a.page.goto('/board');
  await a.page.getByTestId('write-post').click();
  // Wait for the editor: the list's search box ("제목·본문 검색") also matches a loose /제목/ label.
  await expect(a.page).toHaveURL(/\/board\/write$/);
  await a.page.getByLabel(/^(제목|Title)$/).fill('E2E 첫 게시글');
  await a.page.getByLabel(/내용|Text/).fill('<b>태그는 그대로 글자로 보여야 합니다</b>');
  await a.page.getByTestId('publish').click();
  await expect(a.page.getByTestId('post-title')).toHaveText('E2E 첫 게시글');
  await expect(a.page.getByText('<b>태그는 그대로 글자로 보여야 합니다</b>')).toBeVisible();
  const url = a.page.url();

  await b.page.goto(url);
  await expect(b.page.getByRole('link', { name: /^수정$|^Edit$/ })).toHaveCount(0);
  await b.page.getByPlaceholder(/댓글|comment/i).fill('B의 댓글');
  await b.page.getByRole('button', { name: /댓글 등록|^Comment$/ }).click();
  await expect(b.page.getByTestId('comment')).toContainText('B의 댓글');

  // A replies to B's comment (threaded under it).
  await a.page.reload();
  await a.page.getByTestId('comment').getByRole('button', { name: /^답글$|^Reply$/ }).click();
  await a.page.getByLabel(/^답글$|^Reply$/).fill('A의 답글');
  await a.page.getByTestId('reply-submit').click();
  await expect(a.page.getByTestId('reply')).toContainText('A의 답글');
  await b.page.reload();
  await expect(b.page.getByTestId('reply')).toContainText('A의 답글');

  // A edits the post; B's comment shows no edit control for A.
  await a.page.reload();
  await expect(a.page.getByTestId('comment').getByRole('button', { name: /수정|Edit/ })).toHaveCount(0);
  await a.page.getByRole('link', { name: /^수정$|^Edit$/ }).click();
  await expect(a.page).toHaveURL(/\/edit$/);
  await a.page.getByLabel(/^(제목|Title)$/).fill('E2E 수정된 제목');
  await a.page.getByTestId('publish').click();
  await expect(a.page.getByTestId('post-title')).toHaveText('E2E 수정된 제목');

  // My page lists the post for A and the comment for B.
  // My Page's activity tab: by a click, or by its address.
  await a.page.goto('/me');
  await a.page.getByTestId('me-tab-activity').click();
  await expect(a.page.getByTestId('my-posts')).toBeVisible();
  await expect(a.page.getByTestId('my-posts')).toContainText('E2E 수정된 제목');
  await b.page.goto('/me?tab=activity');
  await expect(b.page.getByTestId('my-comments')).toBeVisible();
  await expect(b.page.getByTestId('my-comments')).toContainText('B의 댓글');
});

const newPost = async (page: Page, title: string) => (await call<{ id: string }>(page, '/api/board/posts', { title, body: '본문' })).id;
const newComment = (page: Page, post: string, body: string) => call(page, `/api/board/posts/${post}/comments`, { body });
/** Two presses before the page has drawn anything in between. */
const pressTwice = (button: Locator) =>
  button.evaluate((b: HTMLElement) => {
    b.click();
    b.click();
  });

test('board: a comment pressed twice is posted once; a failed one can be sent again', async ({ browser }) => {
  const { page } = await signUp(browser);
  const id = await newPost(page, 'E2E 두 번 누른 댓글');
  await page.goto(`/board/${id}`);
  const input = page.getByTestId('comment-input');
  const submit = page.getByTestId('comment-submit');
  const isPost = (r: { method(): string; url(): string }) => r.method() === 'POST' && r.url().endsWith(`/posts/${id}/comments`);

  const held = await hold(page, isPost);
  await input.fill('한 번만 남길 댓글');
  await pressTwice(submit);
  await expect.poll(() => held.asked.length).toBeGreaterThan(0);
  await settle(page);
  expect(held.asked).toHaveLength(1);
  // Enter in the field while it is on its way is no second comment either.
  await input.press('Enter');
  await settle(page);
  expect(held.asked).toHaveLength(1);
  await expect(submit).toBeDisabled();
  held.release();
  await expect(page.getByTestId('comment')).toHaveCount(1);
  await expect(input).toHaveValue('');

  await page.route((url) => url.pathname.endsWith(`/posts/${id}/comments`), (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"internal","message":"x"}}' }), { times: 1 });
  await input.fill('다시 보내는 댓글');
  await submit.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(input).toHaveValue('다시 보내는 댓글');
  await submit.click();
  await expect(page.getByTestId('comment')).toHaveCount(2);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

for (const what of ['reply', 'edit', 'delete'] as const) {
  test(`board: a comment’s ${what} pressed twice is one request`, async ({ browser }) => {
    const { page } = await signUp(browser);
    const id = await newPost(page, `E2E 두 번 누름 ${what}`);
    await newComment(page, id, '처음 댓글');
    await page.goto(`/board/${id}`);
    const comment = page.getByTestId('comment');
    await expect(comment).toHaveCount(1);
    page.on('dialog', (d) => void d.accept());
    const method = { reply: 'POST', edit: 'PATCH', delete: 'DELETE' }[what];
    const held = await hold(page, (r) => r.method() === method && r.url().includes('/comments'));

    if (what === 'reply') {
      await page.getByTestId('comment-reply').click();
      await page.getByLabel(/^답글$|^Reply$/).fill('한 번만 남길 답글');
      await pressTwice(page.getByTestId('reply-submit'));
    } else if (what === 'edit') {
      await page.getByTestId('comment-edit').click();
      await comment.getByRole('textbox').fill('고친 댓글');
      await pressTwice(comment.getByRole('button', { name: /^저장$|^Save$/ }));
    } else {
      await pressTwice(comment.getByRole('button', { name: /^삭제$|^Delete$/ }));
    }
    await expect.poll(() => held.asked.length).toBeGreaterThan(0);
    await settle(page);
    expect(held.asked).toHaveLength(1);
    held.release();

    if (what === 'reply') await expect(page.getByTestId('reply')).toHaveCount(1);
    else if (what === 'edit') await expect(comment).toContainText('고친 댓글');
    else await expect(comment).toHaveCount(0);
    await settle(page);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}

test('board: from one post to another in place, the first and its half-written comment are gone at once', async ({ browser }) => {
  const { page } = await signUp(browser);
  const [one, two] = [await newPost(page, 'E2E 첫째 글'), await newPost(page, 'E2E 둘째 글')];
  await page.goto(`/board/${one}`);
  const title = page.getByTestId('post-title');
  await expect(title).toHaveText('E2E 첫째 글');
  await page.getByTestId('comment-input').fill('첫째 글에 쓰던 댓글');

  const held = await hold(page, (r) => r.method() === 'GET' && r.url().endsWith(`/api/board/posts/${two}`));
  await tapPush(page, `/board/${two}`);
  await expect.poll(() => held.asked.length).toBe(1);
  await expect(page).toHaveURL(`/board/${two}`);
  await expect(title).toHaveCount(0);
  held.release();
  await expect(title).toHaveText('E2E 둘째 글');
  await expect(page.getByTestId('comment-input')).toHaveValue('');
});

test('board: from a post that is gone to one that is there in place, the second is shown', async ({ browser }) => {
  const { page } = await signUp(browser);
  const id = await newPost(page, 'E2E 있는 글');
  await page.goto('/board/no-such-post');
  await expect(page.getByText(/찾을 수 없|not found/i)).toBeVisible();
  await tapPush(page, `/board/${id}`);
  await expect(page).toHaveURL(`/board/${id}`);
  await expect(page.getByTestId('post-title')).toHaveText('E2E 있는 글');
});

test('board: from one post to another that cannot be loaded in place: it says so and offers a retry, without the first post, its comment or its error', async ({ browser }) => {
  const { page } = await signUp(browser);
  const [one, two] = [await newPost(page, 'E2E 첫째 글'), await newPost(page, 'E2E 둘째 글')];
  const down = (r: Route) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"down"}}' });
  const title = page.getByTestId('post-title');
  await page.goto(`/board/${one}`);
  await page.route(`**/api/board/posts/${one}/comments`, down);
  await page.getByTestId('comment-input').fill('첫째 글에 쓰던 댓글');
  await page.getByTestId('comment-submit').click();
  await expect(page.getByRole('alert')).toBeVisible();

  await page.route(`**/api/board/posts/${two}`, down);
  await tapPush(page, `/board/${two}`);
  await expect(page).toHaveURL(`/board/${two}`);
  await expect(page.getByTestId('load-failed')).toBeVisible();
  await expect(title).toHaveCount(0);
  await page.unroute(`**/api/board/posts/${two}`, down);
  await page.getByTestId('load-failed-retry').click();
  await expect(title).toHaveText('E2E 둘째 글');
  await expect(page.getByTestId('comment-input')).toHaveValue('');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('board: from editing one post to editing another in place, the text of the first is never in the form of the second', async ({ browser }) => {
  const { page } = await signUp(browser);
  const [one, two] = [await newPost(page, 'E2E 고치던 글'), await newPost(page, 'E2E 다음에 고칠 글')];
  await page.goto(`/board/${one}/edit`);
  const title = page.getByLabel(/^(제목|Title)$/);
  await expect(title).toHaveValue('E2E 고치던 글');

  const held = await hold(page, (r) => r.method() === 'GET' && r.url().endsWith(`/api/board/posts/${two}`));
  await tapPush(page, `/board/${two}/edit`);
  await expect.poll(() => held.asked.length).toBe(1);
  await expect(page).toHaveURL(`/board/${two}/edit`);
  await expect(title).toHaveCount(0);
  held.release();
  await expect(title).toHaveValue('E2E 다음에 고칠 글');
});

test('editor: Cancel leads to the post or the board when the page was opened by its address; opened from a page, back to that page as it was', async ({ browser }) => {
  const { page } = await signUp(browser);
  const id = await newPost(page, 'E2E 취소할 글');
  const cancel = (p: Page) => p.getByText('취소', { exact: true });

  for (const [at, to] of [
    [`/board/${id}/edit`, `/board/${id}`],
    ['/board/write', '/board'],
  ] as const) {
    // A new tab: no page of the site is behind this one.
    const tab = await page.context().newPage();
    await tab.goto(at);
    await cancel(tab).click();
    await expect(tab).toHaveURL(to);
    await tab.close();
  }

  for (const [from, link] of [
    ['/board?q=E2E', page.getByTestId('write-post')],
    [`/board/${id}`, page.getByTestId('post-edit')],
    ['/me?tab=activity', page.getByTestId('me-panel-activity').locator('a[href="/board/write"]')],
    ['/me?tab=activity', page.getByTestId('my-posts').locator(`a[href="/board/${id}/edit"]`)],
  ] as const) {
    await page.goto(from);
    await link.click();
    await expect(page).toHaveURL(/\/board\/(write|[^/]+\/edit)$/);
    const editor = page.url();
    await cancel(page).click();
    await expect(page).toHaveURL(from);
    // It was the browser's back, so forward leads to the editor again.
    await page.goForward();
    await expect(page).toHaveURL(editor);
  }
});

test('board: a post published with two presses is written once, and one that failed can be published again', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/board/write');
  await page.getByLabel(/^(제목|Title)$/).fill('E2E 한 번만 쓴 글');
  await page.locator('form textarea').fill('본문');
  const sent: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/api/board/posts') && sent.push(r.url()));

  await page.route('**/api/board/posts', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"refused"}}' }), { times: 1 });
  await page.getByTestId('publish').click();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(sent).toHaveLength(1);

  await pressTwice(page.getByTestId('publish'));
  await expect(page.getByTestId('post-title')).toHaveText('E2E 한 번만 쓴 글');
  await settle(page);
  expect(sent).toHaveLength(2);
});

test('board: a post opened from a search leads back to that search, and so does deleting it', async ({ browser }) => {
  const { page } = await signUp(browser);
  const tag = uid('검색');
  const [kept, gone] = [await newPost(page, `${tag} 남길 글`), await newPost(page, `${tag} 지울 글`)];
  const search = `/board?q=${encodeURIComponent(tag)}`;
  const back = (p: Page) => p.getByRole('link', { name: /^← (게시판|Community)$/ });

  await page.goto(search);
  await page.getByTestId('post-row').filter({ hasText: '남길 글' }).click();
  await expect(page).toHaveURL(`/board/${kept}`);
  await back(page).click();
  await expect(page).toHaveURL(search);
  await expect(page.getByTestId('post-row')).toHaveCount(2);
  // It was the browser's back, so forward leads to the post again.
  await page.goForward();
  await expect(page).toHaveURL(`/board/${kept}`);

  await page.goto(search);
  await page.getByTestId('post-row').filter({ hasText: '지울 글' }).click();
  await expect(page).toHaveURL(`/board/${gone}`);
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: /^(삭제|Delete)$/ }).click();
  await expect(page).toHaveURL(search);
  await expect(page.getByTestId('post-row')).toHaveCount(1);

  // Opened by its address, no search is behind it.
  await page.goto(`/board/${kept}`);
  await back(page).click();
  await expect(page).toHaveURL('/board');
});

test('board: deleting, editing or publishing a post answered after its page was left does not lead away from the page opened since', async ({ browser }) => {
  const { page } = await signUp(browser);
  const [one, two] = [await newPost(page, 'E2E 늦게 지워질 글'), await newPost(page, 'E2E 늦게 고쳐질 글')];
  const text = page.locator('form textarea');

  for (const [at, act, request] of [
    [`/board/${one}`, () => page.getByRole('button', { name: /^(삭제|Delete)$/ }).click(), `DELETE /api/board/posts/${one}`],
    [`/board/${two}/edit`, () => page.getByTestId('publish').click(), `PATCH /api/board/posts/${two}`],
    ['/board/write', () => page.getByTestId('publish').click(), 'POST /api/board/posts'],
  ] as const) {
    await page.goto(at);
    if (at === '/board/write') {
      await page.getByLabel(/^(제목|Title)$/).fill('E2E 늦게 올라갈 글');
      await text.fill('본문');
    }
    page.once('dialog', (d) => void d.accept());
    const held = await hold(page, (r) => `${r.method()} ${new URL(r.url()).pathname}` === request);
    await act();
    await expect.poll(() => held.asked.length, request).toBe(1);
    await tapPush(page, '/friends');
    await expect(page.getByTestId('friend-nickname')).toBeVisible();
    held.release();
    await settle(page);
    expect(new URL(page.url()).pathname, request).toBe('/friends');
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('editor: a post being written is still there after another page was opened; cancelled or published, it is not', async ({ browser }) => {
  const { page } = await signUp(browser);
  const id = await newPost(page, 'E2E 고칠 글');
  const title = page.getByLabel(/^(제목|Title)$/);
  const text = page.locator('form textarea');

  for (const [at, start] of [
    ['/board/write', ['', '']],
    [`/board/${id}/edit`, ['E2E 고칠 글', '본문']],
  ] as const) {
    await page.goto(at);
    await expect(title).toHaveValue(start[0]);
    await title.fill('E2E 쓰다 만 글');
    await text.fill('쓰다 만 본문');
    await tapPush(page, '/friends');
    await expect(page.getByTestId('friend-nickname')).toBeVisible();
    await page.goBack();
    await expect(title, at).toHaveValue('E2E 쓰다 만 글');
    await expect(text, at).toHaveValue('쓰다 만 본문');

    await page.getByTestId('editor-cancel').click();
    await expect(title).toHaveCount(0);
    await tapPush(page, at);
    await expect(title, at).toHaveValue(start[0]);
    await expect(text, at).toHaveValue(start[1]);

    await title.fill('E2E 다 쓴 글');
    await text.fill('다 쓴 본문');
    await page.getByTestId('publish').click();
    await expect(page.getByTestId('post-title')).toHaveText('E2E 다 쓴 글');
    await tapPush(page, '/board/write');
    await expect(title, at).toHaveValue('');
  }
});

test('editor: left while its post was on its way, it opens with the post again only if that failed and it was not cancelled', async ({ browser }) => {
  const { page } = await signUp(browser);
  const title = page.getByLabel(/^(제목|Title)$/);
  await page.goto('/board/write');
  const cancel = async () => {
    await page.getByTestId('editor-cancel').click();
    await expect(page).toHaveURL(/\/board$/);
  };
  const leave = async () => {
    await tapPush(page, '/friends');
    await expect(page.getByTestId('friend-nickname')).toBeVisible();
  };
  for (const [go, status, left] of [
    [leave, 500, 'E2E 떠난 뒤 올라간 글'],
    [cancel, 500, ''],
    [leave, undefined, ''],
  ] as const) {
    await title.fill('E2E 떠난 뒤 올라간 글');
    await page.locator('form textarea').fill('본문');
    const held = await hold(page, (r) => r.method() === 'POST' && r.url().endsWith('/api/board/posts'));
    await page.getByTestId('publish').click();
    await expect.poll(() => held.asked.length).toBe(1);
    await go();
    held.release(status);
    await settle(page);
    await tapPush(page, '/board/write');
    await expect(title).toHaveValue(left);
    await page.unrouteAll();
  }
});

// Cancel gives up what its editor shows. A post sent from an earlier visit was never on it: gone without a word, if it fails.
test('editor: cancelling an empty editor does not discard a post that was sent before and failed', async ({ browser }) => {
  const { page } = await signUp(browser);
  const title = page.getByLabel(/^(제목|Title)$/);
  await page.goto('/board/write');
  for (const failsFirst of [false, true]) {
    await title.fill('E2E 올라가지 않은 글');
    await page.locator('form textarea').fill('본문');
    const held = await hold(page, (r) => r.method() === 'POST' && r.url().endsWith('/api/board/posts'));
    await page.getByTestId('publish').click();
    await expect.poll(() => held.asked.length).toBe(1);
    await tapPush(page, '/friends');
    await expect(page.getByTestId('friend-nickname')).toBeVisible();
    await tapPush(page, '/board/write');
    await expect(title).toHaveValue('');
    const fail = async () => {
      held.release(500);
      await settle(page);
    };
    if (failsFirst) await fail();
    await page.getByTestId('editor-cancel').click();
    // The list is drawn, not only its address: the editor is really gone.
    await expect(page.getByTestId('write-post').first()).toBeVisible();
    if (!failsFirst) await fail();
    await tapPush(page, '/board/write');
    await expect(title, failsFirst ? 'failed, then cancelled' : 'cancelled, then failed').toHaveValue('E2E 올라가지 않은 글');
    await page.unrouteAll();
  }
});

test('editor: a post that fails after its page was left comes back as it was last written, and the latest of two wins', async ({ browser }) => {
  const { page } = await signUp(browser);
  const title = page.getByLabel(/^(제목|Title)$/);
  const body = page.locator('form textarea');
  const leave = async () => {
    await tapPush(page, '/friends');
    await expect(page.getByTestId('friend-nickname')).toBeVisible();
  };
  const send = async (name: string) => {
    await title.fill(name);
    await body.fill('보낸 본문');
    const held = await hold(page, (r) => r.method() === 'POST' && r.url().endsWith('/api/board/posts') && r.postDataJSON().title === name);
    await page.getByTestId('publish').click();
    await expect.poll(() => held.asked.length).toBe(1);
    return held;
  };

  await page.goto('/board/write');
  const first = await send('E2E 먼저 보낸 글');
  // Written on while it is being sent.
  await body.fill('보낸 본문에 이어서 쓴 말');
  await leave();
  first.release(500);
  await settle(page);
  await tapPush(page, '/board/write');
  await expect(title).toHaveValue('E2E 먼저 보낸 글');
  await expect(body).toHaveValue('보낸 본문에 이어서 쓴 말');

  // Two on their way at once, failing in the order they were sent.
  const older = await send('E2E 둘 중 앞의 글');
  await leave();
  await tapPush(page, '/board/write');
  await expect(title).toHaveValue('');
  const newer = await send('E2E 둘 중 뒤의 글');
  await leave();
  older.release(500);
  await settle(page);
  newer.release(500);
  await settle(page);
  await tapPush(page, '/board/write');
  await expect(title).toHaveValue('E2E 둘 중 뒤의 글');
});
