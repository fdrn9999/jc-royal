import { expect } from '@playwright/test';
import { signUp, test, widerThanDevice } from './helpers';
import { build } from './replay-hands';

/** Six-handed, 100 BB each, folded to the viewer on the button: an example range exists for that seat. */
const HAND = build(
  'e2e-gto-mine',
  6,
  0,
  ['Js', '8d', '3c', 'Qh', '2s'],
  [
    { seat: 0, name: 'WWWWWWWWWWWWWWWW', stack: 10_000, cards: ['Ah', '5h'] },
    { seat: 1, name: '가나다라마바사아자차카타파하거너', stack: 10_000 },
    { seat: 2, name: 'MMMMMMMMMMMMMMMM', stack: 10_000 },
    { seat: 3, name: 'JC봇_Hard_00003', bot: true, stack: 10_000 },
    { seat: 4, name: 'abcdefghijklmnop', stack: 10_000 },
    { seat: 5, name: 'ZZZZZZZZZZZZZZZZ', stack: 10_000 },
  ],
  [
    [1, 'preflop', 'post-sb', 50],
    [2, 'preflop', 'post-bb', 100],
    [3, 'preflop', 'fold', 0],
    [4, 'preflop', 'fold', 0],
    [5, 'preflop', 'fold', 0],
    [0, 'preflop', 'raise', 250],
    [1, 'preflop', 'fold', 0],
    [2, 'preflop', 'call', 150],
    [2, 'flop', 'bet', 300],
    [0, 'flop', 'call', 300],
    [2, 'turn', 'check', 0],
    [0, 'turn', 'bet', 600],
    [2, 'turn', 'fold', 0],
  ],
  [{ amount: 1750, eligible: [0], winners: [[0, 1750]] }],
);

test('mobile: my own hand decided again fits a phone in Korean and English, with the example range and every target a finger wide', async ({ browser }) => {
  const { page } = await signUp(browser, { mobile: true });
  await page.route(`**/api/me/hands/${HAND.id}`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(HAND) }));
  /** Buttons and links of the practice lower than 44 px, by their words. */
  const small = () =>
    page
      .getByTestId('gto-mine-hand')
      .locator('button:enabled:visible, a:visible')
      .evaluateAll((all) => all.filter((x) => x.getBoundingClientRect().height < 44).map((x) => x.textContent));

  await page.goto(`/academy/gto/mine/${HAND.id}`);
  const open = page.locator('[data-testid="gto-mine-question"][data-kind="open"]');
  await expect(open).toContainText('BTN의 A5s');
  expect(await small()).toEqual([]);
  await open.locator('[data-choice="in"]').click();
  await expect(page.getByTestId('gto-mine-feedback')).toContainText('정답입니다');
  await expect(page.getByTestId('gto-mine-range')).toBeVisible();
  await expect(page.getByTestId('gto-mine-feedback')).toContainText('솔버 결과가 아닙니다');
  expect(await widerThanDevice(page)).toBe(false);
  await page.screenshot({ path: 'test-results/gto-mine-mobile.png', fullPage: true, animations: 'disabled' });

  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await widerThanDevice(page), `${width}px`).toBe(false);
  }

  await page.getByTestId('gto-mine-choice').locator('[data-choose="raise"]').click();
  await expect(page.getByTestId('gto-mine-did')).toContainText('그때와 같은 선택입니다');
  expect(await small()).toEqual([]);
  await page.getByTestId('gto-mine-next').click();
  await expect(page.getByTestId('gto-mine-spot')).toContainText('결정 2 · 플랍');
  // The next decision starts at its top, clear of the header.
  await expect(page.getByTestId('gto-mine-spot')).toBeInViewport();

  // The account's language, as another device would set it.
  expect(await page.evaluate(async () => (await fetch('/api/auth/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"locale":"en"}' })).status)).toBe(200);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await expect(page.getByTestId('gto-mine-spot')).toContainText('Decision 2 · Flop');
  await expect(page.getByTestId('gto-tab-mine')).toHaveText('My hands');
  expect(await widerThanDevice(page)).toBe(false);
  expect(await small()).toEqual([]);
  await page.screenshot({ path: 'test-results/gto-mine-mobile-en.png', fullPage: true, animations: 'disabled' });
});
