import { expect, type Page, type Request } from '@playwright/test';
import { sql } from './analytics-helpers';
import { idOf } from './hand-review-seed';
import { PASSWORD, signUp, sitWith, test, uid } from './helpers';

/** The pick button on the seat of the member named `nickname`; its name starts with theirs. */
const seatOf = (page: Page, nickname: string) => page.locator(`[data-testid^="seat-pick-"][aria-label^="${nickname}"]`);
const names = (page: Page) => page.getByTestId('note-row').getByRole('link').allTextContents();
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));
const save = async (page: Page) => {
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('note-status')).toHaveText('저장했습니다.');
};

/** Keeps the next request to `url` waiting until the function it returns is called. */
async function hold(page: Page, url: string) {
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  await page.route(url, async (route) => (await held, route.continue()), { times: 1 });
  return go;
}
/** Keeps the answer to the next request to `url`, as the server gave it by then, from the page until `go` is called. */
async function holdAnswer(page: Page, url: string) {
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  let given = () => {};
  const answered = new Promise<void>((resolve) => (given = resolve));
  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      given();
      await held;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  return { answered, go };
}
/** Lets an answer kept by `holdAnswer` go, and waits until the page has taken it and the note it may ask for after that. */
async function late(page: Page, id: string, go: () => void) {
  const url = `/api/me/player-notes/${id}`;
  // Not response.finished(): it never ends when the browser reports the request as aborted, which can happen after the page has read all of the answer.
  const ended = new Promise<void>((done) => {
    page.on('request', (again) => {
      if (!again.url().endsWith(url) || again.method() !== 'GET') return;
      const on = (r: Request) => void (r === again && done());
      page.on('requestfinished', on);
      page.on('requestfailed', on);
    });
  });
  go();
  await Promise.race([ended, page.waitForTimeout(3_000)]);
  await page.evaluate(() => new Promise<void>((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => drawn()))));
}
/** Another tab of the same browser signs in as the member with this address: this page is not told. */
const signInElsewhere = (page: Page, email: string) =>
  page.evaluate(
    async ([email, password]) => {
      const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    },
    [email, PASSWORD] as const,
  );
/** The signed-in member's note about `id`, changed from another device: over whatever is saved now. */
const elsewhere = (page: Page, id: string, change: { memo?: string; color?: string | null }) =>
  page.evaluate(
    async ([url, body]) => {
      const me = (await (await fetch('/api/auth/me')).json()) as { id: string };
      const headers = { 'content-type': 'application/json', 'x-jc-member': me.id };
      const { rev } = (await (await fetch(url, { headers })).json()) as { rev: number };
      const r = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({ ...body, rev }) });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    },
    [`/api/me/player-notes/${id}`, change] as const,
  );

