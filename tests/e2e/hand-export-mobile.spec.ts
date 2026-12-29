// The hand list's export on a phone: its dialog fits, its buttons are big enough to tap, and the file is saved.
import { expect } from '@playwright/test';
import { idOf, seedHands } from './hand-review-seed';
import { signUp, test, widerThanDevice } from './helpers';

test('the export dialog fits a phone and saves the file', async ({ browser }) => {
  const a = await signUp(browser, { mobile: true });
  const b = await signUp(browser, { mobile: true });
  const page = a.page;
  seedHands(await idOf(page), await idOf(b.page));
  await page.goto('/me/hands');
  const open = page.getByTestId('hands-export');
  await expect(open).toBeEnabled();
  expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await open.tap();
  for (const f of ['csv', 'json']) {
    const box = (await page.getByTestId(`hands-export-${f}`).boundingBox())!;
    expect(box.height, f).toBeGreaterThanOrEqual(44);
  }
  expect(await widerThanDevice(page)).toBe(false);
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByTestId('hands-export-csv').tap()]);
  expect(d.suggestedFilename()).toMatch(/\.csv$/);
  await expect(page.getByRole('dialog').getByRole('status')).toHaveText('핸드 4개를 저장했습니다.');
});
