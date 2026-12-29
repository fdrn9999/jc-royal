import { expect, type Page, type WebSocketRoute } from '@playwright/test';
import { balanceOf, pressFold, signUp, sitWith, test } from './helpers';
import { openRoom } from './showdown-helpers';

/**
 * A table's connection as the page shows it: how it ends for good (the table closed, never was, went to another tab), what
 * the controls do while there is none, and how a dead or hanging one is replaced. The drops that recover are in
 * reconnect.spec.ts, the notes' place in the layout in table-stable.spec.ts.
 */
const CLOSED = /테이블이 종료되었습니다|The table has been closed/;
const MISSING = /테이블을 찾을 수 없습니다|This table could not be found/;

/** What becomes of a new connection: it goes through, hangs until restore(), hangs for ever, or is refused unopened. */
type Fate = 'through' | 'waits' | 'lost' | 'refused';

/**
 * Plays the network between a page and its table. cut() ends the live connection (the server sees it close too); the next
 * ones fare as told, one after another, the last word holding for all that follow. mute(): the live connection stays open
 * and carries nothing any more, as after a change of network. `sent`: the commands the page sent, by connection.
 */
async function network(page: Page) {
  const sockets: WebSocketRoute[] = [];
  const sent: string[][] = [];
  let fates: Fate[] = ['through'];
  let waiting: (() => void)[] = [];
  let muted: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/ws\/tables\//, async (ws) => {
    const out: string[] = [];
    sockets.push(ws);
    sent.push(out);
    const fate = fates.length > 1 ? fates.shift()! : fates[0]!;
    if (fate === 'refused') return void ws.close();
    if (fate === 'lost') await new Promise(() => undefined);
    if (fate === 'waits') await new Promise<void>((go) => waiting.push(go));
    const server = ws.connectToServer();
    server.onMessage((m) => {
      if (muted !== ws) ws.send(m);
    });
    ws.onMessage((m) => {
      out.push((JSON.parse(String(m)) as { t: string }).t);
      if (muted !== ws) server.send(m);
    });
  });
  return {
    sockets,
    sent,
    cut: async (...next: Fate[]) => {
      fates = next;
      await sockets.at(-1)!.close({ code: 4000, reason: 'network lost' });
    },
    restore: () => {
      fates = ['through'];
      for (const go of waiting) go();
      waiting = [];
    },
    mute: () => {
      muted = sockets.at(-1)!;
    },
  };
}

/** Closes the member's own room, as its dialog does; true when it closed at once (no hand was being played). */
async function closeRoom(host: Page, id: string) {
  const r = await host.evaluate(async (t) => {
    const res = await fetch(`/api/rooms/${t}/close`, { method: 'POST' });
    return { status: res.status, body: (await res.json()) as { closed?: boolean } };
  }, id);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.closed === true;
}

/** The page's questions about the table itself (`GET /api/tables/<id>`), each as it is sent. */
function questions(page: Page, id: string) {
  const asked: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === `/api/tables/${id}`) asked.push(r.method());
  });
  return asked;
}

test('table connection: a closed table and one that never was say so with the way to the lobby, and are not tried again', async ({ browser }) => {
  const host = await signUp(browser);
  const { page } = await signUp(browser);
  const id = await openRoom(host.page);
  expect(await closeRoom(host.page, id)).toBe(true);
  const opened: string[] = [];
  page.on('websocket', (ws) => {
    if (ws.url().includes('/ws/tables/')) opened.push(ws.url());
  });

  for (const [table, says] of [[id, CLOSED], ['never-was', MISSING]] as const) {
    await page.goto(`/table/${table}`);
    await expect(page.getByTestId('table-line')).toContainText(says);
    await expect(page.getByTestId('table-line').getByRole('button')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath(`${table === id ? 'closed' : 'missing'}-no-view.png`) });
    const before = opened.length;
    await page.waitForTimeout(5_000);
    expect(opened.length, `${table}: connections tried after it said so`).toBe(before);
    await page.getByTestId('ended-lobby').click();
    await expect(page).toHaveURL(/\/$/);
  }
});

test('table connection: a table that closed while the phone was offline says so over its last view, with the way to the lobby', async ({ browser }) => {
  const host = await signUp(browser);
  const { page } = await signUp(browser, { mobile: true });
  const start = await balanceOf(page);
  const id = await openRoom(host.page);
  const net = await network(page);
  await sitWith(page, id, 1000);
  await expect(page.getByTestId('sitout-toggle')).toBeEnabled();

  await net.cut('waits');
  await expect(page.getByTestId('table-banner')).toHaveAttribute('data-recovery', /^(reconnecting|offline)$/);
  await expect.poll(() => net.sockets.length).toBe(2);
  // Alone at the table, no hand to finish: it closes at once and pays the seat back.
  expect(await closeRoom(host.page, id)).toBe(true);
  net.restore();

  const ended = page.getByTestId('table-ended');
  await expect(ended).toHaveAttribute('data-ended', 'closed');
  await expect(page.getByTestId('table-banner')).toHaveCount(0);
  // The words that fit a phone's header, and the table as it was.
  await expect(ended.getByText(/^(테이블 종료|Closed)$/)).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('table')).toBeVisible();
  // Nobody sits here any more: nothing offers to sit out of it.
  await expect(page.getByTestId('sitout-toggle')).toHaveCount(0);
  expect(await balanceOf(page)).toBe(start);
  expect(net.sockets).toHaveLength(2);
  await page.getByTestId('ended-lobby').tap();
  await expect(page).toHaveURL(/\/$/);
});