test('메모: 좌석에서 연 카드에 색과 메모를 남기면 내 화면의 그 좌석에만 표시되고, 다시 들어와도 남으며, 상대는 아무것도 보지 못한다', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  await sitWith(a.page, 'e2e-notes', 500);
  await b.page.goto('/table/e2e-notes');
  await expect(seatOf(b.page, a.nickname)).toHaveAttribute('aria-label', a.nickname);

  await seatOf(b.page, a.nickname).click();
  const card = b.page.getByTestId('player-card');
  await card.getByTestId('note-color-red').click();
  await expect(card.getByTestId('note-color-red')).toHaveAttribute('aria-pressed', 'true');
  await card.getByTestId('note-write').click();
  // The memo's box has the focus. The letters are text in it, never the table's shortcuts.
  await b.page.keyboard.type('raises <b>big</b> on the river, folds to 3-bets');
  await save(b.page);
  await b.page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);

  const marked = `${a.nickname}, 내 메모: 빨강`;
  await expect(seatOf(b.page, a.nickname)).toHaveAttribute('aria-label', marked);
  await expect(b.page.locator('[data-testid^="seat-note-"]')).toHaveCount(1);
  await b.page.reload();
  await expect(seatOf(b.page, a.nickname)).toHaveAttribute('aria-label', marked);
  await seatOf(b.page, a.nickname).click();
  await expect(card.getByTestId('note-memo')).toHaveText('raises <b>big</b> on the river, folds to 3-bets');

  // A card closed before its note was there: the answer that comes in the end changes nothing chosen since.
  await b.page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  let late = () => {};
  const held = new Promise<void>((go) => (late = go));
  let answered = false;
  await b.page.route(
    `**/api/me/player-notes/${await idOf(a.page)}`,
    async (route) => {
      const response = await route.fetch(); // the note as it is now, in red
      await held;
      await route.fulfill({ response }).catch(() => {}); // the card may have given up on it
      answered = true;
    },
    { times: 1 },
  );
  await seatOf(b.page, a.nickname).click();
  await expect(card).toBeVisible();
  await b.page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await seatOf(b.page, a.nickname).click();
  await card.getByTestId('note-color-blue').click();
  const blue = `${a.nickname}, 내 메모: 파랑`;
  await expect(seatOf(b.page, a.nickname)).toHaveAttribute('aria-label', blue);
  late();
  await expect.poll(() => answered).toBe(true);
  await b.page.evaluate(() => fetch('/api/health').then((r) => r.text())); // time for the page to hear of it
  await expect(seatOf(b.page, a.nickname)).toHaveAttribute('aria-label', blue);

  // A sees no mark on the table, and an empty list.
  await a.page.reload();
  await expect(seatOf(a.page, a.nickname)).toBeVisible();
  await expect(a.page.locator('[data-testid^="seat-note-"]')).toHaveCount(0);
  await a.page.goto('/me/players');
  await expect(a.page.getByTestId('notes-empty')).toContainText('아직 메모가 없습니다');
});

