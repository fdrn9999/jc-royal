import { expect, type Locator, type Page } from '@playwright/test';
import { signUp, test } from './helpers';

/** The option has the focus and is the one its group has chosen. */
async function chosen(option: Locator) {
  await expect(option).toBeFocused();
  await expect(option).toHaveAttribute('aria-checked', 'true');
}

/** The options the Tab key stops at on its way once round the open dialog, from its close button. */
async function radioStops(page: Page, key: 'Tab' | 'Shift+Tab') {
  const close = page.getByRole('dialog').getByRole('button', { name: /^(닫기|close)$/i }).first();
  await close.focus();
  const ids: string[] = [];
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press(key);
    if (await close.evaluate((el) => el === document.activeElement)) return ids;
    const id = await page.evaluate(() => {
      const el = document.activeElement!;
      return el.getAttribute('role') === 'radio' ? el.getAttribute('data-testid') : null;
    });
    if (id) ids.push(id);
  }
  throw new Error('Tab did not come round to the close button');
}

test('radio groups in the room dialog: one Tab stop each, the arrows move, choose and go round the ends', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.getByTestId('room-create-open-wide').click();
  const groups = ['room-seats-6', 'room-bb-20', 'room-bgm-black-table-rhythm'];
  expect.soft(await radioStops(page, 'Tab')).toEqual(groups);
  expect.soft(await radioStops(page, 'Shift+Tab')).toEqual([...groups].reverse());

  const seats = (n: number) => page.getByTestId(`room-seats-${n}`);
  await seats(6).focus();
  await page.keyboard.press('ArrowRight');
  await chosen(seats(9));
  await expect(seats(6)).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('ArrowRight');
  await chosen(seats(2));
  await page.keyboard.press('ArrowLeft');
  await chosen(seats(9));
  // With Alt the arrows are the browser's.
  await page.keyboard.press('Alt+ArrowDown');
  await chosen(seats(9));

  // The next Tab leaves the group for the chosen option of the next one, and back to the chosen one.
  await page.keyboard.press('Tab');
  await chosen(page.getByTestId('room-bb-20'));
  await page.keyboard.press('ArrowDown');
  await chosen(page.getByTestId('room-bb-50'));
  await page.keyboard.press('Shift+Tab');
  await chosen(seats(9));
});

test('my status: an arrow saves one step and keeps the focus; a held key and the ends save nothing more', async ({ browser }) => {
  const { page } = await signUp(browser);
  const saved: string[] = [];
  let gate = Promise.resolve();
  await page.route('**/api/me/presence', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    saved.push((route.request().postDataJSON() as { mode: string }).mode);
    await gate;
    return route.continue();
  });
  await page.getByTestId('settings-open').click();
  const dialog = page.getByRole('dialog');
  const mode = (m: 'auto' | 'away' | 'invisible') => dialog.getByTestId(`presence-mode-${m}`);
  await expect(mode('auto')).toBeEnabled();
  await mode('auto').focus();

  // Held down, also past the end of the save, the key takes one step.
  const scrolled = () => mode('auto').evaluate((el) => el.closest('.overflow-auto')!.scrollTop);
  const top = await scrolled();
  await page.keyboard.down('ArrowDown');
  await chosen(mode('away'));
  for (let i = 0; i < 5; i++) await page.keyboard.down('ArrowDown');
  await page.keyboard.up('ArrowDown');
  await chosen(mode('away'));

  // While a step is being saved its option keeps the focus, and no other step is taken.
  let release = () => {};
  gate = new Promise((resolve) => (release = resolve));
  await page.keyboard.press('ArrowDown');
  await expect(mode('invisible')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(mode('invisible')).toBeFocused();
  await expect(mode('away')).toHaveAttribute('aria-checked', 'true');
  release();
  await chosen(mode('invisible'));
  await expect(mode('invisible')).not.toHaveAttribute('aria-disabled');
  expect(await scrolled()).toBe(top);

  // The ends hold: one step never goes from invisible to online or back.
  await page.keyboard.press('ArrowDown');
  await chosen(mode('invisible'));
  for (const m of ['away', 'auto'] as const) {
    await page.keyboard.press('ArrowUp');
    await chosen(mode(m));
  }
  await page.keyboard.press('ArrowUp');
  await chosen(mode('auto'));
  await page.keyboard.press('ArrowDown');
  await chosen(mode('away'));
  expect(saved).toEqual(['away', 'invisible', 'away', 'auto', 'away']);
});

test('settings and automatic chips: the arrows choose there too', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-unit-chips').focus();
  await page.keyboard.press('ArrowRight');
  await chosen(page.getByTestId('settings-unit-bb'));
  await page.keyboard.press('ArrowRight');
  await chosen(page.getByTestId('settings-unit-chips'));
  await page.getByTestId('settings-showdown-cinematic').focus();
  await page.keyboard.press('ArrowLeft');
  await chosen(page.getByTestId('settings-showdown-fast'));
  expect(await radioStops(page, 'Tab')).toEqual(['presence-mode-auto', 'settings-showdown-fast', 'settings-unit-chips']);

  await page.goto('/table/e2e-rookie?sit=1');
  const auto = page.getByRole('dialog').getByTestId('buyin-autobuy');
  await auto.getByTestId('autobuy-mode-off').focus();
  await page.keyboard.press('ArrowDown');
  await chosen(auto.getByTestId('autobuy-mode-rebuy'));
  await expect(auto.getByTestId('rebuy-range')).toBeVisible();
  await auto.getByTestId('rebuy-times-1').focus();
  await page.keyboard.press('ArrowRight');
  await chosen(auto.getByTestId('rebuy-times-2'));
  expect(await radioStops(page, 'Tab')).toEqual(['autobuy-mode-rebuy', 'rebuy-times-2']);
});

test('my statistics and the friend list: a step keeps the focus, and a held key reads one period, not all of them', async ({ browser }) => {
  const { page } = await signUp(browser);
  const read: string[] = [];
  page.on('request', (r) => {
    const days = /\/api\/me\/stats\?days=(\d+)/.exec(r.url())?.[1];
    if (days) read.push(days);
  });
  await page.goto('/me?tab=history');
  await page.getByTestId('stats-days-all').focus();
  for (let i = 0; i < 4; i++) await page.keyboard.down('ArrowLeft');
  await page.keyboard.up('ArrowLeft');
  await expect(page.getByTestId('stats')).toHaveAttribute('data-days', '90');
  await chosen(page.getByTestId('stats-days-90'));
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('stats')).toHaveAttribute('data-days', '30');
  await chosen(page.getByTestId('stats-days-30'));
  expect(read).toEqual(['90', '30']);

  const me = await page.evaluate(async () => ((await (await fetch('/api/auth/me')).json()) as { id: string }).id);
  for (let i = 0; i < 2; i++) {
    const friend = await signUp(browser);
    const id = await friend.page.evaluate(async (userId) => {
      await fetch('/api/friends/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId }) });
      return ((await (await fetch('/api/auth/me')).json()) as { id: string }).id;
    }, me);
    await page.evaluate((from) => fetch(`/api/friends/${from}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.status), id);
  }
  await page.goto('/friends');
  await page.getByTestId('friend-sort-presence').focus();
  await page.keyboard.press('ArrowRight');
  await chosen(page.getByTestId('friend-sort-recent'));
  await expect(page.getByTestId('friend-item')).toHaveCount(2);
});