test('table connection: a table closing after its last hand takes a player back whose handshake was refused, until that hand is over', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const id = await openRoom(a.page);
  const net = await network(b.page);
  for (const p of [a, b]) await sitWith(p.page, id, 1000);
  const cards = b.page.locator('[data-testid^=seat-]').filter({ hasText: b.nickname }).locator('[data-card]');
  await expect(cards).toHaveCount(2, { timeout: 30_000 });

  // The hand is played to its end first. Its players may come back until then, though the table counts as closed.
  expect(await closeRoom(a.page, id)).toBe(false);
  // The counts reach the API late, or never: that nobody seems seated does not mean the hand is over.
  await b.page.route(`**/api/tables/${id}`, async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), seated: 0, playing: false } });
  });
  const asked = questions(b.page, id);
  await net.cut('refused', 'through');
  await expect.poll(() => net.sockets.length).toBe(3);
  await expect(b.page.getByTestId('table-banner')).toHaveCount(0, { timeout: 10_000 });
  expect(asked).toEqual(['GET']);
  await expect(cards).toHaveCount(2);

  // One folds, the hand is over, and so is the table.
  await expect(async () => {
    for (const p of [a.page, b.page]) if (await p.getByTestId('action-bar').isVisible()) return pressFold(p);
    throw new Error('nobody to act');
  }).toPass({ timeout: 20_000 });
  for (const p of [a.page, b.page]) await expect(p.getByText(CLOSED)).toBeVisible({ timeout: 30_000 });
  expect(net.sockets).toHaveLength(3);
});

test('table connection: a handshake refused by a busy or absent server is tried again, and nothing is asked while connected', async ({ browser }) => {
  const { page } = await signUp(browser);
  const id = await openRoom(page);
  const net = await network(page);
  const asked = questions(page, id);
  await page.goto(`/table/${id}`);
  await expect(page.getByTestId('table')).toBeVisible();
  const note = page.getByTestId('table-banner');

  for (const [what, answer] of [
    ['no answer', null],
    ['503', { status: 503, contentType: 'text/html', body: '<h1>busy</h1>' }],
    ['429', { status: 429, json: { error: { code: 'rate_limited', message: 'slow down' } } }],
  ] as const) {
    asked.length = 0;
    await page.route(`**/api/tables/${id}`, (r) => (answer ? r.fulfill(answer) : r.abort()), { times: 1 });
    const before = net.sockets.length;
    await net.cut('refused', 'through');
    await expect(note, what).toHaveAttribute('data-recovery', 'reconnecting');
    await expect.poll(() => net.sockets.length, { message: what }).toBe(before + 2);
    await expect(note, what).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByTestId('table'), what).toBeVisible();
    expect(asked, `${what}: asked once, for the refused handshake`).toEqual(['GET']);
  }
});

