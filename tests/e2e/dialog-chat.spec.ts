import type { ChatMessage } from '@jc/types';
import { expect, type Page, type WebSocketRoute } from '@playwright/test';
import { signUp, sitWith, test } from './helpers';

/** Whether the focus is in the dialog that is open. */
const inDialog = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));

test('dialogs: the keyboard stays in the open dialog on my turn, and goes back where it was', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  await sitWith(a.page, 'e2e-dialog', 500);
  await sitWith(b.page, 'e2e-dialog', 500);
  const fold = (p: Page) => p.getByTestId('action-bar').getByRole('button', { name: /^(폴드|Fold)/ });
  await expect.poll(async () => (await fold(a.page).isVisible()) || (await fold(b.page).isVisible())).toBe(true);
  const me = (await fold(a.page).isVisible()) ? a.page : b.page;

  const opener = me.getByRole('button', { name: /^(설정|Settings)$/ });
  await opener.focus();
  await me.keyboard.press('Enter');
  const dialog = me.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.soft(dialog).toHaveAccessibleName(/^(설정|Settings)$/);
  expect(await inDialog(me)).toBe(true);

  // Round it more than once, forwards and backwards: never out to the table behind.
  const left: string[] = [];
  for (const [key, times] of [['Tab', 90], ['Shift+Tab', 90]] as const)
    for (let i = 1; i <= times; i++) {
      await me.keyboard.press(key);
      if (!(await inDialog(me))) left.push(`${key} ${i}`);
    }
  expect(left).toEqual([]);

  // Backwards from its first control is its last one, and forwards from there the first again.
  const close = dialog.getByRole('button', { name: /^(닫기|close)$/i }).first();
  await close.focus();
  await me.keyboard.press('Shift+Tab');
  await expect(close).not.toBeFocused();
  expect(await inDialog(me)).toBe(true);
  await me.keyboard.press('Tab');
  await expect(close).toBeFocused();

  await me.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(fold(me)).toBeVisible();
  await a.page.context().close();
  await b.page.context().close();
});

/** Hands the page chat lines of its table as the room would send them. */
async function chatOf(page: Page, tableId: string) {
  const sockets: WebSocketRoute[] = [];
  // The room sends its own history, an empty one, when the page connects: lines handed over before it would be lost.
  let begun = false;
  await page.routeWebSocket(new RegExp(`/ws/tables/${tableId}`), (ws) => {
    sockets.push(ws);
    ws.connectToServer().onMessage((data) => {
      ws.send(data);
      if (String(data).includes('"chatHistory"')) begun = true;
    });
  });
  const line = (n: number): ChatMessage => ({ id: `line-${n}`, userId: 'someone', nickname: 'Someone', text: `line ${n}`, at: Date.now() });
  return {
    history: async (n: number) => {
      await expect.poll(() => begun).toBe(true);
      sockets.at(-1)!.send(JSON.stringify({ t: 'chatHistory', messages: Array.from({ length: n }, (_, i) => line(i + 1)) }));
    },
    say: (n: number) => sockets.at(-1)!.send(JSON.stringify({ t: 'chat', message: line(n) })),
  };
}

const lineOf = (page: Page, n: number) => page.getByTestId('chat-line').filter({ hasText: new RegExp(`line ${n}$`) });

test('chat: opens at the newest line on a phone, also after it was read further up', async ({ browser }) => {
  const a = await signUp(browser, { mobile: true });
  const chat = await chatOf(a.page, 'e2e-chat');
  await a.page.goto('/table/e2e-chat');
  const toggle = a.page.getByRole('button', { name: /^(채팅|Chat)$/ });
  await expect(toggle).toBeVisible();
  await chat.history(60);
  await toggle.click();
  await expect(lineOf(a.page, 60)).toBeInViewport();

  // Read further up, a new line leaves the page where it is.
  await lineOf(a.page, 20).scrollIntoViewIfNeeded();
  await expect(lineOf(a.page, 60)).not.toBeInViewport();
  chat.say(61);
  await expect(lineOf(a.page, 61)).toBeAttached();
  await expect(lineOf(a.page, 20)).toBeInViewport();
  await expect(lineOf(a.page, 61)).not.toBeInViewport();

  await a.page.getByRole('button', { name: /^(닫기|Close)$/ }).click();
  await expect(lineOf(a.page, 61)).toBeHidden();
  await toggle.click();
  await expect(lineOf(a.page, 61)).toBeInViewport();
  await a.page.context().close();
});

test('chat: follows new lines past the hundred it keeps', async ({ browser }) => {
  const a = await signUp(browser);
  const chat = await chatOf(a.page, 'e2e-chat');
  await a.page.goto('/table/e2e-chat');
  await expect(a.page.getByRole('button', { name: /^(설정|Settings)$/ })).toBeVisible();
  await chat.history(98);
  await expect(lineOf(a.page, 98)).toBeInViewport();
  // One by one, each drawn before the next: together they would be drawn as one change.
  for (let n = 99; n <= 115; n++) {
    chat.say(n);
    await expect(lineOf(a.page, n)).toBeAttached();
  }
  await expect(a.page.getByTestId('chat-line')).toHaveCount(100);
  await expect(lineOf(a.page, 115)).toBeInViewport();
  await a.page.context().close();
});
