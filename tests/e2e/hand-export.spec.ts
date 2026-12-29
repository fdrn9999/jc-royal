// The hand list's export (My Page → my hands → export): what the browser saves, going on in a next file, and a failure.
// The columns are in apps/api/src/lib/handExport.test.ts, who may ask in tests/integration/hand-export.test.ts.
import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import type { HandExportDto } from '@jc/types';
import { idOf, seedHands } from './hand-review-seed';
import { signUp, test } from './helpers';

/** Presses `button` and reads the file the browser saves for it. */
async function saved(page: Page, button: string) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByTestId(button).click()]);
  return { name: d.suggestedFilename(), text: readFileSync(await d.path(), 'utf8') };
}

const EXPORT = '**/api/me/hands/export?**';

test('the export saves the hands the filters show, as CSV and as JSON', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const id = seedHands(await idOf(page), await idOf(b.page));

  await page.goto('/me/hands?position=BTN');
  await expect(page.getByTestId('hand-row')).toHaveCount(2);
  await page.getByTestId('hands-export').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('지금 고른 필터에 맞는 핸드만 저장합니다.');

  const csv = await saved(page, 'hands-export-csv');
  expect(csv.name).toMatch(/^jc-royal-hands-\d{8}-\d{6}\.csv$/);
  // The byte order mark tells a spreadsheet the file is UTF-8 (Korean table names).
  expect(csv.text.startsWith('\uFEFFhand_id,')).toBe(true);
  expect(csv.text.trimEnd().split('\r\n').slice(1).map((l) => l.split(',')[0])).toEqual([id.A, id.C]);
  expect(csv.text).not.toContain(b.nickname);
  await expect(dialog.getByRole('status')).toHaveText('핸드 2개를 저장했습니다.');
  await expect(page.getByTestId('hands-export-next')).toHaveCount(0);

  const json = await saved(page, 'hands-export-json');
  expect(json.name).toMatch(/\.json$/);
  expect((JSON.parse(json.text) as { hands: { handId: string }[] }).hands.map((h) => h.handId)).toEqual([id.A, id.C]);
});

test('where a file is full the next one goes on after it, and a failure can be tried again', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const id = seedHands(await idOf(page), await idOf(b.page));
  const asked: URLSearchParams[] = [];
  let answer: 'full' | 'fail' | 'real' = 'full';
  await page.route(EXPORT, async (route) => {
    asked.push(new URL(route.request().url()).searchParams);
    if (answer === 'fail') return route.abort();
    const res = await route.fetch();
    // As if the file held its most hands and ended with hand B.
    const file = (await res.json()) as HandExportDto;
    return route.fulfill({ response: res, json: answer === 'full' ? { ...file, next: { before: 1234, beforeId: id.B } } : file });
  });

  await page.goto('/me/hands');
  await page.getByTestId('hands-export').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).not.toContainText('필터');
  await saved(page, 'hands-export-csv');
  await expect(dialog).toContainText('더 오래된 핸드가 남아 있습니다.');

  answer = 'fail';
  await page.getByTestId('hands-export-next').click();
  await expect(dialog.getByRole('alert')).toHaveText('파일을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');

  answer = 'real';
  await saved(page, 'hands-export-next');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('hands-export-next')).toHaveCount(0);
  expect(asked.map((q) => [q.get('format'), q.get('before'), q.get('beforeId')])).toEqual([
    ['csv', null, null],
    ['csv', '1234', id.B],
    ['csv', '1234', id.B],
  ]);
});

test('each saved file is a new message, and other filters start over', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const id = seedHands(await idOf(page), await idOf(b.page));
  await page.route(EXPORT, async (route) => {
    const res = await route.fetch();
    return route.fulfill({ response: res, json: { ...((await res.json()) as HandExportDto), next: { before: 1234, beforeId: id.B } } });
  });

  await page.goto('/me/hands');
  await page.getByTestId('hands-export').click();
  const said = page.getByRole('dialog').getByRole('status').locator('p');
  await saved(page, 'hands-export-csv');
  await expect(said).toContainText('핸드 4개를 저장했습니다.');
  const first = await said.elementHandle();
  // The same words again: a screen reader says them only when they are put there anew.
  await saved(page, 'hands-export-json');
  await expect.poll(() => first!.evaluate((p) => p.isConnected)).toBe(false);
  await expect(said).toContainText('핸드 4개를 저장했습니다.');

  // The place to go on from belongs to the filters the file was made with.
  await page.getByTestId('hands-position').selectOption('BTN');
  await expect(page.getByRole('dialog')).toContainText('지금 고른 필터에 맞는 핸드만 저장합니다.');
  await expect(page.getByTestId('hands-export-next')).toHaveCount(0);
  await expect(said).toHaveCount(0);
});

test('a member without hands has nothing to export', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/me/hands');
  await expect(page.getByTestId('hands-empty')).toBeVisible();
  await expect(page.getByTestId('hands-export')).toBeDisabled();
});