test('메모 목록: 내 정보에서 열어 닉네임과 메모로 찾고 색으로 좁히며, 그 자리에서 고치고 지우고, 더 불러온 만큼 돌아온다', async ({ browser }) => {
  const { page } = await signUp(browser);
  const me = await idOf(page);
  const tag = uid('n');
  const now = Date.now();
  // 25 players with a note each, the first the newest; every fifth is red, the third has a colour only.
  const n = Array.from({ length: 25 }, (_, i) => i);
  sql(
    `INSERT INTO users (id, email, nickname, password_hash, created_at, updated_at) VALUES ${n.map((i) => `('${tag}-${i}', '${tag}-${i}@e2e.dev', '${tag}_${String(i).padStart(2, '0')}', 'x', ${now}, ${now})`).join(', ')};
     INSERT INTO player_notes (user_id, subject_id, color, memo, rev, created_at, updated_at) VALUES ${n.map((i) => `('${me}', '${tag}-${i}', ${i % 5 === 0 ? "'red'" : i === 2 ? "'blue'" : 'NULL'}, ${i === 2 ? 'NULL' : `'memo ${i} 100%'`}, ${i === 2 ? 0 : now - i}, ${now - i * 1000}, ${now - i * 1000})`).join(', ')};`,
  );
  const name = (i: number) => `${tag}_${String(i).padStart(2, '0')}`;

  await page.goto('/me?tab=history');
  await page.getByTestId('me-player-notes').click();
  await expect(page).toHaveURL(/\/me\/players$/);
  await expect(page.getByTestId('note-row')).toHaveCount(20);
  expect((await names(page))[0]).toBe(name(0));
  await expect(page.getByTestId('note-row').nth(2)).toContainText('메모 없이 색만 표시했습니다.');
  await page.getByTestId('notes-more').click();
  await expect(page.getByTestId('note-row')).toHaveCount(25);
  expect(await names(page)).toEqual(n.map(name));
  await expect(page.getByTestId('notes-more')).toHaveCount(0);

  // Out to a player's profile and back: as many as were shown, and the same place. (Scrolled here and not by the click,
  // which follows its own scroll within a few ms: sooner than the page hears of it, and than any person could.)
  const last = page.getByTestId('note-row').nth(23);
  await last.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const y = await scrollY(page);
  expect(y).toBeGreaterThan(500);
  await last.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/players/${tag}-23$`));
  await expect(page.getByTestId('player-card').getByTestId('note-memo')).toHaveText('memo 23 100%');
  await page.goBack();
  await expect(page.getByTestId('note-row')).toHaveCount(25);
  await expect.poll(() => scrollY(page)).toBe(y);
  await expect(last).toBeInViewport();
  // The profile's own arrow does the same.
  await last.getByRole('link').click();
  await page.getByTestId('page-back').click();
  await expect(page).toHaveURL(/\/me\/players$/);
  await expect(page.getByTestId('note-row')).toHaveCount(25);
  await expect.poll(() => scrollY(page)).toBe(y);

  // Words are searched as they are (a % is a %), in memos and in nicknames; colours narrow further.
  await page.getByTestId('notes-search').fill('24 100%');
  await expect.poll(() => names(page)).toEqual([name(24)]);
  // Back from a profile, what was looked for is still looked for.
  const searched = page.url();
  await page.getByTestId('note-row').getByRole('link').click();
  await page.getByTestId('page-back').click();
  await expect(page).toHaveURL(searched);
  await expect.poll(() => names(page)).toEqual([name(24)]);
  await page.getByTestId('notes-search').fill(name(5));
  await expect.poll(() => names(page)).toEqual([name(5)]);
  await page.getByTestId('notes-reset').click();
  await expect(page.getByTestId('notes-search')).toHaveValue('');
  // The button goes away with the filters; the focus must not go with it.
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.getByTestId('notes-color-red').click();
  await expect.poll(() => names(page)).toEqual([0, 5, 10, 15, 20].map(name));
  await page.reload();
  await expect.poll(() => names(page)).toEqual([0, 5, 10, 15, 20].map(name));
  await page.getByTestId('notes-search').fill('nothing like this');
  await expect(page.getByTestId('notes-empty')).toHaveText('조건에 맞는 메모가 없습니다.');
  await page.getByTestId('notes-reset').click();

  // Edited in place: the row keeps its place while it is worked on.
  const second = page.getByTestId('note-row').nth(1);
  await second.getByTestId('note-edit').click();
  await expect(second.getByTestId('note-memo-input')).toBeFocused();
  await second.getByTestId('note-memo-input').fill('new words');
  await save(page);
  await second.getByTestId('note-color-green').click();
  await expect(second.getByTestId('note-color-green')).toHaveAttribute('aria-pressed', 'true');
  await second.getByTestId('note-done').click();
  await expect(second.getByTestId('note-edit')).toBeFocused();
  await expect(second.getByTestId('note-text')).toHaveText('new words');
  await expect(second.getByRole('img', { name: '내 메모: 초록' })).toBeVisible();

  // A note left with nothing in it is gone once its editor is closed, also where the server answers only then. The
  // colour alone was all this one had.
  const third = page.getByTestId('note-row').nth(2);
  let answer = () => {};
  const held = new Promise<void>((go) => (answer = go));
  await page.route('**/api/me/player-notes/*', async (route) => (await held, route.continue()), { times: 1 });
  await third.getByTestId('note-edit').click();
  await third.getByTestId('note-color-blue').click();
  await third.getByTestId('note-done').click();
  await expect(third.getByTestId('note-edit')).toBeFocused();
  await expect(third).toContainText(name(2));
  answer();
  await expect(third).toContainText(name(3));
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  // And this one had words alone.
  await third.getByTestId('note-edit').click();
  await third.getByTestId('note-memo-input').fill('');
  await save(page);
  await third.getByTestId('note-done').click();
  await expect(third).toContainText(name(4));
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();

  // Deleted after a second press.
  await second.getByTestId('note-delete').click();
  await second.getByTestId('note-delete-cancel').click();
  await expect(second.getByTestId('note-delete')).toBeFocused();
  await expect(second).toContainText(name(1));
  await second.getByTestId('note-delete').click();
  await second.getByTestId('note-delete-confirm').click();
  await expect(second).toContainText(name(4));
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.reload();
  await expect(page.getByTestId('note-row').nth(1)).toContainText(name(4));
});

test('메모 충돌: 다른 기기에서 먼저 저장했으면 내 글을 지키고 저장된 글을 보여 주며, 고른 대로 저장된다', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const url = `/players/${await idOf(a.page)}`;
  const other = await (await browser.newContext({ storageState: await b.page.context().storageState() })).newPage();
  for (const p of [b.page, other]) {
    await p.goto(url);
    await p.getByTestId('note-write').click();
  }
  await other.getByTestId('note-memo-input').fill('from the phone');
  await save(other);
  await b.page.getByTestId('note-memo-input').fill('from the desk');
  await b.page.getByTestId('note-save').click();
  await expect(b.page.getByTestId('note-conflict')).toContainText('from the phone');
  await expect(b.page.getByTestId('note-memo-input')).toHaveValue('from the desk');
  // Pressed again, knowing what it replaces: mine is saved.
  await save(b.page);
  await other.reload();
  await expect(other.getByTestId('note-memo')).toHaveText('from the desk');
  await other.context().close();
});

test('메모 목록: 예순 개를 불러와도 돌아오면 그대로이고, 거르는 동안에는 앞 목록을 이어 부르지 않는다', async ({ browser }) => {
  const { page } = await signUp(browser);
  const me = await idOf(page);
  const tag = uid('m');
  const now = Date.now();
  // 65 players with a memo each, the first the newest; every second one is red.
  const n = Array.from({ length: 65 }, (_, i) => i);
  sql(
    `INSERT INTO users (id, email, nickname, password_hash, created_at, updated_at) VALUES ${n.map((i) => `('${tag}-${i}', '${tag}-${i}@e2e.dev', '${tag}_${String(i).padStart(2, '0')}', 'x', ${now}, ${now})`).join(', ')};
     INSERT INTO player_notes (user_id, subject_id, color, memo, rev, created_at, updated_at) VALUES ${n.map((i) => `('${me}', '${tag}-${i}', ${i % 2 === 0 ? "'red'" : 'NULL'}, 'memo ${i}', ${now - i}, ${now - i * 1000}, ${now - i * 1000})`).join(', ')};`,
  );
  const name = (i: number) => `${tag}_${String(i).padStart(2, '0')}`;
  const more = page.getByTestId('notes-more');

  await page.goto('/me/players');
  await expect(page.getByTestId('note-row')).toHaveCount(20);
  for (const shown of [40, 60]) {
    await more.click();
    await expect(page.getByTestId('note-row')).toHaveCount(shown);
  }
  const far = page.getByTestId('note-row').nth(57);
  await far.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const y = await scrollY(page);
  await far.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/players/${tag}-57$`));
  await expect(page.getByTestId('player-card').getByTestId('note-memo')).toHaveText('memo 57');
  await page.goBack();
  await expect(page.getByTestId('note-row')).toHaveCount(60);
  await expect.poll(() => scrollY(page)).toBe(y);
  expect(await names(page)).toEqual(n.slice(0, 60).map(name));

  // The rows of before stay until the red ones are there. What would follow them does not follow the red ones.
  const go = await hold(page, '**/api/me/player-notes?*color=red*');
  await page.getByTestId('notes-color-red').click();
  await expect(page.getByTestId('note-row')).toHaveCount(60);
  await expect(more).toBeDisabled();
  go();
  const red = n.filter((i) => i % 2 === 0).map(name);
  await expect.poll(() => names(page)).toEqual(red.slice(0, 20));
  await more.click();
  await expect.poll(() => names(page)).toEqual(red);
});

