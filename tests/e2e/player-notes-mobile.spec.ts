import { expect, type Locator } from '@playwright/test';
import { signUp, sitWith, test, widerThanDevice } from './helpers';

/** At least 44 × 44 CSS pixels, so a thumb finds it. */
const tapSize = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return Math.min(b.width, b.height);
};

test('mobile: 좌석에서 연 카드에서 색과 메모를 남기고, 목록에서 고칠 수 있으며, 단추는 엄지로 누를 만하고 화면 밖으로 나가지 않는다', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser, { mobile: true });
  await sitWith(a.page, 'e2e-notes-m', 500);
  const page = b.page;
  await page.goto('/table/e2e-notes-m');
  const seat = page.locator(`[data-testid^="seat-pick-"][aria-label^="${a.nickname}"]`);
  await seat.tap();
  const note = page.getByTestId('player-note');
  for (const c of ['red', 'purple']) expect(await tapSize(note.getByTestId(`note-color-${c}`))).toBeGreaterThanOrEqual(44);
  await note.getByTestId('note-color-purple').tap();
  await note.getByTestId('note-write').tap();
  const box = note.getByTestId('note-memo-input');
  await expect(box).toBeFocused();
  // 16px at least: iOS zooms the page into a smaller field.
  expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await box.fill('긴 메모 '.repeat(60).trim());
  await note.getByTestId('note-save').tap();
  await expect(note.getByTestId('note-status')).toHaveText('저장했습니다.');
  expect(await widerThanDevice(page)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(seat).toHaveAttribute('aria-label', `${a.nickname}, 내 메모: 보라`);

  await page.goto('/me/players');
  const row = page.getByTestId('note-row');
  await expect(row).toContainText(a.nickname);
  expect(await widerThanDevice(page)).toBe(false);
  for (const c of ['all', 'red', 'purple']) expect(await tapSize(page.getByTestId(`notes-color-${c}`))).toBeGreaterThanOrEqual(44);
  for (const id of ['note-edit', 'note-delete']) expect(await tapSize(row.getByTestId(id))).toBeGreaterThanOrEqual(40);
  await row.getByTestId('note-edit').tap();
  await row.getByTestId('note-memo-input').fill('짧게');
  await row.getByTestId('note-save').tap();
  await expect(row.getByTestId('note-status')).toHaveText('저장했습니다.');
  await row.getByTestId('note-done').tap();
  await expect(row.getByTestId('note-text')).toHaveText('짧게');
});
