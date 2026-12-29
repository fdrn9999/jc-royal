import { expect, type Page } from '@playwright/test';
import { idOf, seedHands } from './hand-review-seed';
import { signUp, test } from './helpers';

const question = (page: Page, kind: string) => page.locator(`[data-testid="gto-mine-question"][data-kind="${kind}"]`);
const answer = (page: Page, kind: string, percent: number) => question(page, kind).locator(`[data-choice="${percent}"]`).click();

test('my own hand, decided again: only what was visible then, sums marked, the choice never marked; a wrong answer waits in the list until it is right', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const hands = seedHands(await idOf(a.page), await idOf(b.page), true);
  const page = a.page;

  await page.goto(`/me/hands/${hands.A}`);
  await page.getByTestId('hand-practise').click();
  await expect(page).toHaveURL(`/academy/gto/mine/${encodeURIComponent(hands.A)}`);

  // Pre-flop: 15 in the pot, 5 to call. No board yet, and nothing about how the hand went on.
  const spot = page.getByTestId('gto-mine-spot');
  await expect(spot).toContainText('결정 1 · 프리플랍');
  await expect(page.getByTestId('gto-mine-pot')).toHaveText('15');
  await expect(spot).not.toContainText('보드');
  await expect(page.getByTestId('gto-mine-choice')).toHaveCount(0);
  await expect(question(page, 'price').locator('[data-choice]')).toHaveCount(4);
  await answer(page, 'price', 25);
  await expect(page.getByTestId('gto-mine-feedback')).toContainText('정답입니다');
  const choice = page.getByTestId('gto-mine-choice');
  await choice.locator('[data-choose="fold"]').click();
  await expect(page.getByTestId('gto-mine-did')).toContainText('콜 5');
  await expect(choice).not.toContainText(/정답|오답|틀/);

  // Flop: 20 bet into 20, so 40 in the pot and 20 to call. One question at a time.
  await page.getByTestId('gto-mine-next').click();
  await expect(spot).toContainText('결정 2 · 플랍');
  await expect(spot).toContainText('보드');
  await expect(page.getByTestId('gto-mine-pot')).toHaveText('40');
  await expect(page.getByTestId('gto-mine-question')).toHaveCount(1);
  const first = await page.getByTestId('gto-mine-question').getAttribute('data-kind');
  const sums = first === 'price' ? (['price', 'size'] as const) : (['size', 'price'] as const);
  for (const kind of sums) {
    if (kind === 'price') await answer(page, 'price', 33);
    else await question(page, 'size').locator('[data-choice]:not([data-choice="100"])').first().click();
  }
  await expect(question(page, 'size')).toContainText('다시 볼 문제입니다');
  await expect(question(page, 'size')).toContainText('20 ÷ 20 ≈ 100%');

  // Turn: 40 bet into 60. The page can be left open by address: it opens at this decision.
  await page.getByTestId('gto-mine-next').click();
  await expect(spot).toContainText('결정 3 · 턴');
  for (const kind of sums) await answer(page, kind, kind === 'price' ? 29 : 67);
  await page.getByTestId('gto-mine-next').click();
  const end = page.getByTestId('gto-mine-end');
  await expect(end).toContainText('5문제 중 4문제를 맞혔습니다');
  await expect(end.locator('[data-own]')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/gto-mine-end.png', fullPage: true, animations: 'disabled' });

  // Every step so far replaced the address, so one step back is the hand it was opened from.
  await expect(page.getByRole('link', { name: '← 핸드로 돌아가기' })).toBeVisible();
  await page.getByRole('link', { name: '← 핸드로 돌아가기' }).click();
  await expect(page).toHaveURL(`/me/hands/${encodeURIComponent(hands.A)}`);

  // From the hand's practice to the list: the way back is no longer the hand.
  await page.getByTestId('hand-practise').click();
  await page.getByRole('link', { name: '다른 핸드 고르기' }).click();
  await expect(page).toHaveURL('/academy/gto/mine');
  await expect(page.getByRole('link', { name: '← 핸드로 돌아가기' })).toHaveCount(0);

  const list = page.getByTestId('gto-mine-hands');
  await expect(list.locator('[data-hand]')).toHaveCount(4);
  await expect(list).not.toContainText(/[+−-]\d/); // no results before the hand is decided
  const wrong = page.getByTestId('gto-mine-wrong').locator('[data-own]');
  await expect(wrong).toHaveCount(1);
  await expect(page.getByTestId('gto-mine-record').locator('[data-kind="size"]')).toContainText('2번 중 1번 정답');
  await page.screenshot({ path: 'test-results/gto-mine.png', fullPage: true, animations: 'disabled' });

  // The answers are kept with the account, not with this page.
  await page.reload();
  await expect(wrong).toHaveCount(1);
  await wrong.click();
  await expect(spot).toContainText('결정 2 · 플랍');
  if (first === 'price') await answer(page, 'price', 33);
  await answer(page, 'size', 100);
  await expect(question(page, 'size')).toContainText('정답입니다');
  await page.screenshot({ path: 'test-results/gto-mine-hand.png', fullPage: true, animations: 'disabled' });
  await page.getByTestId('gto-tab-mine').click();
  await expect(page.getByTestId('gto-mine-record')).toBeVisible();
  await expect(page.getByTestId('gto-mine-wrong')).toHaveCount(0);

  // A hand whose record holds no action of mine offers nothing to decide, here or on its own page.
  await page.goto(`/academy/gto/mine/${hands.B}`);
  await expect(page.getByTestId('gto-mine-none')).toBeVisible();
  await page.goto(`/me/hands/${hands.B}`);
  await expect(page.getByTestId('replay-index')).toBeVisible();
  await expect(page.getByTestId('hand-practise')).toHaveCount(0);
});

