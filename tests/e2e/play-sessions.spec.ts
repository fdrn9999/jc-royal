import { expect } from '@playwright/test';
import { idOf } from './hand-review-seed';
import { playOneHand, signUp, sitWith, test } from './helpers';
import { LONG_HANDS, seedSessions, SHORT_SESSIONS, signed } from './play-sessions-seed';

test('a hand played → My Page → my sessions → the report → the hand → back; nobody else can open it', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  await sitWith(a.page, 'e2e-sess', 500);
  await sitWith(b.page, 'e2e-sess', 500);
  await playOneHand(a.page, b.page);

  const page = a.page;
  await page.goto('/me?tab=history');
  await page.getByTestId('me-play-sessions').click();
  await expect(page).toHaveURL('/me/sessions');
  const row = page.getByTestId('session-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('E2E Sessions');
  await expect(row).toContainText('1핸드');
  await expect(row).toContainText('빅블라인드 10');
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/\/me\/sessions\/[^/]+$/);

  // The money of the seat and the recorded hand say the same.
  const net = (await page.getByTestId('session-net').textContent())!;
  await expect(page.getByTestId('session-report')).toContainText('500');
  await expect(page.getByTestId('session-unrecorded')).toHaveCount(0);
  await expect(page.getByTestId('session-wtsd')).toContainText('100%');
  await expect(page.getByTestId('session-curve-at')).toContainText(net);
  const swing = page.getByTestId('session-swings').getByRole('link');
  await expect(swing).toHaveCount(net === '0' ? 0 : 1);

  const report = page.url();
  if (net !== '0') {
    await expect(swing).toContainText(net);
    await swing.click();
    await expect(page).toHaveURL(/\/me\/hands\//);
    await page.getByRole('link', { name: '← 세션 리포트' }).click();
    await expect(page).toHaveURL(report);
    await expect(page.getByTestId('session-net')).toHaveText(net);
  }

  await b.page.goto(report);
  await expect(b.page.getByText('이 세션을 찾을 수 없습니다', { exact: false })).toBeVisible();
  await expect(b.page.getByTestId('session-report')).toHaveCount(0);
});

test('the running result is read with the mouse and the keyboard; the list comes back as long as it was, at its place', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const { id, running, net } = seedSessions(await idOf(a.page), await idOf(b.page));
  const page = a.page;
  await page.goto(`/me/sessions/${id}`);
  await expect(page.getByTestId('session-net')).toHaveText(signed(net));
  const at = page.getByTestId('session-curve-at');
  const pick = page.getByTestId('session-curve-pick');
  await expect(at).toContainText(signed(net));

  // The hand under the pointer: the fraction of the width is the fraction of the hands.
  const chart = (await page.getByTestId('session-curve-chart').boundingBox())!;
  await page.mouse.move(chart.x + (18 / LONG_HANDS) * chart.width, chart.y + 20);
  await expect(at).toContainText(signed(running[17]!));
  await expect(at).toContainText(signed(-310));
  await expect(pick).toHaveValue('18');
  await pick.focus();
  await page.keyboard.press('ArrowRight');
  await expect(at).toContainText(signed(running[18]!));
  await page.keyboard.press('Home');
  await expect(pick).toHaveValue('0');
  await page.keyboard.press('End');
  await expect(at).toContainText(signed(net));
  // The dot on the last hand is drawn whole, and the slider's focus ring (2 px, 2 px away) stays off the words below.
  await expect.soft(page.getByTestId('session-curve-chart')).toHaveCSS('overflow', 'visible');
  const slider = (await pick.boundingBox())!;
  expect((await at.boundingBox())!.y - (slider.y + slider.height)).toBeGreaterThan(4);
  await page.screenshot({ path: 'test-results/play-session.png', fullPage: true, animations: 'disabled' });

  await page.goto('/me/sessions');
  const rows = page.getByTestId('session-row');
  await expect(rows).toHaveCount(20);
  await page.getByTestId('sessions-more').click();
  await expect(rows).toHaveCount(SHORT_SESSIONS + 1);
  await expect(page.getByTestId('sessions-more')).toHaveCount(0);
  await rows.last().scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => Math.round(window.scrollY));
  expect(y).toBeGreaterThan(0);
  await rows.last().getByRole('link').click();
  await expect(page.getByTestId('session-report')).toContainText('기록된 핸드가 없습니다');
  await page.goBack();
  await expect(rows).toHaveCount(SHORT_SESSIONS + 1);
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(y);

  // The report's own link leads back to that same list, too.
  await rows.last().getByRole('link').click();
  await expect(page.getByTestId('session-report')).toBeVisible();
  await page.getByRole('link', { name: '← 플레이 세션' }).click();
  await expect(rows).toHaveCount(SHORT_SESSIONS + 1);
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(y);
});