test('메모: 저장하는 동안 더 쓴 글이 남고, 다른 기기의 글이 목록에도 바로 보이며, 저장 중에 지우면 지워진 채로 있다', async ({ browser }) => {
  const a = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await idOf(a.page);
  const url = `**/api/me/player-notes/${id}`;
  const box = page.getByTestId('note-memo-input');

  // Written on while the first words are being saved.
  await page.goto(`/players/${id}`);
  await page.getByTestId('note-write').click();
  await box.fill('first');
  let go = await hold(page, url);
  const first = page.waitForResponse((r) => r.request().method() === 'PUT');
  await page.getByTestId('note-save').click();
  await box.pressSequentially(' and more');
  go();
  await first;
  await expect(page.getByTestId('note-save')).toBeEnabled();
  await expect(box).toHaveValue('first and more');
  await save(page);
  await page.reload();
  await expect(page.getByTestId('note-memo')).toHaveText('first and more');

  // Changed on another device while it is edited in the list: the row has the other words as soon as they are known.
  await page.goto('/me/players');
  const row = page.getByTestId('note-row');
  await row.getByTestId('note-edit').click();
  await elsewhere(page, id, { memo: 'from the phone', color: 'green' });
  await box.fill('from the desk');
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('note-conflict')).toContainText('from the phone');
  await expect(page.getByTestId('note-color-green')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('note-take-saved').click();
  await row.getByTestId('note-done').click();
  await expect(row.getByTestId('note-text')).toHaveText('from the phone');
  await row.getByTestId('note-edit').click();
  await box.fill('from the desk');
  await save(page);

  // Deleted on the other device: what is being written keeps its row, also with the editor closed.
  await elsewhere(page, id, { memo: '', color: null });
  await row.getByTestId('note-write').click();
  await box.fill('still writing');
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('note-conflict')).toBeVisible();
  await row.getByTestId('note-done').click();
  await expect(row).toHaveCount(1);
  await row.getByTestId('note-edit').click();
  await expect(box).toHaveValue('still writing');
  await save(page);

  // Deleted while a colour is still being saved: the colour does not bring it back.
  go = await hold(page, url);
  const colour = page.waitForResponse((r) => r.request().method() === 'PUT');
  await row.getByTestId('note-color-red').click();
  await row.getByTestId('note-done').click();
  await row.getByTestId('note-delete').click();
  await row.getByTestId('note-delete-confirm').click();
  await page.evaluate(() => fetch('/api/health').then((r) => r.text())); // a delete that waits for nothing is over by now
  go();
  await colour;
  await expect(page.getByTestId('notes-empty')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('notes-empty')).toBeVisible();
});

