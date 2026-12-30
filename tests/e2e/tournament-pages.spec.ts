import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { sql } from './analytics-helpers';
import { idOf } from './hand-review-seed';
import { signUp, test } from './helpers';
import { call, hold, settle, tapPush } from './stale-helpers';

const newId = () => randomUUID().replaceAll('-', '').slice(0, 12);

// No tournament stays open for the specs after this one.
const hosts: string[] = [];
test.afterEach(() => {
  for (const host of hosts.splice(0)) sql(`UPDATE tournaments SET status = 'cancelled', cancelled_at = created_at WHERE host_id = '${host}' AND status = 'registering'`);
});

/**
 * A member who hosts `ended` cancelled and `open` registering private tournaments (seen by nobody else, so no other spec
 * meets them), all older than any other; newest first, as the list shows them.
 */
async function hostOfMany(browser: Parameters<typeof signUp>[0], n: { ended: number; open: number }) {
  const { page } = await signUp(browser);
  const host = await idOf(page);
  const tag = host.slice(0, 5);
  const at = Date.now() - 30 * 86_400_000;
  const made = (status: 'cancelled' | 'registering', count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: newId(), name: `E2E ${status} ${tag} ${i + 1}`, status, at: at - i * 60_000 }));
  const ended = made('cancelled', n.ended);
  const open = made('registering', n.open);
  sql(
    `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms,
                              tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start, is_private, host_id, created_at, updated_at, cancelled_at) VALUES ` +
      [...ended, ...open]
        .map((x) => `('${x.id}', '${x.name}', '${x.status}', 9, 2, 1500, '[{"sb":10,"bb":20},{"sb":15,"bb":30}]', 300000, 20, 1, 30000, 60000, 10000, 10, 5000, 0, 0, 0, 1, '${host}', ${x.at}, ${x.at}, ${x.status === 'cancelled' ? x.at : 'NULL'})`)
        .join(', '),
  );
  hosts.push(host);
  return { page, ended: ended.map((x) => x.id), open };
}

const cards = (page: Page) => page.getByTestId('tn-list').getByTestId('tn-card');
const cardIds = (page: Page) => cards(page).evaluateAll((all) => all.map((x) => x.getAttribute('data-id')!));
const nextPage = (url: string) => url.includes('status=ended') && url.includes('offset=');

/** The ended tab with its first 20 shown and the next page asked for and held. */
async function endedPageHeld(browser: Parameters<typeof signUp>[0]) {
  const m = await hostOfMany(browser, { ended: 25, open: 1 });
  await m.page.goto('/tournaments');
  await m.page.getByTestId('tn-tab-ended').click();
  await expect(cards(m.page)).toHaveCount(20);
  const held = await hold(m.page, (r) => nextPage(r.url()));
  await m.page.getByTestId('tn-more').click();
  await expect.poll(() => held.asked.length).toBe(1);
  return { ...m, held };
}

test('tournaments: a page of the ended ones never joins the open ones', async ({ browser }) => {
  const { page, open, held } = await endedPageHeld(browser);
  await page.getByTestId('tn-tab-active').click();
  await expect(page.locator(`[data-testid=tn-list] [data-id="${open[0]!.id}"]`)).toBeVisible();
  const before = await cardIds(page);
  held.release();
  await settle(page);
  expect(await cardIds(page)).toEqual(before);
});

test('tournaments: a page that fails after the tab changed says nothing about the new list', async ({ browser }) => {
  const { page, open, held } = await endedPageHeld(browser);
  await page.getByTestId('tn-tab-active').click();
  await expect(page.locator(`[data-testid=tn-list] [data-id="${open[0]!.id}"]`)).toBeVisible();
  held.release(500);
  await settle(page);
  await expect(page.getByTestId('tn-stale')).toHaveCount(0);
});

test('tournaments: "more" works again after the tabs changed while an old page is still out; a refresh meanwhile does not drop it', async ({ browser }) => {
  const { page, ended, open, held } = await endedPageHeld(browser);
  const more = page.getByTestId('tn-more');
  await page.getByTestId('tn-tab-active').click();
  await expect(page.locator(`[data-testid=tn-list] [data-id="${open[0]!.id}"]`)).toBeVisible();
  await page.getByTestId('tn-tab-ended').click();
  await expect(cards(page)).toHaveCount(20);
  await expect(more).toBeEnabled();

  const again = await hold(page, (r) => nextPage(r.url()));
  await more.click();
  await expect.poll(() => again.asked.length).toBe(1);
  held.release();
  await settle(page);
  // Still waiting for its own page: the old one neither joined the list nor freed the button.
  await expect(more).toBeDisabled();
  await expect(cards(page)).toHaveCount(20);

  // A tournament changed: the page reads its list again on its own (within 3 s), with the next page still out.
  const refreshed = page.waitForResponse((r) => r.url().includes('/api/tournaments?status=ended') && !r.url().includes('offset='));
  await call(page, `/api/tournaments/${open[0]!.id}/register`);
  await refreshed;
  await settle(page);
  again.release();
  await expect.poll(async () => (await cardIds(page)).filter((id) => ended.includes(id))).toEqual(ended);
  await expect(more).toHaveCount(0);
});