test('own hands: nobody else can open one, and without hands the page says how to get some', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const c = await signUp(browser);
  const hands = seedHands(await idOf(a.page), await idOf(b.page), true);
  await c.page.goto(`/academy/gto/mine/${hands.A}`);
  await expect(c.page.getByTestId('gto-mine-gone')).toBeVisible();
  await c.page.goto('/academy/gto/mine');
  await expect(c.page.getByTestId('gto-mine-empty')).toBeVisible();
});

test('nothing of a member stays on these pages once another one is signed in in this browser', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const c = await signUp(browser);
  const hands = seedHands(await idOf(a.page), await idOf(b.page), true);
  const page = a.page;
  const cookies = { a: await page.context().cookies(), c: await c.page.context().cookies() };
  // As another tab would sign in: this one hears of it when it is looked at again. The answer to a look of the member
  // before renews their cookie, and one still on its way would sign them in again: so it is done until it holds.
  const nowC = (seen: () => Promise<void>) =>
    expect(async () => {
      await page.context().addCookies(cookies.c);
      await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
      await seen();
    }).toPass({ timeout: 30_000 });

  await page.goto('/academy/gto/mine');
  await expect(page.getByTestId('gto-mine-hands')).toBeVisible();
  await nowC(() => expect(page.getByTestId('gto-mine-empty')).toBeVisible({ timeout: 3_000 }));
  await expect(page.getByTestId('gto-mine-hands')).toHaveCount(0);

  // An open hand: its cards, and answers that would count for the member who is signed in now.
  await page.goto('about:blank');
  await page.context().addCookies(cookies.a);
  await page.goto(`/academy/gto/mine/${hands.A}`);
  await expect(page.getByTestId('gto-mine-spot')).toBeVisible();
  await nowC(() => expect(page.getByTestId('gto-mine-gone')).toBeVisible({ timeout: 3_000 }));
  await expect(page.getByTestId('gto-mine-spot')).toHaveCount(0);
});
