import { expect, type Page } from '@playwright/test';
import { sql } from './analytics-helpers';
import { idOf } from './hand-review-seed';
import { signUp, sitWith, test, uid } from './helpers';

/** The pick button on the seat of the member named `nickname`; its name starts with theirs. */
const seatOf = (page: Page, nickname: string) => page.locator(`[data-testid^="seat-pick-"][aria-label^="${nickname}"]`);
const names = (page: Page) => page.getByTestId('note-row').getByRole('link').allTextContents();
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));
const save = async (page: Page) => {
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('note-status')).toHaveText('저장했습니다.');
};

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

  // Words are searched as they are (a % is a %), in memos and in nicknames; colours narrow further.
  await page.getByTestId('notes-search').fill('24 100%');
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
