import { expect, type Page } from '@playwright/test';
import { sql } from './analytics-helpers';
import { idOf, seedHands } from './hand-review-seed';
import { PASSWORD, signUp, test } from './helpers';
import { hold, settle, tapPush } from './stale-helpers';

const HOUR = 3_600_000;

/** `n` finished heads-up hands of `hero` on a closed table, every fifth one from the big blind, the rest on the button. */
function seedMany(hero: string, villain: string, n: number) {
  const key = `e2e-hr-${hero.slice(0, 8)}`;
  const now = Date.now();
  const hands = Array.from({ length: n }, (_, i) => ({ id: `${key}-${String(i).padStart(2, '0')}`, at: now - (i + 1) * HOUR, pos: i % 5 === 4 ? 'BB' : 'BTN', net: i % 2 ? 20 : -10 }));
  const player = (h: string, user: string, seat: number, pos: string, net: number, at: number) =>
    `('${h}', '${user}', ${seat}, '["Ah","5d"]', 1000, ${1000 + net}, ${net}, ${net > 0 ? 40 : 0}, NULL, NULL, NULL, 0, ${at}, '${pos}', 0, 0, 0, ${net > 0 ? 40 : 0})`;
  sql(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status, room_type) VALUES ('${key}', 'E2E Hand Return', 2, 5, 10, 100, 1000, 'closed', 'official');`);
  // In parts: the statement goes on the command line, which Windows ends at 32,767 characters.
  for (let from = 0; from < n; from += 50) {
    const part = hands.slice(from, from + 50);
    sql(
      `INSERT INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log) VALUES ` +
        part.map((h, i) => `('${h.id}', '${key}', ${from + i + 1}, ${h.at - 60_000}, ${h.at}, '["2c","3d","4h","5s","6c"]', 40, 'e2e', '{"actions":[]}')`).join(', ') +
        ';' +
        `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, rank_class, rank_value, best_five, went_to_showdown, ended_at, position, vpip, pfr, saw_flop, pot_won) VALUES ` +
        part.flatMap((h) => [player(h.id, hero, 0, h.pos, h.net, h.at), player(h.id, villain, 1, h.pos === 'BB' ? 'BTN' : 'BB', -h.net, h.at)]).join(', ') +
        ';',
    );
  }
  return hands;
}

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

test('hand list → a hand → back: the same filter, as many hands as were loaded, and the same place; the hand opens at its top', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const hands = seedMany(await idOf(a.page), await idOf(b.page), 30);
  const btn = hands.filter((h) => h.pos === 'BTN');
  const page = a.page;
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.goto('/me/hands');
  await page.getByTestId('hands-position').selectOption('BTN');
  await expect(page).toHaveURL('/me/hands?position=BTN');
  const rows = page.getByTestId('hand-row');
  await expect(rows).toHaveCount(20);
  await page.getByTestId('hands-more').click();
  await expect(rows).toHaveCount(btn.length);

  // Well down the list: the 22nd hand.
  const pick = btn[21]!;
  const row = page.locator(`[data-testid=hand-row][data-hand="${pick.id}"]`);
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const y = await scrollY(page);
  expect(y).toBeGreaterThan(500);

  for (const way of ['link', 'browser'] as const) {
    await row.getByRole('link').click();
    await expect(page).toHaveURL(`/me/hands/${pick.id}`);
    // A new page opens at its top, not as far down as the list was.
    await expect.poll(() => scrollY(page)).toBe(0);
    const back = page.getByTestId('hand-back');
    await expect(back).toHaveText('← 내 핸드 기록');
    if (way === 'link') await back.click();
    else await page.goBack();
    await expect(page).toHaveURL('/me/hands?position=BTN');
    await expect(page.getByTestId('hands-position')).toHaveValue('BTN');
    await expect(rows).toHaveCount(btn.length);
    await expect.poll(() => scrollY(page)).toBe(y);
    await expect(row).toBeInViewport();
  }

  // From My Page's play history, the hand goes back to it.
  await page.goto('/me?tab=history');
  await page.getByTestId('hand-row').first().getByRole('link').click();
  await expect(page.getByTestId('hand-back')).toHaveText('← 마이페이지');
  await page.getByTestId('hand-back').click();
  await expect(page).toHaveURL('/me?tab=history');
  await expect(page.getByTestId('me-tab-history')).toHaveAttribute('aria-selected', 'true');

  // Opened directly (a shared address), back goes to My Page's play history.
  await page.goto(`/me/hands/${pick.id}`);
  await expect(page.getByTestId('hand-back')).toHaveAttribute('href', '/me?tab=history');
});

test('a hand list longer than one answer of the server (100) comes back whole, too', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const hands = seedMany(await idOf(a.page), await idOf(b.page), 125);
  const page = a.page;
  await page.goto('/me/hands');
  const rows = page.getByTestId('hand-row');
  for (let n = 20; n < hands.length; n += 20) {
    await expect(rows).toHaveCount(n);
    await page.getByTestId('hands-more').click();
  }
  await expect(rows).toHaveCount(hands.length);
  await expect(page.getByTestId('hands-more')).toHaveCount(0);

  const row = page.locator(`[data-testid=hand-row][data-hand="${hands[119]!.id}"]`);
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const y = await scrollY(page);
  await row.getByRole('link').click();
  await expect(page).toHaveURL(`/me/hands/${hands[119]!.id}`);
  await page.getByTestId('hand-back').click();
  await expect(rows).toHaveCount(hands.length);
  await expect.poll(() => scrollY(page)).toBe(y);
  await expect(row).toBeInViewport();
  await expect(page.getByTestId('hands-more')).toHaveCount(0);
});

test('a hand → the lesson or practice it points to → back: the hand again; a lesson opened directly goes back to the Academy', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const ids = seedHands(await idOf(a.page), await idOf(b.page));
  const page = a.page;
  await page.goto(`/me/hands/${ids.A}`);
  const lessons = page.getByTestId('hand-lessons');

  await lessons.locator('[data-link=no-showdown]').click();
  await expect(page).toHaveURL('/academy/holdem?step=0');
  // Its steps keep where it was opened from.
  await page.getByTestId('lesson-next').click();
  await expect(page).toHaveURL('/academy/holdem?step=1');
  await expect(page.getByTestId('lesson-back')).toHaveText('← 핸드로 돌아가기');
  await page.getByTestId('lesson-back').click();
  await expect(page).toHaveURL(`/me/hands/${ids.A}`);

  await lessons.locator('[data-link=fold]').click();
  await expect(page).toHaveURL('/academy/practice/D');
  await expect(page.getByTestId('practice-back')).toHaveAttribute('aria-label', '핸드로 돌아가기');
  await page.getByTestId('practice-back').click();
  await expect(page).toHaveURL(`/me/hands/${ids.A}`);

  await page.goto('/academy/holdem');
  await expect(page.getByTestId('lesson-back')).toHaveText('← 아카데미');
  await expect(page.getByTestId('lesson-back')).toHaveAttribute('href', '/academy');
});

test('a hand → its pot-odds study topic → a step on → back: the hand again; free practice from a module’s end goes back to the module; opened directly, each goes to its own list', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const ids = seedHands(await idOf(a.page), await idOf(b.page));
  const page = a.page;
  await page.goto(`/me/hands/${ids.A}`);

  // The viewer called a flop bet in hand A.
  await page.getByTestId('hand-lessons').locator('[data-link=pot-odds]').click();
  await expect(page).toHaveURL('/academy/gto/math?step=0');
  const back = page.getByTestId('gto-back');
  await expect(back).toHaveText('← 핸드로 돌아가기');
  // Its steps keep where it was opened from.
  await page.getByTestId('gto-next').click();
  await expect(page).toHaveURL('/academy/gto/math?step=1');
  await expect(back).toHaveText('← 핸드로 돌아가기');
  await back.click();
  await expect(page).toHaveURL(`/me/hands/${ids.A}`);

  await page.goto('/academy/gto/math?step=3');
  await page.getByTestId('gto-finish').click();
  await page.getByTestId('gto-free-practice').click();
  await expect(page).toHaveURL('/academy/practice/free');
  await expect(page.getByTestId('free-back')).toHaveText('← 학습으로 돌아가기');
  await page.getByTestId('free-back').click();
  await expect(page).toHaveURL('/academy/gto/math?step=3');

  await page.goto('/academy/gto/math');
  await expect(back).toHaveText('← 아카데미');
  await expect(back).toHaveAttribute('href', '/academy');
  await page.goto('/academy/practice/free');
  await expect(page.getByTestId('free-back')).toHaveText('← 아카데미');
  await expect(page.getByTestId('free-back')).toHaveAttribute('href', '/academy/practice');
});

/** A member with 30 hands (24 on the button, 6 from the big blind) whose next page of the button's hands is asked for and held. */
async function buttonPageHeld(browser: Parameters<typeof signUp>[0]) {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const hands = seedMany(await idOf(a.page), await idOf(b.page), 30);
  const page = a.page;
  await page.goto('/me/hands?position=BTN');
  const rows = page.getByTestId('hand-row');
  await expect(rows).toHaveCount(20);
  const held = await hold(page, (r) => /[?&]before=/.test(r.url()) && r.url().includes('position=BTN'));
  await page.getByTestId('hands-more').click();
  await expect.poll(() => held.asked.length).toBe(1);
  return { page, hands, rows, held, shownIds: () => rows.evaluateAll((all) => all.map((x) => x.getAttribute('data-hand'))) };
}

test('hand list: a page asked for under one filter never joins the list of the next filter', async ({ browser }) => {
  const { page, hands, rows, held, shownIds } = await buttonPageHeld(browser);
  const bb = hands.filter((h) => h.pos === 'BB').map((h) => h.id);
  await page.getByTestId('hands-position').selectOption('BB');
  await expect(rows).toHaveCount(bb.length);
  held.release();
  await settle(page);
  expect(await shownIds()).toEqual(bb);
  await expect(page.getByTestId('hands-more')).toHaveCount(0);
});

test('hand list: a page that fails after the filter changed says nothing about the new list', async ({ browser }) => {
  const { page, rows, held } = await buttonPageHeld(browser);
  await page.getByTestId('hands-position').selectOption('BB');
  await expect(rows).toHaveCount(6);
  held.release(500);
  await settle(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(rows).toHaveCount(6);
});

test('hand list: a retry asked for under one filter never replaces the list of the next filter', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const bb = seedMany(await idOf(page), await idOf(b.page), 30).filter((h) => h.pos === 'BB').map((h) => h.id);
  const rows = page.getByTestId('hand-row');
  await page.route(/\/api\/me\/hands\?.*position=BTN/, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"down"}}' }), { times: 1 });
  await page.goto('/me/hands?position=BTN');
  await expect(page.getByTestId('hands-error')).toBeVisible();

  const held = await hold(page, (r) => /\/api\/me\/hands\?.*position=BTN/.test(r.url()));
  await page.getByTestId('hands-error').getByRole('button').click();
  await expect.poll(() => held.asked.length).toBe(1);
  await page.getByTestId('hands-position').selectOption('BB');
  await expect(rows).toHaveCount(bb.length);
  held.release();
  await settle(page);
  expect(await rows.evaluateAll((all) => all.map((x) => x.getAttribute('data-hand')))).toEqual(bb);
  await expect(page.getByTestId('hands-more')).toHaveCount(0);
});

test('hand list: "more" of the new filter works while the old one’s page is still out, and stays its own', async ({ browser }) => {
  const { page, hands, rows, held, shownIds } = await buttonPageHeld(browser);
  const more = page.getByTestId('hands-more');
  await page.getByTestId('hands-position').selectOption('');
  await expect(page.getByTestId('hands-list')).toBeVisible();
  await expect.poll(shownIds).toEqual(hands.slice(0, 20).map((h) => h.id));
  await expect(more).toBeEnabled();

  const next = await hold(page, (r) => /[?&]before=/.test(r.url()) && !r.url().includes('position='));
  await more.click();
  await expect.poll(() => next.asked.length).toBe(1);
  held.release();
  await settle(page);
  // Still waiting for its own page: the old one neither joined the list nor freed the button for a second request.
  await expect(more).toBeDisabled();
  await expect(rows).toHaveCount(20);
  next.release();
  await expect.poll(shownIds).toEqual(hands.map((h) => h.id));
  await expect(more).toHaveCount(0);
  expect(next.asked).toHaveLength(1);
});

test('hand page: from one hand to another in place, the first is gone at once', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const ids = seedHands(await idOf(a.page), await idOf(b.page));
  const page = a.page;
  const back = page.getByTestId('hand-back');
  await page.goto(`/me/hands/${ids.A}`);
  await expect(page.getByRole('heading', { name: '핸드 #1 기록' })).toBeVisible();

  const held = await hold(page, (r) => r.url().endsWith(`/api/me/hands/${ids.B}`));
  await tapPush(page, `/me/hands/${ids.B}`);
  await expect.poll(() => held.asked.length).toBe(1);
  await expect(page).toHaveURL(`/me/hands/${ids.B}`);
  await expect(back).toHaveCount(0);
  held.release();
  await expect(page.getByRole('heading', { name: '핸드 #2 기록' })).toBeVisible();
});

test('hand page: from a hand that is gone to one that is there in place, the second is shown', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const ids = seedHands(await idOf(a.page), await idOf(b.page));
  await a.page.goto('/me/hands/no-such-hand');
  await expect(a.page.getByText('페이지를 찾을 수 없습니다.')).toBeVisible();
  await tapPush(a.page, `/me/hands/${ids.A}`);
  await expect(a.page).toHaveURL(`/me/hands/${ids.A}`);
  await expect(a.page.getByRole('heading', { name: '핸드 #1 기록' })).toBeVisible();
});

test('a hand’s memo typed and not saved is still there after another page was opened; saved elsewhere meanwhile, both are shown; another member never meets it', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const hand = seedHands(await idOf(page), await idOf(b.page)).A;
  const memo = page.getByTestId('hand-memo');
  const status = page.getByTestId('hand-memo-status');
  const away = async () => {
    await page.getByTestId('hand-back').click();
    await expect(page).toHaveURL(/\/me(\?|$)/);
    await page.goBack();
    await expect(page).toHaveURL(`/me/hands/${hand}`);
  };

  await page.goto(`/me/hands/${hand}`);
  await memo.fill('나가기 전에 쓴 메모');
  await away();
  await expect(memo).toHaveValue('나가기 전에 쓴 메모');
  await expect(status).toHaveText('저장하지 않은 메모가 있습니다.');
  await page.getByTestId('hand-memo-save').click();
  await expect(status).toHaveText('저장되었습니다.');

  // Saved: nothing is kept over it.
  await away();
  await expect(memo).toHaveValue('나가기 전에 쓴 메모');
  await expect(page.getByTestId('hand-memo-save')).toBeDisabled();

  // Another window saves while this one is away with a draft: the draft does not go over it unseen.
  await memo.fill('이 창에서 쓰던 메모');
  await page.getByTestId('hand-back').click();
  await expect(page).toHaveURL(/\/me(\?|$)/);
  const other = await page.context().newPage();
  await other.goto(`/me/hands/${hand}`);
  await other.getByTestId('hand-memo').fill('다른 창에서 쓴 메모');
  await other.getByTestId('hand-memo-save').click();
  await expect(other.getByTestId('hand-memo-status')).toHaveText('저장되었습니다.');
  await other.close();
  await page.goBack();
  await expect(memo).toHaveValue('이 창에서 쓰던 메모');
  await expect(page.getByTestId('hand-memo-conflict')).toContainText('다른 창에서 쓴 메모');

  // Written back to what it was before both: still not what is saved now, so still unsaved.
  await memo.fill('나가기 전에 쓴 메모');
  await away();
  await expect(memo).toHaveValue('나가기 전에 쓴 메모');
  await expect(page.getByTestId('hand-memo-conflict')).toContainText('다른 창에서 쓴 메모');

  // The other player of the hand signs in in the same tab, without a reload: the memo is not theirs to see.
  await page.getByTestId('hand-back').click();
  await expect(page).toHaveURL(/\/me(\?|$)/);
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-logout').click();
  await page.getByLabel(/^(이메일|Email)$/).fill(b.email);
  await page.getByLabel(/^(비밀번호|Password)$/).fill(PASSWORD);
  await page.getByRole('button', { name: /^(로그인|Log in)$/ }).click();
  await expect(page).toHaveURL('/');
  await tapPush(page, `/me/hands/${hand}`);
  await expect(memo).toHaveValue('');
});

test('a hand’s memo: an answer that comes late to an earlier save does not take the draft written since', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const page = a.page;
  const hand = seedHands(await idOf(page), await idOf(b.page)).A;
  const memo = page.getByTestId('hand-memo');
  const save = page.getByTestId('hand-memo-save');
  const leave = async () => {
    await page.getByTestId('hand-back').click();
    await expect(page).toHaveURL(/\/me(\?|$)/);
    await expect(memo).toHaveCount(0);
  };
  const back = async () => {
    await page.goBack();
    await expect(page).toHaveURL(`/me/hands/${hand}`);
  };

  await page.goto(`/me/hands/${hand}`);
  const first = await hold(page, (r) => r.method() !== 'GET' && r.url().endsWith(`/me/hands/${hand}/note`) && r.postDataJSON().memo === '처음 메모');
  await memo.fill('처음 메모');
  await save.click();
  await expect.poll(() => first.asked.length).toBe(1);
  await leave();
  // Saved on the server; only its answer is still on the way.
  await expect.poll(() => page.evaluate(async (id) => (await fetch(`/api/me/hands/${id}`)).text(), hand)).toContain('처음 메모');

  await back();
  await expect(memo).toHaveValue('처음 메모');
  await memo.fill('바꾼 메모');
  await save.click();
  await expect(page.getByTestId('hand-memo-status')).toHaveText('저장되었습니다.');
  await memo.fill('처음 메모');
  await leave();
  first.release();
  await settle(page);
  await back();
  await expect(memo).toHaveValue('처음 메모');
  await expect(save).toBeEnabled();
});