test('a tournament → another in place: nothing of the first can be pressed while the second loads, and the second hears of its changes', async ({ browser }) => {
  const heard: string[] = [];
  const { page, open } = await hostOfMany(browser, { ended: 0, open: 2 });
  const [one, two] = [open[0]!, open[1]!];
  page.on('websocket', (ws) => ws.on('framereceived', (f) => void heard.push(String(f.payload))));
  await page.goto(`/tournaments/${one.id}`);
  await expect(page.getByRole('heading', { name: one.name })).toBeVisible();
  await expect(page.getByTestId('tn-register')).toBeEnabled();

  const held = await hold(page, (r) => r.method() === 'GET' && r.url().endsWith(`/api/tournaments/${two.id}`));
  await tapPush(page, `/tournaments/${two.id}`);
  await expect.poll(() => held.asked.length).toBeGreaterThan(0);
  await expect(page).toHaveURL(`/tournaments/${two.id}`);
  await expect(page.getByTestId('tn-register')).toHaveCount(0);
  await expect(page.getByTestId('tn-detail')).toHaveCount(0);
  held.release();
  await expect(page.getByRole('heading', { name: two.name })).toBeVisible();
  await page.getByTestId('tn-register').click();
  await expect(page.getByTestId('tn-unregister')).toBeEnabled();
  // The refreshes its own registration caused are over before the next change is made elsewhere.
  await page.waitForTimeout(4_000);

  heard.length = 0;
  await call(page, `/api/tournaments/${two.id}/unregister`);
  await expect.poll(() => heard.some((x) => x.includes('tournament.changed') && x.includes(two.id))).toBe(true);
  await expect(page.getByTestId('tn-register')).toBeEnabled();
});

test('a tournament → one that is not there in place: not found, without the first', async ({ browser }) => {
  const { page, open } = await hostOfMany(browser, { ended: 0, open: 1 });
  await page.goto(`/tournaments/${open[0]!.id}`);
  await expect(page.getByTestId('tn-register')).toBeEnabled();
  const gone = newId();
  const answered = page.waitForResponse((r) => r.url().endsWith(`/api/tournaments/${gone}`));
  await tapPush(page, `/tournaments/${gone}`);
  expect((await answered).status()).toBe(404);
  await expect(page.getByTestId('tn-error')).toBeVisible();
  await expect(page.getByTestId('tn-detail')).toHaveCount(0);
});

test('a tournament that is over → another that cannot be loaded in place: it says so and offers a retry, without the first', async ({ browser }) => {
  const { page, ended, open } = await hostOfMany(browser, { ended: 1, open: 1 });
  const two = open[0]!;
  await page.goto(`/tournaments/${ended[0]!}`);
  await expect(page.getByTestId('tn-detail')).toBeVisible();
  const at = (url: URL) => url.pathname === `/api/tournaments/${two.id}`;
  await page.route(at, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"internal","message":"down"}}' }));
  await tapPush(page, `/tournaments/${two.id}`);
  await expect(page).toHaveURL(`/tournaments/${two.id}`);
  await expect(page.getByTestId('tn-error')).toBeVisible();
  await expect(page.getByTestId('tn-detail')).toHaveCount(0);
  await page.unroute(at);
  await page.getByTestId('tn-error').getByRole('button').click();
  await expect(page.getByRole('heading', { name: two.name })).toBeVisible();
});

test('a private tournament’s join code is not shown on the next tournament opened in place', async ({ browser }) => {
  const { page, open } = await hostOfMany(browser, { ended: 0, open: 2 });
  const [one, two] = [open[0]!, open[1]!];
  await page.goto(`/tournaments/${one.id}`);
  await page.getByTestId('tn-host-code').click();
  await expect(page.getByTestId('tn-code')).toBeVisible();
  await tapPush(page, `/tournaments/${two.id}`);
  await expect(page.getByRole('heading', { name: two.name })).toBeVisible();
  await expect(page.getByTestId('tn-host-code')).toBeEnabled();
  await expect(page.getByTestId('tn-code-box')).toHaveCount(0);
});

test('private tournament: made after its page was left, it does not open over the page opened since', async ({ browser }) => {
  const { page } = await signUp(browser);
  hosts.push(await idOf(page));
  await page.goto('/tournaments');
  await page.getByTestId('tn-private-open').click();
  await page.getByTestId('tn-private-template').first().click();
  const held = await hold(page, (r) => r.method() === 'POST' && r.url().endsWith('/api/tournaments/private'));
  await page.getByTestId('tn-private-create').click();
  await expect.poll(() => held.asked.length).toBe(1);
  await tapPush(page, '/friends');
  await expect(page.getByTestId('friend-nickname')).toBeVisible();
  held.release();
  await settle(page);
  await expect(page).toHaveURL('/friends');
});
