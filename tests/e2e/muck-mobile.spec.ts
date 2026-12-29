import { expect, type Page } from '@playwright/test';
import { checkOrCall, signUp, test, widerThanDevice } from './helpers';

interface Settled {
  handId: string;
  winners: number[];
  shown: number[];
}

/** Commands the page sent, whether the room reported an auto-muck setting to it, and the hands it saw settle. */
function watch(page: Page) {
  const w = { sent: [] as { t: string; on?: boolean }[], reported: false, mySeat: null as number | null, settled: [] as Settled[] };
  page.on('websocket', (ws) => {
    ws.on('framesent', ({ payload }) => {
      if (typeof payload === 'string') w.sent.push(JSON.parse(payload) as { t: string });
    });
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const m = JSON.parse(payload) as {
        t: string;
        state?: {
          hand: { id: string; stage: string; result: { winners: { seatIndex: number }[]; showdown: { seatIndex: number }[] } | null } | null;
          you: { seatIndex: number | null; autoMuck?: boolean | null };
        };
      };
      if (m.t !== 'state') return;
      if ('autoMuck' in m.state!.you) w.reported = true;
      if (m.state!.you.seatIndex !== null) w.mySeat = m.state!.you.seatIndex;
      const h = m.state!.hand;
      if (h?.stage === 'settled' && h.result && !w.settled.some((x) => x.handId === h.id)) {
        w.settled.push({ handId: h.id, winners: h.result.winners.map((x) => x.seatIndex), shown: h.result.showdown.map((x) => x.seatIndex) });
      }
    });
  });
  return w;
}

// Auto-muck always applies (2026-10-19, at the owner's request): there is no setting, and the page sends the room nothing
// about it.
test('mobile: a losing showdown hand stays face down for the other player only, with no setting to turn on', async ({ browser }) => {
  // Whoever loses is checked, so the first hand mostly decides; only a split, or a result missed on one page, needs
  // another (15 to 20 s each). The test's own limit must outlast the loop's 150 s.
  test.setTimeout(200_000);
  const a = await signUp(browser, { mobile: true });
  const b = await signUp(browser, { mobile: true });
  const wa = watch(a.page);
  const wb = watch(b.page);
  await a.page.goto('/table/e2e-muck?sit=1');
  await a.page.getByTestId('buyin-confirm').tap();
  await expect.poll(() => wa.mySeat).not.toBeNull();

  // The table's settings have no auto-muck any more.
  await a.page.getByRole('button', { name: /^(설정|Settings)$/ }).tap();
  await expect(a.page.getByRole('dialog')).toBeVisible();
  await expect(a.page.getByTestId('settings-automuck')).toHaveCount(0);
  await expect(a.page.getByText(/자동 머크|auto-muck/i)).toHaveCount(0);
  expect(await widerThanDevice(a.page)).toBe(false);
  await a.page.getByRole('dialog').getByRole('button', { name: 'close' }).tap();
  await expect(a.page.getByRole('dialog')).toHaveCount(0);

  await b.page.goto('/table/e2e-muck?sit=1');
  await b.page.getByTestId('buyin-confirm').tap();
  await expect.poll(() => wb.mySeat).not.toBeNull();

  // Check every hand down until one of the two loses at showdown to the other.
  const missed = new Set<string>();
  const lost = () =>
    wa.settled.find((x) => !missed.has(x.handId) && x.winners.length === 1 && wb.settled.some((y) => y.handId === x.handId));
  /** Face-up cards on the board and in a seat, read at one moment (a result stays up only until the next hand). */
  const faceUp = (page: Page, seat: number) =>
    page.evaluate((i) => ({ board: document.querySelectorAll('[data-testid=board] [data-card]').length, seat: document.querySelectorAll(`[data-testid=seat-${i}] [data-card]`).length }), seat);
  const seen: { handId: string; onLoser: { board: number; seat: number }; onWinner: { board: number; seat: number } }[] = [];
  await expect(async () => {
    const hand = lost();
    if (!hand) {
      (await checkOrCall(a.page)) || (await checkOrCall(b.page));
    } else {
      // The result screen: the river is out on both pages.
      const [loser, winner, seat] = hand.winners[0] === wa.mySeat ? [b.page, a.page, wb.mySeat!] : [a.page, b.page, wa.mySeat!];
      const at = { onLoser: await faceUp(loser, seat), onWinner: await faceUp(winner, seat) };
      if (at.onLoser.board === 5 && at.onWinner.board === 5) {
        seen.push({ ...at, handId: hand.handId });
        await Promise.all([loser.screenshot({ path: test.info().outputPath('muck-loser.png') }), winner.screenshot({ path: test.info().outputPath('muck-winner-view.png') })]);
      } else {
        // The next hand had already started: play on to another one.
        missed.add(hand.handId);
      }
    }
    expect(seen.length).toBeGreaterThan(0);
  }).toPass({ timeout: 150_000 });
  const hand = wa.settled.find((x) => x.handId === seen[0]!.handId)!;
  // Nobody was shown the losing hand; the winning one was shown to both.
  expect(hand.shown).toEqual(hand.winners);
  expect(wb.settled.find((y) => y.handId === hand.handId)!.shown).toEqual(hand.winners);
  // On screen: the winner sees the loser's cards face down, the loser sees them face up.
  expect(seen[0]).toEqual({ handId: hand.handId, onLoser: { board: 5, seat: 2 }, onWinner: { board: 5, seat: 0 } });
  // Neither page sent a setting, and the room never reported one.
  expect([...wa.sent, ...wb.sent].filter((m) => m.t === 'muck')).toEqual([]);
  expect(wa.reported || wb.reported).toBe(false);
});
