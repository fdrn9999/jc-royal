import { expect, type Locator } from '@playwright/test';
import { signUp, sitWith, test, widerThanDevice } from './helpers';

/** The buttons and links in `l` that are smaller than 44 × 44 CSS pixels, so a thumb misses them. */
const tooSmall = (l: Locator) =>
  l.locator('button, a').evaluateAll((all) =>
    all.flatMap((el) => {
      const r = el.getBoundingClientRect();
      return r.width < 44 || r.height < 44 ? [`${el.getAttribute('data-testid') ?? el.textContent} ${Math.round(r.width)}x${Math.round(r.height)}`] : [];
    }),
  );

test('mobile: 좌석에서 연 카드에서 색과 메모를 남기고, 목록에서 고칠 수 있으며, 단추는 엄지로 누를 만하고 화면 밖으로 나가지 않는다', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser, { mobile: true });
  await sitWith(a.page, 'e2e-notes-m', 500);
  const page = b.page;
  await page.goto('/table/e2e-notes-m');
  const seat = page.locator(`[data-testid^="seat-pick-"][aria-label^="${a.nickname}"]`);
  await seat.tap();
  const note = page.getByTestId('player-note');
  expect(await tooSmall(note)).toEqual([]);
  await note.getByTestId('note-color-purple').tap();
  await note.getByTestId('note-write').tap();
  const box = note.getByTestId('note-memo-input');
  await expect(box).toBeFocused();
  // 16px at least: iOS zooms the page into a smaller field.
  expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await box.fill('긴 메모 '.repeat(60).trim());
  expect(await tooSmall(note)).toEqual([]);
  await note.getByTestId('note-save').tap();
  await expect(note.getByTestId('note-status')).toHaveText('저장했습니다.');
  expect(await widerThanDevice(page)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(seat).toHaveAttribute('aria-label', `${a.nickname}, 내 메모: 보라`);

  await page.goto('/me/players');
  const row = page.getByTestId('note-row');
  await expect(row).toContainText(a.nickname);
  expect(await widerThanDevice(page)).toBe(false);
  for (const c of ['all', 'red', 'purple']) expect((await page.getByTestId(`notes-color-${c}`).boundingBox())!.width).toBeGreaterThanOrEqual(44);
  expect(await tooSmall(row)).toEqual([]);
  await row.getByTestId('note-delete').tap();
  expect(await tooSmall(row)).toEqual([]);
  await row.getByTestId('note-delete-cancel').tap();
  await row.getByTestId('note-edit').tap();
  expect(await tooSmall(row)).toEqual([]);
  await row.getByTestId('note-memo-input').fill('짧게');
  await row.getByTestId('note-save').tap();
  await expect(row.getByTestId('note-status')).toHaveText('저장했습니다.');
  await row.getByTestId('note-done').tap();
  await expect(row.getByTestId('note-text')).toHaveText('짧게');
});

test('mobile: 마이페이지의 "최근 플레이" 제목은 한 줄이고, 옆의 세 링크는 서로 겹치지 않으며 엄지로 누를 만하다', async ({ browser }) => {
  const { page } = await signUp(browser, { mobile: true });
  const links = ['me-player-notes', 'me-play-sessions', 'me-all-hands'];
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/me?tab=history');
    const panel = page.locator('section').filter({ has: page.getByTestId(links[0]!) }).last();
    await expect(panel.getByRole('heading')).toHaveText('최근 플레이');
    // One rectangle for each line the title takes.
    const lines = await panel.getByRole('heading').evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getClientRects().length;
    });
    expect(lines, `${width}px: lines of the title`).toBe(1);
    const boxes = await Promise.all(links.map(async (id) => ({ id, ...(await page.getByTestId(id).boundingBox())! })));
    expect(boxes.filter((b) => b.width < 44 || b.height < 44).map((b) => b.id), `${width}px: links too small for a thumb`).toEqual([]);
    const over = boxes.flatMap((a, i) => boxes.slice(i + 1)
      .filter((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
      .map((b) => `${a.id} × ${b.id}`));
    expect(over, `${width}px: links that lie over each other`).toEqual([]);
    expect(await widerThanDevice(page)).toBe(false);
  }
});
