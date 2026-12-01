import type { TableView } from '@jc/types';
import { expect, type Page } from '@playwright/test';
import { checkOrCall, signUp, sitWith, standUp, test } from './helpers';
import { openRoom } from './showdown-helpers';

interface Sent {
  t: string;
  handId: string;
  seq: number;
  intentId: string;
}

/**
 * Puts the page's table socket on a line that carries every message `ms` late each way, in order, and keeps what went
 * over it: the room's views (with when they reached the page), the actions the page sent and the errors it was given.
 */
async function slowLine(page: Page, ms: number) {
  const log = { views: [] as { at: number; state: TableView }[], actions: [] as Sent[], errors: [] as string[], sockets: 0 };
  await page.routeWebSocket(/\/ws\/tables\//, (ws) => {
    log.sockets++;
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const m = JSON.parse(String(message)) as Sent;
      if (m.t === 'action') log.actions.push(m);
      setTimeout(() => server.send(message), ms);
    });
    server.onMessage((message) => {
      setTimeout(() => {
        const m = JSON.parse(String(message)) as { t: string; code?: string; state?: TableView };
        if (m.t === 'state') log.views.push({ at: Date.now(), state: m.state! });
        if (m.t === 'error') log.errors.push(m.code!);
        ws.send(message);
      }, ms);
    });
  });
  return log;
}

const last = (log: Awaited<ReturnType<typeof slowLine>>) => log.views.at(-1)?.state ?? null;

test('느린 회선(왕복 1초)과 6배 느린 CPU: 두 번 누른 액션은 한 번만 가고, 쇼다운 결과가 보이고, 다음 핸드의 차례에 시간이 남아 있다. 쇼다운 중 새로고침해도 결과가 다시 보인다', async ({ browser }) => {
  test.setTimeout(300_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  const slow = await slowLine(a.page, 500);
  const fast = await slowLine(b.page, 0);
  const id = await openRoom(a.page);
  await sitWith(a.page, id, 500);
  await sitWith(b.page, id, 500);
  const cdp = await a.page.context().newCDPSession(a.page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });

  const bar = a.page.getByTestId('action-bar');
  const move = bar.getByRole('button', { name: /^(체크|Check)$|^(콜|Call)/ });
  /** A's turns by hand and view sequence: how much of the turn's time was left once A could press. */
  const left: number[] = [];
  const seen = new Set<string>();
  const doublePress = async () => {
    const s = last(slow);
    const h = s?.hand;
    if (!s || !h || h.stage === 'settled' || h.actorSeat !== s.you.seatIndex || s.you.seatIndex === null) return;
    const key = `${h.id}:${h.seq}`;
    if (seen.has(key)) return;
    await expect(move).toBeEnabled({ timeout: 10_000 });
    seen.add(key);
    left.push((h.deadline! - Date.now()) / (s.table.turnSeconds * 1000));
    // (The bar ignores presses in the first moments after it appears, so that nothing is pressed that was not there yet.)
    const sent = () => slow.actions.some((x) => `${x.handId}:${x.seq}` === key);
    await expect(async () => {
      if (!sent()) await move.dblclick({ timeout: 2_000 });
      expect(sent()).toBe(true);
    }).toPass({ timeout: 10_000, intervals: [200] });
  };
  /** Plays on, A pressing twice each turn, until the hand after `done` has come to its showdown; returns its id. */
  const toShowdown = async (done: string[]) => {
    const ended = () => fast.views.find((v) => v.state.hand?.stage === 'settled' && !!v.state.hand.result?.showdown.length && !done.includes(v.state.hand.id))?.state.hand!.id;
    await expect(async () => {
      if (!ended()) {
        await doublePress();
        await checkOrCall(b.page);
      }
      expect(ended()).toBeTruthy();
    }).toPass({ timeout: 120_000, intervals: [100] });
    return ended()!;
  };

  // A hand to its showdown over the slow line: the result is shown on the slow page too, while the hand is still the room's.
  const first = await toShowdown([]);
  await expect(a.page.getByTestId('winner-banner')).toBeVisible({ timeout: 15_000 });
  expect(last(slow)!.hand!.id).toBe(first);

  // The next one is dealt on time for the slow page as well: A has most of every turn left (asserted below).
  const second = await toShowdown([first]);
  // The other player reloads while that showdown is on: the settled hand comes back with its result, and it is shown.
  const before = fast.sockets;
  await b.page.reload();
  await expect.poll(() => fast.sockets).toBeGreaterThan(before);
  await expect(b.page.getByTestId('winner-banner')).toBeVisible({ timeout: 15_000 });
  expect(last(fast)!.hand).toMatchObject({ id: second, stage: 'settled' });

  // And the game goes on, from both pages, with nothing lost: one action for each turn, none refused, none timed out.
  await toShowdown([first, second]);
  const turns = slow.actions.map((x) => `${x.handId}:${x.seq}`);
  expect(turns.length).toBeGreaterThanOrEqual(8);
  expect(new Set(turns).size, 'one action for each turn, however often it was pressed').toBe(turns.length);
  expect([...seen].sort(), 'every turn of A was played by A').toEqual([...new Set(turns)].sort());
  expect(slow.errors).toEqual([]);
  expect(Math.min(...left), `share of the turn left: ${left.map((x) => x.toFixed(2)).join(' ')}`).toBeGreaterThan(0.5);
  const chips = fast.views.at(-1)!.state.seats.reduce((n, s) => n + s.stack, 0);
  expect(chips).toBe(1000);

  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  for (const p of [a.page, b.page]) await standUp(p);
});