test('table connection: a sign-in that ended while the connection was down is noticed, and the table is left', async ({ browser }) => {
  const { page } = await signUp(browser);
  const id = await openRoom(page);
  const net = await network(page);
  await page.goto(`/table/${id}`);
  await expect(page.getByTestId('table')).toBeVisible();
  await net.cut('waits');
  await expect.poll(() => net.sockets.length).toBe(2);
  await page.context().clearCookies();
  net.restore();
  await expect(page).not.toHaveURL(/\/table\//, { timeout: 20_000 });
});

test('table connection: while there is none no control pretends to work, and a line typed for the chat stays until it is sent', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const nets = [await network(a.page), await network(b.page)] as const;
  for (const p of [a, b]) await sitWith(p.page, 'e2e-link', 1000);
  // Heads-up before the flop the big blind waits for the other one's action, and may choose ahead: theirs is the network that goes.
  const waits = (p: Page) => p.getByTestId('pre-check').isVisible();
  await expect.poll(async () => (await waits(a.page)) || (await waits(b.page)), { timeout: 30_000 }).toBe(true);
  const [page, other, net] = (await waits(a.page)) ? [a.page, b.page, nets[0]] : [b.page, a.page, nets[1]];
  const note = page.getByTestId('table-banner');
  const controls = {
    'sit out': page.getByTestId('sitout-toggle'),
    'stand up': page.getByTestId('leave'),
    'check ahead': page.getByTestId('pre-check'),
    'check or fold ahead': page.getByTestId('pre-checkFold'),
    'send the line': page.getByRole('button', { name: /^(보내기|Send)$/ }),
  };
  const line = page.getByTestId('chat-input');
  for (const [name, control] of Object.entries(controls)) await expect(control, name).toBeEnabled();

  await net.cut('waits');
  await expect(note).toBeVisible();
  for (const [name, control] of Object.entries(controls)) await expect(control, name).toBeDisabled();
  await line.fill('gg');
  await line.press('Enter');
  await expect(line).toHaveValue('gg');
  await page.getByTestId('react-open').click();
  await expect(page.getByTestId('react-tray').getByRole('button').first()).toBeVisible();
  for (const reaction of await page.getByTestId('react-tray').getByRole('button').all()) await expect(reaction).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('locked.png') });
  await page.getByTestId('react-open').click();

  // Back: they work again, and the line goes out once.
  net.restore();
  await expect(note).toHaveCount(0, { timeout: 10_000 });
  for (const [name, control] of Object.entries(controls)) await expect(control, name).toBeEnabled();
  await expect(line).toHaveValue('gg');
  await line.press('Enter');
  await expect(line).toHaveValue('');
  for (const p of [page, other]) await expect(p.getByTestId('chat-line').filter({ hasText: 'gg' })).toHaveCount(1);
  await page.getByTestId('pre-check').click();
  await expect(page.getByTestId('pre-check')).toHaveAttribute('aria-pressed', 'true');

  // The other one folds: the winner may show their cards. The buttons keep their place without a connection, and wait.
  await pressFold(other);
  const show = page.getByTestId('show-cards').getByRole('button');
  await expect(show).toHaveCount(3);
  await expect(show.first()).toBeEnabled();
  await net.cut('waits');
  await expect(note).toBeVisible();
  await expect(show).toHaveCount(3);
  for (const button of await show.all()) await expect(button).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('show-locked.png') });
});

test('table connection: a table opened in another tab says so here, with the button that takes it back', async ({ browser }) => {
  const { page: first, nickname } = await signUp(browser);
  const id = await openRoom(first);
  await sitWith(first, id, 1000);
  const mine = (p: Page) => p.locator('[data-testid^=seat-]').filter({ hasText: nickname });
  await expect(mine(first)).toHaveCount(1);
  const seat = await mine(first).getAttribute('data-testid');
  const second = await first.context().newPage();
  await second.goto(`/table/${id}`);

  for (const [here, there] of [[second, first], [first, second], [second, first]] as const) {
    await expect(there.getByTestId('table-ended')).toHaveAttribute('data-ended', 'replaced');
    // The view stays, without the controls of someone who sits there: the seat is the other tab's.
    await expect(mine(there)).toHaveAttribute('data-testid', seat!);
    await expect(there.getByTestId('sitout-toggle')).toHaveCount(0);
    await expect(here.getByTestId('table-ended')).toHaveCount(0);
    await expect(here.getByTestId('sitout-toggle')).toBeEnabled();
    await expect(mine(here)).toHaveAttribute('data-testid', seat!);
    await there.getByTestId('take-over').click();
  }
  await expect(first.getByTestId('sitout-toggle')).toBeEnabled();
  await expect(second.getByTestId('table-ended')).toHaveAttribute('data-ended', 'replaced');
});

test('table connection: "Reconnect now" opens a new connection while an attempt hangs', async ({ browser }) => {
  const { page } = await signUp(browser);
  const id = await openRoom(page);
  const net = await network(page);
  await page.goto(`/table/${id}`);
  await expect(page.getByTestId('table')).toBeVisible();
  const note = page.getByTestId('table-banner');

  // The first attempt goes out before the network is back: nothing will ever answer it.
  await net.cut('lost', 'through');
  await expect.poll(() => net.sockets.length).toBe(2);
  await expect(note).toHaveAttribute('data-recovery', 'reconnecting');
  await page.getByTestId('reconnect-now').click();
  await expect(note).toHaveCount(0, { timeout: 10_000 });
  expect(net.sockets).toHaveLength(3);
});

test('table connection: back online, one that died meanwhile is noticed within seconds, and one that lives is kept', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const id = await openRoom(a.page);
  const dead = await network(a.page);
  const live = await network(b.page);
  for (const p of [a, b]) {
    await p.page.goto(`/table/${id}`);
    await expect(p.page.getByTestId('table')).toBeVisible();
  }
  expect(live.sent[0]).toEqual([]);

  dead.mute();
  for (const p of [a, b]) await p.page.context().setOffline(true);
  await a.page.waitForTimeout(1_000);
  for (const p of [a, b]) await p.page.context().setOffline(false);
  // Both ask the room at once. B is answered and stays; A is not, and connects again.
  await expect.poll(() => live.sent[0], { timeout: 2_000 }).toEqual(['sync']);
  await expect.poll(() => dead.sockets.length, { timeout: 16_000 }).toBe(2);
  await expect(a.page.getByTestId('table-banner')).toHaveCount(0, { timeout: 10_000 });
  await a.page.waitForTimeout(3_000);
  expect([dead.sockets.length, live.sockets.length]).toEqual([2, 1]);
});