test('메모: 저장의 답이 오지 않아도 목록과 그 플레이어의 메모는 열리고, 뒤늦게 저장된 색이 그 자리에 보인다', async ({ browser }) => {
  const a = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await idOf(a.page);
  await elsewhere(page, id, { memo: 'calls light', color: 'blue' });
  await page.goto('/me/players');
  const row = page.getByTestId('note-row').filter({ hasText: a.nickname });
  await row.getByRole('link').click();
  await expect(page.getByTestId('note-memo')).toHaveText('calls light');
  const go = await hold(page, `**/api/me/player-notes/${id}`);
  await page.getByTestId('note-color-red').click();
  // Back within the app: the page is not loaded anew, so the save is still on its way.
  await page.goBack();
  await expect(row).toContainText('calls light', { timeout: 15_000 });
  await row.getByRole('link').click();
  await expect(page.getByTestId('note-memo')).toHaveText('calls light', { timeout: 15_000 });
  await expect(page.getByTestId('note-color-blue')).toHaveAttribute('aria-pressed', 'true');
  go();
  await expect(page.getByTestId('note-color-red')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('note-memo')).toHaveText('calls light');
});

test('메모: 늦게 온 저장의 답이 그 사이 다른 기기에서 저장되어 화면에 보인 메모를 되돌리지 않는다', async ({ browser }) => {
  const a = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await idOf(a.page);
  const url = `**/api/me/player-notes/${id}`;
  await elsewhere(page, id, { memo: 'calls light', color: 'green' });
  await page.goto('/me/players');
  const row = page.getByTestId('note-row').filter({ hasText: a.nickname });

  // The colour.
  await row.getByRole('link').click();
  await expect(page.getByTestId('note-memo')).toHaveText('calls light');
  const color = await holdAnswer(page, url);
  await page.getByTestId('note-color-red').click();
  await color.answered;
  await elsewhere(page, id, { color: 'blue' });
  await page.goBack();
  await expect(row).toContainText('calls light', { timeout: 15_000 });
  await row.getByRole('link').click();
  await expect(page.getByTestId('note-color-blue')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await late(page, id, color.go);
  await expect(page.getByTestId('note-color-blue')).toHaveAttribute('aria-pressed', 'true');

  // The memo.
  await page.getByTestId('note-write').click();
  await page.getByTestId('note-memo-input').fill('from here');
  const memo = await holdAnswer(page, url);
  await page.getByTestId('note-save').click();
  await memo.answered;
  await elsewhere(page, id, { memo: 'from the phone' });
  await page.goBack();
  await expect(row).toContainText('from the phone', { timeout: 15_000 });
  await late(page, id, memo.go);
  await expect(row).toContainText('from the phone');
  await row.getByRole('link').click();
  await expect(page.getByTestId('player-note')).toContainText('from the phone');
  await expect(page.getByTestId('note-conflict')).toHaveCount(0);
});

test('메모 목록: 늦게 온 삭제의 답이 그 사이 다른 기기에서 다시 쓴 메모를 목록에서 없애지 않는다', async ({ browser }) => {
  const a = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await idOf(a.page);
  await elsewhere(page, id, { memo: 'calls light' });
  await page.goto('/me/players');
  const row = page.getByTestId('note-row').filter({ hasText: a.nickname });
  await row.getByTestId('note-delete').click();
  const gone = await holdAnswer(page, `**/api/me/player-notes/${id}`);
  await row.getByTestId('note-delete-confirm').click();
  await gone.answered;
  await elsewhere(page, id, { memo: 'from the phone' });
  await page.getByTestId('notes-search').fill('phone');
  await expect(row).toContainText('from the phone', { timeout: 15_000 });
  await late(page, id, gone.go);
  await expect(row).toContainText('from the phone');
  await expect(row.getByTestId('note-delete-confirm')).toHaveCount(0);
});

test('메모: 색을 저장하는 동안에는 메모 저장이 눌리지 않는 상태로 보이고, 끝나면 눌러서 저장된다', async ({ browser }) => {
  const a = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await idOf(a.page);
  await page.goto(`/players/${id}`);
  await page.getByTestId('note-write').click();
  await page.getByTestId('note-memo-input').fill('calls light');
  const button = page.getByTestId('note-save');
  await expect(button).toBeEnabled();
  const go = await hold(page, `**/api/me/player-notes/${id}`);
  await page.getByTestId('note-color-red').click();
  await expect(button).toBeDisabled();
  go();
  await save(page);
  await page.reload();
  await expect(page.getByTestId('note-memo')).toHaveText('calls light');
});

test('메모: 저장이 끝나기 전에 닫았다 다시 연 편집기도 그 저장을 따라가고, 거르는 동안 고치거나 지운 것은 늦게 온 목록이 되돌리지 않는다', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const { page } = await signUp(browser);
  const [first, second] = [await idOf(a.page), await idOf(b.page)];
  await elsewhere(page, first, { memo: 'words', color: 'red' });
  await elsewhere(page, second, { memo: 'words', color: 'red' });
  await page.goto('/me/players');
  const row = page.getByTestId('note-row').filter({ hasText: a.nickname });
  const other = page.getByTestId('note-row').filter({ hasText: b.nickname });
  const url = `**/api/me/player-notes/${first}`;
  const box = row.getByTestId('note-memo-input');

  // A colour saved only after its editor was closed and opened again.
  await row.getByTestId('note-edit').click();
  let go = await hold(page, url);
  await row.getByTestId('note-color-green').click();
  await row.getByTestId('note-done').click();
  await row.getByTestId('note-edit').click();
  await expect(row.getByTestId('note-color-red')).toHaveAttribute('aria-pressed', 'true');
  go();
  await expect(row.getByTestId('note-color-green')).toHaveAttribute('aria-pressed', 'true');

  // A memo the same way, and written on meanwhile: the member's own save is no other device's.
  await box.fill('one');
  go = await hold(page, url);
  await row.getByTestId('note-save').click();
  await row.getByTestId('note-done').click();
  await row.getByTestId('note-edit').click();
  await expect(box).toHaveValue('one');
  await box.fill('one two');
  await row.getByTestId('note-save').click();
  go();
  await expect(row.getByTestId('note-status')).toHaveText('저장했습니다.');
  await expect(row.getByTestId('note-conflict')).toHaveCount(0);
  await row.getByTestId('note-done').click();
  await expect(row.getByTestId('note-text')).toHaveText('one two');

  // Searching: the server has answered, the page has not heard it yet, and both notes change.
  const list = await holdAnswer(page, '**/api/me/player-notes?*');
  await page.getByTestId('notes-search').fill('o');
  await list.answered;
  await row.getByTestId('note-edit').click();
  await box.fill('one two three');
  await save(page);
  await row.getByTestId('note-done').click();
  await other.getByTestId('note-delete').click();
  await other.getByTestId('note-delete-confirm').click();
  await expect(other).toHaveCount(0);
  list.go();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(page).toHaveURL(/q=o/);
  await expect(page.getByTestId('note-row')).toHaveCount(1);
  await expect(row.getByTestId('note-text')).toHaveText('one two three');
  await page.reload();
  await expect(page.getByTestId('note-row')).toHaveCount(1);
  await expect(row.getByTestId('note-text')).toHaveText('one two three');
});

