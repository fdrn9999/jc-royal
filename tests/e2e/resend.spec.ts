import { expect, type Page, type WebSocketRoute } from '@playwright/test';
import { balanceOf, checkOrCall, sitWith, signUp, test, standUp } from './helpers';

test('a buy-in whose answer was lost with the connection is sent again and applied once', async ({ browser }) => {
  const a = await signUp(browser);
  /** Per connection: the sit commands the page sent on it. */
  const sits: { reqId: string; buyIn: number }[][] = [];
  await a.page.routeWebSocket(/\/ws\/tables\//, (ws) => {
    const n = sits.push([]) - 1;
    const server = ws.connectToServer();
    // Once the first connection has carried a sit, nothing more from the room gets through on it.
    let cut = false;
    ws.onMessage((message) => {
      const msg = JSON.parse(String(message)) as { t: string; reqId?: string; buyIn?: number };
      if (msg.t === 'sit') sits[n]!.push({ reqId: msg.reqId!, buyIn: msg.buyIn! });
      server.send(message);
      if (msg.t === 'sit' && n === 0) cut = true;
    });
    server.onMessage((message) => {
      if (!cut) return ws.send(message);
      const msg = JSON.parse(String(message)) as { t: string; reqId?: string };
      // The room took the seat and answered; the answer goes down with the connection.
      if (msg.t === 'ack' && msg.reqId === sits[0]![0]!.reqId) void ws.close({ code: 4000, reason: 'network lost' });
    });
  });
  await a.page.goto('/table/e2e-resend?sit=1');
  await a.page.getByTestId('buyin-confirm').click();

  // The page reconnects by itself and sends the same command, with the same id, again.
  await expect.poll(() => sits[1]?.length ?? 0, { timeout: 20_000 }).toBe(1);
  expect(sits[1]![0]).toEqual(sits[0]![0]);
  // The room answers that copy without seating anyone twice: the dialog closes and A is in one seat.
  await expect(a.page.getByTestId('buyin-confirm')).toBeHidden();
  await expect(a.page.locator('[data-testid^=seat-]').filter({ hasText: a.nickname })).toHaveCount(1);
  await expect(a.page.getByRole('alert')).toHaveCount(0);
  const { buyIn } = sits[0]![0]!;
  expect(await balanceOf(a.page)).toBe(10_000 - buyIn);
  const ledger = await a.page.evaluate(async () => (await (await fetch('/api/me/ledger')).json()) as { type: string }[]);
  expect(ledger.filter((e) => e.type === 'buy_in')).toHaveLength(1);
  expect(sits).toHaveLength(2);
});

test('a top-up refused because the table takes no more chips says so, and the table goes on', async ({ browser }) => {
  const a = await signUp(browser);
  const sockets: WebSocketRoute[] = [];
  await a.page.routeWebSocket(/\/ws\/tables\//, (ws) => {
    sockets.push(ws);
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const msg = JSON.parse(String(message)) as { t: string; reqId?: string };
      // What the room answers a top-up once an admin is closing the table, while its last hand is still played.
      if (msg.t === 'topUp') ws.send(JSON.stringify({ t: 'error', reqId: msg.reqId, code: 'table_closed', message: 'table is closed' }));
      else server.send(message);
    });
    server.onMessage((message) => ws.send(message));
  });
  await sitWith(a.page, 'e2e-refuse', 100);
  await a.page.getByTestId('topup-open').click();
  await a.page.getByTestId('topup-confirm').click();
  await expect(a.page.getByTestId('topup-modal')).toContainText(/종료된 테이블입니다|This table is closed/);
  await a.page.keyboard.press('Escape');
  // Only that command was refused: the table is still mine to play at, and a drop is recovered from.
  await expect(a.page.getByText(/테이블이 종료되었습니다|The table has been closed/)).toHaveCount(0);
  const b = await signUp(browser);
  await sitWith(b.page, 'e2e-refuse', 100);
  await expect(a.page.getByText(/(핸드|Hand) #1 ·/).first()).toBeVisible({ timeout: 15_000 });
  await sockets.at(-1)!.close({ code: 4000, reason: 'network lost' });
  await expect.poll(() => sockets.length, { timeout: 20_000 }).toBe(2);
  await expect(a.page.getByTestId('table-banner')).toHaveCount(0, { timeout: 10_000 });
});

