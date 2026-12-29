import { expect } from '@playwright/test';
import { idOf } from './hand-review-seed';
import { signUp, test, widerThanDevice } from './helpers';
import { LONG_HANDS, seedSessions, signed } from './play-sessions-seed';

test('mobile: the session list and the report fit the phone in Korean and English; a finger picks a hand', async ({ browser }) => {
  const m = await signUp(browser, { mobile: true });
  const o = await signUp(browser);
  const { id, running, net } = seedSessions(await idOf(m.page), await idOf(o.page));
  const page = m.page;

  await page.goto('/me/sessions');
  const row = page.getByTestId('session-row').first();
  await expect(row).toContainText('2시간 10분');
  expect((await row.getByRole('link').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await widerThanDevice(page)).toBe(false);
  await page.screenshot({ path: 'test-results/play-sessions-mobile.png', animations: 'disabled' });

  await row.getByRole('link').tap();
  await expect(page.getByTestId('session-net')).toHaveText(signed(net));
  const chart = page.getByTestId('session-curve-chart');
  await chart.scrollIntoViewIfNeeded();
  const box = (await chart.boundingBox())!;
  await page.touchscreen.tap(box.x + (31 / LONG_HANDS) * box.width, box.y + box.height / 2);
  const at = page.getByTestId('session-curve-at');
  await expect(at).toContainText(signed(running[30]!));
  await expect(at).toContainText(signed(420));
  expect((await page.getByTestId('session-curve-pick').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await widerThanDevice(page)).toBe(false);
  // Lines of the hand list break between words, not inside "스몰 블라인드".
  const broken = await page.getByTestId('session-swings').evaluate((ul) => {
    const words: string[] = [];
    const walk = document.createTreeWalker(ul, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode())
      for (const m of (n.textContent ?? '').matchAll(/\S+/g)) {
        const r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        if (r.getClientRects().length > 1) words.push(m[0]);
      }
    return words;
  });
  expect(broken).toEqual([]);
  await page.screenshot({ path: 'test-results/play-session-mobile.png', fullPage: true, animations: 'disabled' });

  await page.setViewportSize({ width: 360, height: 800 });
  expect(await widerThanDevice(page)).toBe(false);

  // The account's language, as another device would set it.
  expect(await page.evaluate(async () => (await fetch('/api/auth/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"locale":"en"}' })).status)).toBe(200);
  await page.goto(`/me/sessions/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Session report');
  await expect(page.getByTestId('session-report')).toContainText('2h 10m');
  expect(await widerThanDevice(page)).toBe(false);
  await page.screenshot({ path: 'test-results/play-session-mobile-en.png', fullPage: true, animations: 'disabled' });
});