test('메모 목록: 다시 읽은 목록의 새 메모가 열린 편집기에도 보이고, 초기화하면 아직 찾기 전인 검색어도 지워진다', async ({ browser }) => {
  const a = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await idOf(a.page);
  await elsewhere(page, id, { memo: 'words', color: 'red' });
  await page.goto('/me/players');
  const search = page.getByTestId('notes-search');
  const box = page.getByTestId('note-memo-input');
  await page.getByTestId('note-edit').click();
  await expect(box).toHaveValue('words');

  // Nothing written here: the editor shows what the other device saved, once the list has it.
  await elsewhere(page, id, { memo: 'words from the phone', color: 'green' });
  await search.fill('words');
  await expect(box).toHaveValue('words from the phone');
  await expect(page.getByTestId('note-color-green')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('note-conflict')).toHaveCount(0);
  // Something written: it stays, beside the other one.
  await box.fill('mine');
  await elsewhere(page, id, { memo: 'words again' });
  await search.fill('word');
  await expect(page.getByTestId('note-conflict')).toContainText('words again');
  await expect(box).toHaveValue('mine');
  await save(page);
  await page.getByTestId('note-done').click();
  await expect(page.getByTestId('note-text')).toHaveText('mine');

  // Reset with a colour chosen and words just typed, not searched for yet.
  await page.goto('/me/players?color=green');
  await expect(page.getByTestId('note-row')).toHaveCount(1);
  await search.fill('nothing like this');
  await page.getByTestId('notes-reset').click();
  await expect(search).toHaveValue('');
  await page.waitForTimeout(600); // longer than the box waits before it searches
  await expect(page).toHaveURL(/\/me\/players$/);
  await expect(page.getByTestId('note-row')).toHaveCount(1);
});

