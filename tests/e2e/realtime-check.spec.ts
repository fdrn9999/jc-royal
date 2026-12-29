import { expect, type Page } from '@playwright/test';
import { signUp, test } from './helpers';

/** What a page checks realtime events with (zod and the schemas), loaded beside its first socket (apps/web/src/lib/realtime.ts). */
const CHECK_CODE = /\/assets\/realtimeCheck-[^/]+\.js$/;

/** Same-origin JSON call with the page's session. */
async function call<T>(page: Page, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([p, b]) => {
      const r = await fetch(p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      return (await r.json()) as T;
    },
    [path, body] as const,
  );
}
const idOf = async (page: Page) => (await call<{ id: string }>(page, '/api/auth/me')).id;

/** Two friends; the first gets a new page, whose sockets are watched: a page answers the hello it takes with its topics. */
async function watched(browser: Parameters<typeof signUp>[0]) {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const [aId, bId] = [await idOf(a.page), await idOf(b.page)];
  await call(a.page, '/api/friends/requests', { userId: bId });
  await call(b.page, `/api/friends/${aId}/accept`, {});
  const page = await a.page.context().newPage();
  const seen = { sockets: 0, hellos: 0, taken: 0, loads: 0, reports: 0 };
  page.on('load', () => seen.loads++);
  page.on('request', (r) => void (new URL(r.url()).pathname === '/api/me/web-error' && seen.reports++));
  page.on('websocket', (ws) => {
    if (!ws.url().endsWith('/ws/realtime')) return;
    seen.sockets++;
    ws.on('framereceived', (f) => void (String(f.payload).includes('"hello"') && seen.hellos++));
    ws.on('framesent', (f) => void (String(f.payload).includes('"sub"') && seen.taken++));
  });
  const write = (text: string) => call(b.page, `/api/dm/${aId}`, { text });
  const theirs = (text: string) => page.getByTestId('dm-theirs').filter({ hasText: text });
  return { page, seen, bId, b, write, theirs };
}

test('realtime: while the check of events still loads, the page is in use and polls as without a socket; once it is there, the socket that was open all along is up', async ({ browser }) => {
  const { page, seen, bId, b, write, theirs } = await watched(browser);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(CHECK_CODE, async (route) => {
    await held;
    await route.continue();
  });
  const asked = page.waitForRequest(CHECK_CODE, { timeout: 15_000 });
  await page.goto(`/friends/${bId}`);
  await expect(page.getByTestId('dm-title')).toHaveText(b.nickname);
  await asked;
  await expect.poll(() => seen.hellos).toBe(1);

  // Without a socket the conversation is polled every 4 s, with one every 30 s.
  await write('검사 코드를 받는 동안');
  await expect(theirs('검사 코드를 받는 동안')).toBeVisible({ timeout: 10_000 });
  expect(seen.taken).toBe(0);

  release();
  await expect.poll(() => seen.taken).toBe(1);
  // What the screens read again on it is over: from here only the event brings a message this soon.
  await page.waitForTimeout(2_000);
  await write('검사 코드를 받은 뒤');
  await expect(theirs('검사 코드를 받은 뒤')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('dm-theirs')).toHaveCount(2);
  expect(seen).toEqual({ sockets: 1, hellos: 1, taken: 1, loads: 1, reports: 0 });
});

test('realtime: a page that cannot load the check of events says so to the server, stays signed in and polls as without a socket, and is live again without a reload once it can', async ({ browser }) => {
  const { page, seen, bId, b, write, theirs } = await watched(browser);
  let down = true;
  await page.route(CHECK_CODE, (route) => (down ? route.abort() : route.continue()));
  const failed = page.waitForEvent('requestfailed', { predicate: (r) => CHECK_CODE.test(r.url()), timeout: 15_000 });
  await page.goto(`/friends/${bId}`);
  await failed;
  await expect(page.getByTestId('dm-title')).toHaveText(b.nickname);
  await expect.poll(() => seen.reports).toBe(1);

  await write('검사 코드를 받지 못한 동안');
  await expect(theirs('검사 코드를 받지 못한 동안')).toBeVisible({ timeout: 10_000 });
  // It goes on asking with each new socket.
  await expect.poll(() => seen.sockets, { timeout: 15_000 }).toBeGreaterThan(1);
  expect(seen.taken).toBe(0);
  await expect(page).toHaveURL(new RegExp(`/friends/${bId}$`));

  down = false;
  await expect.poll(() => seen.taken, { timeout: 40_000 }).toBe(1);
  await page.waitForTimeout(2_000);
  await write('다시 받은 뒤');
  await expect(theirs('다시 받은 뒤')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('dm-theirs')).toHaveCount(2);
  expect(seen.loads).toBe(1);
});