/** Plays on until it is this page's turn. */
async function myTurn(a: Page, b: Page) {
  const bar = a.getByTestId('action-bar');
  await expect(async () => {
    if (!(await bar.isVisible())) await checkOrCall(b);
    await expect(bar).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 45_000 });
  const move = bar.getByRole('button', { name: /^(체크|Check)$|^(콜|Call)/ });
  // The bar ignores a press in its first moment (a stray tap as it appears).
  await expect(move).toBeEnabled();
  await a.waitForTimeout(600);
  return move;
}

test('an action on its way keeps the turn busy, and its copy that came too late says nothing', async ({ browser }) => {
  const a = await signUp(browser);
  const b = await signUp(browser);
  const sockets: WebSocketRoute[] = [];
  /** Per connection: the actions the page sent on it. */
  const actions: { intentId: string }[][] = [];
  let last = '';
  /** From A's action on, the first connection carries nothing either way. */
  let held = false;
  /** The copies sent on later connections, each refused once, after the room's state. */
  const refused: string[] = [];
  let syncs = 0;
  await a.page.routeWebSocket(/\/ws\/tables\//, (ws) => {
    sockets.push(ws);
    const n = actions.push([]) - 1;
    const server = ws.connectToServer();
    let shown = false;
    const refuse = () => {
      for (const { intentId } of shown ? actions[n]! : []) {
        if (refused.includes(intentId)) continue;
        refused.push(intentId);
        ws.send(JSON.stringify({ t: 'error', reqId: intentId, code: 'stale_version', message: 'stale action' }));
      }
    };
    ws.onMessage((message) => {
      const msg = JSON.parse(String(message)) as { t: string; intentId: string };
      if (msg.t === 'action') actions[n]!.push(msg);
      if (msg.t === 'sync' && refused.length) syncs++;
      if (msg.t !== 'action' || !held) server.send(message);
      if (n > 0) refuse();
    });
    server.onMessage((message) => {
      const msg = JSON.parse(String(message)) as { t: string; state: { hand: { seq: number } } };
      if (n === 0) {
        if (msg.t === 'state' && !held) last = String(message);
        if (!held) ws.send(message);
        return;
      }
      if (msg.t !== 'state') return ws.send(message);
      // The room as if it had moved on without that action (its clock ran out, say), and then its answer to the copy.
      msg.state.hand.seq += 1;
      ws.send(JSON.stringify(msg));
      shown = true;
      refuse();
    });
  });
  await sitWith(a.page, 'e2e-turn', 1000);
  await sitWith(b.page, 'e2e-turn', 1000);
  const move = await myTurn(a.page, b.page);

  held = true;
  await move.click();
  await expect.poll(() => actions.flat().length).toBe(1);
  await expect(move).toBeDisabled();
  // The same turn's state again (someone joined the waitlist, a seat went offline): still waiting for that action.
  sockets.at(-1)!.send(last);
  await a.page.waitForTimeout(300);
  await expect(move).toBeDisabled();
  // A refusal of something else (a chat line too many) is not the action's answer.
  sockets.at(-1)!.send(JSON.stringify({ t: 'error', reqId: 'some-chat-line', code: 'rate_limited', message: 'slow down' }));
  await a.page.waitForTimeout(300);
  await expect(move).toBeDisabled();
  expect(actions.flat()).toHaveLength(1);

  // The connection goes. The page sends the action again on the next one, after the room moved on from that turn.
  const alert = a.page.getByRole('alert');
  await expect(alert).toHaveCount(0, { timeout: 10_000 });
  await sockets.at(-1)!.close({ code: 4000, reason: 'network lost' });
  await expect.poll(() => actions[1]?.length ?? 0, { timeout: 20_000 }).toBe(1);
  expect(actions[1]![0]!.intentId).toBe(actions[0]![0]!.intentId);
  // The copy was refused; the page asks for the room as it is, says nothing, and the turn is free again.
  await expect.poll(() => refused).toEqual([actions[0]![0]!.intentId]);
  await expect.poll(() => syncs).toBe(1);
  // (Counted once: an alert goes by itself after a few seconds, and waiting for none would let it.)
  await a.page.waitForTimeout(500);
  expect(await alert.count()).toBe(0);
  await expect(move).toBeEnabled({ timeout: 10_000 });
  for (const p of [a.page, b.page]) await standUp(p);
});