test('메모 목록: 저장이나 삭제의 답이 늦게 와도 그 사이 다른 기기가 남긴 더 새로운 메모를 가리지 않는다', async ({ browser }) => {
  const a = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await idOf(a.page);
  await elsewhere(page, id, { memo: 'words' });
  await page.goto('/me/players');
  const box = page.getByTestId('note-memo-input');
  await page.getByTestId('note-edit').click();
  await box.fill('words from here');
  const mine = await holdAnswer(page, `**/api/me/player-notes/${id}`);
  await page.getByTestId('note-save').click();
  await mine.answered;
  await elsewhere(page, id, { memo: 'words from the phone' });
  // The list is read once the save is answered: which of the two is newer could not be told before.
  const lists: string[] = [];
  page.on('request', (r) => void (r.url().includes('/api/me/player-notes?') && lists.push(r.url())));
  const search = async (words: string) => {
    lists.length = 0;
    await page.getByTestId('notes-search').fill(words);
    await expect(page).toHaveURL((url) => url.searchParams.get('q') === words);
    await page.waitForTimeout(500);
    expect(lists).toEqual([]);
  };
  await search('words');
  mine.go();
  await expect(box).toHaveCount(0);
  await page.getByTestId('note-done').click();
  const text = page.getByTestId('note-text');
  await expect(text).toHaveText('words from the phone');

  const gone = await holdAnswer(page, `**/api/me/player-notes/${id}`);
  await page.getByTestId('note-delete').click();
  await page.getByTestId('note-delete-confirm').click();
  await gone.answered;
  await elsewhere(page, id, { memo: 'words after all' });
  await search('words a');
  gone.go();
  await expect(text).toHaveText('words after all');
  await page.reload();
  await expect(text).toHaveText('words after all');
});

