import { expect } from '@playwright/test';
import { signUp, test } from './helpers';

/** The settings dialog's code (with the table's panels), loaded on demand (components/AppShell.tsx). */
const SETTINGS_CODE = /\/assets\/Panels-[^/]+\.js$/;

test('설정 코드: 첫 화면 뒤에 받고, 받는 동안 연 설정은 불러오는 중으로 떠서 닫을 수 있으며, 다 받으면 그 자리에서 설정이 된다', async ({ browser }) => {
  const { page } = await signUp(browser);
  const slow = await page.context().newPage();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await slow.route(SETTINGS_CODE, async (route) => {
    await held;
    await route.continue();
  });
  const asked = slow.waitForRequest(SETTINGS_CODE, { timeout: 15_000 });
  await slow.goto('/');
  // The lobby is up and in use without it.
  await expect(slow.getByTestId('balance')).toBeVisible();
  await asked;

  const gear = slow.getByTestId('settings-open');
  const dialog = slow.getByRole('dialog');
  await gear.click();
  await expect(dialog).toContainText('설정');
  await expect(dialog.getByRole('progressbar', { name: '불러오는 중…' })).toBeVisible();
  // Closed while it waits, and the focus is back on the button.
  await slow.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(gear).toBeFocused();

  await gear.click();
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog.getByTestId('settings-logout')).toBeVisible();
  await expect(dialog).toHaveCount(1);
  // The keyboard is in the settings, not left on the page behind them; closing hands it back to the button.
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await slow.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(gear).toBeFocused();
});

test('설정 코드를 받지 못하면 로비는 그대로이고, 설정을 열 때 그렇다고 알리며, 다시 시도하면 설정이 열린다', async ({ browser }) => {
  const { page } = await signUp(browser);
  const lost = await page.context().newPage();
  let down = true;
  await lost.route(SETTINGS_CODE, (route) => (down ? route.abort() : route.continue()));
  let loads = 0;
  lost.on('load', () => loads++);
  const failed = lost.waitForEvent('requestfailed', { predicate: (r) => SETTINGS_CODE.test(r.url()), timeout: 15_000 });
  await lost.goto('/');
  await failed;
  await expect(lost.getByTestId('balance')).toBeVisible();
  await expect(lost.getByRole('dialog')).toHaveCount(0);
  expect(loads).toBe(1);

  await lost.getByTestId('settings-open').click();
  await expect(lost.getByTestId('settings-failed')).toContainText('불러오지 못했습니다');
  down = false;
  await lost.getByTestId('settings-failed-retry').click();
  await expect.poll(() => loads).toBe(2);
  await lost.getByTestId('settings-open').click();
  await expect(lost.getByTestId('settings-logout')).toBeVisible();
});

test('설정은 처음 그려질 때부터 모든 부분이 있어, 로그아웃 단추가 누르려는 순간 아래로 밀리지 않는다', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/');
  await expect(page.getByTestId('settings-open')).toBeVisible();
  // Asked in the very commit that draws the button, before anything drawn later can join it.
  const withInstall = page.evaluate(
    () =>
      new Promise<boolean>((done) => {
        const has = (id: string) => document.querySelector(`[data-testid="${id}"]`) !== null;
        const seen = new MutationObserver(() => {
          if (!has('settings-logout')) return;
          seen.disconnect();
          done(has('settings-install'));
        });
        seen.observe(document.body, { childList: true, subtree: true });
      }),
  );
  await page.getByTestId('settings-open').click();
  expect(await withInstall).toBe(true);
});