test('a list longer than one answer of the server (100) comes back whole, too', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  seedSessions(await idOf(a.page), await idOf(b.page), 125);
  const { page } = a;
  await page.goto('/me/sessions');
  const rows = page.getByTestId('session-row');
  await expect(rows).toHaveCount(20);
  for (const n of [40, 60, 80, 100, 120, 126]) {
    await page.getByTestId('sessions-more').click();
    await expect(rows).toHaveCount(n);
  }
  await expect(page.getByTestId('sessions-more')).toHaveCount(0);
  await rows.last().scrollIntoViewIfNeeded();
  const last = await rows.last().getByRole('link').getAttribute('href');
  const y = await page.evaluate(() => Math.round(window.scrollY));
  await rows.last().getByRole('link').click();
  await expect(page.getByTestId('session-report')).toBeVisible();
  await page.goBack();
  await expect(rows).toHaveCount(126);
  await expect(page.getByTestId('sessions-more')).toHaveCount(0);
  await expect(rows.last().getByRole('link')).toHaveAttribute('href', last!);
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(y);
});

test('a report asked for again does not appear at another session the member went to meanwhile', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const { id, net } = seedSessions(await idOf(a.page), await idOf(b.page));
  const page = a.page;
  const shown = page.getByTestId('session-net');
  let asked = 0;
  let answer!: () => void;
  const held = new Promise<void>((r) => (answer = r));
  await page.route(`**/api/me/play-sessions/${id}`, async (route) => {
    if (++asked === 1) return route.fulfill({ status: 503, json: { error: { code: 'internal', message: 'e2e' } } });
    await held;
    // Given up by the page meanwhile: nobody to answer.
    await route.continue().catch(() => {});
  });

  // A session without a hand, the list, and the long session: its report fails, and is asked for again.
  await page.goto(`/me/sessions/${id.replace(/long$/, 's0')}`);
  await expect(shown).toHaveText('0');
  await page.getByRole('link', { name: /^← / }).click();
  await page.getByTestId('session-row').first().click();
  await page.getByRole('button', { name: '다시 시도' }).click();
  await expect.poll(() => asked).toBe(2);
  const over = new Promise<void>((r) => {
    for (const e of ['requestfinished', 'requestfailed'] as const) page.on(e as 'requestfinished', (q) => void (q.url().endsWith(id) && r()));
  });

  // The browser's list of visited pages leads from one session straight to the other.
  await page.evaluate(() => window.history.go(-2));
  await expect(shown).toHaveText('0');
  answer();
  await over;
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/-s0$/);
  await expect(shown).toHaveText('0');
  expect(signed(net)).not.toBe('0');
});

test('nothing of a member stays on the page once another one is signed in in this browser', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const { id } = seedSessions(await idOf(a.page), await idOf(b.page));
  const page = a.page;
  const cookies = { a: await page.context().cookies(), b: await b.page.context().cookies() };
  // As another tab would sign in: this one hears of it when it is looked at again. The answer to a look of the member
  // before renews their cookie, and one still on its way would sign them in again: so it is done until it holds.
  const becomes = (who: 'a' | 'b', seen: () => Promise<void>) =>
    expect(async () => {
      await page.context().addCookies(cookies[who]);
      await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
      await seen();
    }).toPass({ timeout: 30_000 });

  await page.goto('/me/sessions');
  await expect(page.getByTestId('session-row')).toHaveCount(20);
  await becomes('b', () => expect(page.getByText('아직 캐시 테이블에 앉은 기록이 없습니다')).toBeVisible({ timeout: 3_000 }));
  await expect(page.getByTestId('session-row')).toHaveCount(0);

  await page.goto('about:blank');
  await page.context().addCookies(cookies.a);
  await page.goto(`/me/sessions/${id}`);
  await expect(page.getByTestId('session-report')).toBeVisible();
  await becomes('b', () => expect(page.getByTestId('session-report')).toHaveCount(0, { timeout: 3_000 }));
});