test('메모: 서버의 시계가 되돌아간 뒤에 저장해도 저장된 것으로 보이고, 이어서 또 저장된다', async ({ browser }) => {
  const a = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await idOf(a.page);
  await elsewhere(page, id, { memo: 'from the hour ahead' });
  sql(`UPDATE player_notes SET updated_at = updated_at + 3600000 WHERE user_id = '${await idOf(page)}'`);
  await page.goto('/me/players');
  const box = page.getByTestId('note-memo-input');
  for (const words of ['once', 'once more']) {
    await page.getByTestId('note-edit').click();
    await box.fill(words);
    await save(page);
    await page.getByTestId('note-done').click();
    await expect(page.getByTestId('note-text')).toHaveText(words);
  }
  await page.reload();
  await expect(page.getByTestId('note-text')).toHaveText('once more');
});

test('메모: 다른 탭에서 계정을 바꾸면 앞 사람의 메모가 화면에 남지 않고, 그 화면이 보낸 저장이 새 계정에 들어가지 않는다', async ({ browser }) => {
  const about = await signUp(browser);
  const next = await signUp(browser);
  const { page, email } = await signUp(browser);
  const id = await idOf(about.page);
  const row = page.getByTestId('note-row');
  await page.goto(`/players/${id}`);
  await page.getByTestId('note-write').click();
  await page.getByTestId('note-memo-input').fill('mine alone');
  await save(page);

  // A save still on its way when somebody else signs in: nobody gets it, and the page becomes the next member's.
  await page.goto('/me/players');
  await row.getByTestId('note-edit').click();
  await page.getByTestId('note-memo-input').fill('mine alone, longer');
  const go = await hold(page, `**/api/me/player-notes/${id}`);
  const answer = page.waitForResponse((r) => r.request().method() === 'PUT');
  await page.getByTestId('note-save').click();
  await signInElsewhere(page, next.email);
  go();
  expect((await answer).status()).toBe(409);
  await expect(page.getByTestId('notes-empty')).toBeVisible();
  await expect(page.getByText('mine alone')).toHaveCount(0);

  // Without a request on its way: coming back to the tab is enough, in both directions.
  const back = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await signInElsewhere(page, email);
  await expect(async () => {
    await back();
    await expect(row.getByTestId('note-text')).toHaveText('mine alone', { timeout: 1000 });
  }).toPass();
  await signInElsewhere(page, next.email);
  await expect(async () => {
    await back();
    await expect(page.getByTestId('notes-empty')).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(row).toHaveCount(0);
});
