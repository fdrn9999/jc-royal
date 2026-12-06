import { expect, type Page, type WebSocketRoute } from '@playwright/test';
import { expectHudBars, pressFold, signUp, sitWith, test, widerThanDevice } from './helpers';

/**
 * Rabbit hunting against the room's own clock, in a real browser with the page's table connection held up on the way
 * (a proxy between the page and the real room): the request that reaches the room after the next deal, the one that
 * went wrong, the room that refuses it late, answers that come twice or for another hand, and a connection that drops
 * with the request on it. A hunt lives with its hand: what the player pressed for is answered or said on that hand, and
 * the next deal, or a new connection, starts from nothing (no card, panel, word or toast of the hand before).
 */
/** The pick button on the seat of the member named `nickname` (it carries their name). */
const seatOf = (page: Page, nickname: string) => page.locator(`[data-testid^="seat-pick-"][aria-label="${nickname}"]`);
/** The screens everything here has to fit: two phones (one of them also on its side), a tablet, a laptop, a desktop. */
const SCREENS = [[320, 568], [390, 844], [667, 375], [768, 1024], [1366, 768], [1920, 1080]] as const;
const fold = (page: Page) => page.getByTestId('action-bar').getByRole('button', { name: /^(폴드|Fold)/ });
const cardsIn = (page: Page, selector: string) => page.locator(selector).evaluateAll((els) => els.map((e) => e.getAttribute('data-card') ?? ''));

interface Ask {
  reqId: string;
  handId: string;
  raw: string;
}
interface Wire {
  /** Every `rabbit` request the page sent, in order. */
  asks: Ask[];
  /** The room's `rabbit` answers that reached the proxy. */
  answers: { reqId: string; handId: string; cards: string[] }[];
  /** How many hands the room has dealt since the page connected first. */
  deals: number;
  /** The hand the room shows now. */
  hand: string | null;
  toRoom: (raw: string) => void;
  toPage: (m: unknown) => void;
  /** Ends the connection, as a network that went away would. */
  cut: () => void;
  /** How many connections the page has opened. */
  opens: number;
}
interface Rules {
  /** A `rabbit` request from the page: true keeps it from the room. */
  ask?: (w: Wire, a: Ask) => boolean;
  /** The room dealt another hand (the state is already with the page). */
  deal?: (w: Wire) => void;
  /** The room's answer went to the page. */
  answered?: (w: Wire, a: Wire['answers'][number]) => void;
}

/** Puts a proxy on the page's table connection. */
async function wire(page: Page, rules: Rules): Promise<Wire> {
  let cur: { ws: WebSocketRoute; server: WebSocketRoute } | null = null;
  const w: Wire = {
    asks: [],
    answers: [],
    deals: 0,
    hand: null,
    toRoom: (raw) => cur?.server.send(raw),
    toPage: (m) => cur?.ws.send(JSON.stringify(m)),
    cut: () => {
      const c = cur;
      cur = null;
      void c?.server.close();
      void c?.ws.close();
    },
    opens: 0,
  };
  // Every toast the table shows, kept as it comes: one lasts 3.5 s, shorter than an assertion waits for it to go.
  await page.addInitScript(() => {
    const seen = new WeakSet<Element>();
    const shown: string[] = [];
    (window as unknown as { __toasts: string[] }).__toasts = shown;
    new MutationObserver(() => {
      for (const e of Array.from(document.querySelectorAll('[data-testid="table-stack"] [role="alert"]'))) {
        if (seen.has(e)) continue;
        seen.add(e);
        shown.push((e as HTMLElement).innerText || e.textContent || '?');
      }
    }).observe(document, { childList: true, subtree: true });
  });
  await page.routeWebSocket(/\/ws\/tables\//, (ws) => {
    const server = ws.connectToServer();
    const mine = { ws, server };
    cur = mine;
    w.opens++;
    server.onMessage((message) => {
      if (cur !== mine) return;
      ws.send(message);
      const m = JSON.parse(String(message)) as { t: string; reqId?: string; handId?: string; cards?: string[]; state?: { hand: { id: string } | null } };
      if (m.t === 'rabbit') {
        const a = { reqId: m.reqId!, handId: m.handId!, cards: m.cards! };
        w.answers.push(a);
        rules.answered?.(w, a);
      }
      if (m.t !== 'state' || !m.state?.hand) return;
      const dealt = w.hand !== null && m.state.hand.id !== w.hand;
      w.hand = m.state.hand.id;
      if (dealt) {
        w.deals++;
        rules.deal?.(w);
      }
    });
    ws.onMessage((message) => {
      if (cur !== mine) return;
      const raw = String(message);
      const m = JSON.parse(raw) as { t: string; reqId?: string; handId?: string };
      if (m.t === 'rabbit') {
        const a = { reqId: m.reqId!, handId: m.handId!, raw };
        w.asks.push(a);
        if (rules.ask?.(w, a)) return;
      }
      server.send(message);
    });
  });
  return w;
}

/** Both sit, and whoever is to act folds before the flop: the hand that has a rabbit hunt of five cards. */
async function foldedHand(a: Page, b: Page, table: string) {
  await sitWith(a, table, 1000);
  await sitWith(b, table, 1000);
  await expect(async () => {
    for (const p of [a, b]) {
      if (await fold(p).isVisible().catch(() => false)) return pressFold(p);
    }
    throw new Error('nobody to act yet');
  }).toPass({ timeout: 45_000 });
  await expect(a.getByTestId('rabbit-hunt')).toBeVisible();
}

/** Nothing of a rabbit hunt is drawn or said: no card, no word, no button still asking, no toast over the game. */
async function nothingOfIt(page: Page, label: string) {
  for (const id of ['rabbit-card', 'rabbit-label', 'rabbit-note', 'rabbit-failed', 'rabbit-expired', 'rabbit-panel']) await expect(page.getByTestId(id), `${label}: ${id}`).toHaveCount(0);
  await expect(page.locator('[data-testid="rabbit-hunt"]:is([data-phase="requesting"], [data-phase="error"])'), `${label}: still asking`).toHaveCount(0);
  // Not "none left by now" (the toast goes by itself): none shown at all since the table opened.
  expect(await page.evaluate(() => (window as unknown as { __toasts?: string[] }).__toasts), `${label}: a toast`).toEqual([]);
}

test('a rabbit hunt asked in time, its request reaching the room only after the next deal: the next hand starts from nothing, and the answer that comes is drawn nowhere; pressed twice, sent once; on a 320 px phone', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await signUp(browser, { mobile: true });
  const b = await signUp(browser);
  let held: Ask | null = null;
  const net = await wire(a.page, {
    ask: (_, x) => ((held = x), true),
    deal: (w) => {
      if (held) w.toRoom(held.raw);
      held = null;
    },
  });
  await foldedHand(a.page, b.page, 'e2e-rabbit-late');
  await a.page.setViewportSize({ width: 320, height: 568 });
  const ask = a.page.getByTestId('rabbit-hunt');
  // The icon, not the emoji.
  await expect(ask.locator('svg.lucide-rabbit')).toHaveCount(1);
  expect(await ask.innerText()).not.toMatch(/\p{Extended_Pictographic}/u);
  // The other player asks in time and sees the five cards on their own board.
  await b.page.getByTestId('rabbit-hunt').click();
  await expect(b.page.getByTestId('rabbit-card')).toHaveCount(5);
  const real = await cardsIn(b.page, '[data-testid="rabbit-card"]');

  await ask.tap();
  // Asked: the button is busy and takes no second press.
  await expect(ask).toBeDisabled();
  await expect(ask).toHaveAttribute('data-phase', 'requesting');
  await expect(ask).toContainText('카드 확인 중');
  await ask.tap({ force: true }).catch(() => {});
  await expect.poll(() => net.asks.length).toBe(1);
  await expect(a.page.getByTestId('rabbit-card')).toHaveCount(0);

  // The next hand is dealt, and only then does the request reach the room, which still answers it: nothing of it shows.
  await expect.poll(() => net.deals, { timeout: 20_000 }).toBe(1);
  await expect.poll(() => net.answers.length, { timeout: 10_000 }).toBe(1);
  expect(net.answers[0]).toMatchObject({ reqId: net.asks[0]!.reqId, handId: net.asks[0]!.handId, cards: real });
  expect(net.answers[0]!.handId).not.toBe(net.hand);
  await a.page.waitForTimeout(1_000);
  await nothingOfIt(a.page, 'after the deal');
  await expect(a.page.getByTestId('board').locator('.jc-card[data-card]')).toHaveCount(0);
  expect(net.asks).toHaveLength(1);
  expect(await widerThanDevice(a.page)).toBe(false);
  await a.page.screenshot({ path: 'test-results/rabbit-late-320.png', animations: 'disabled' });
});

test('a rabbit hunt whose request went wrong on the way: said on its hand as a failure, asked again with the same button as a new request for that hand, its cards shown on the board; the next deal takes all of it away', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  const net = await wire(a.page, {
    ask: (w, x) => {
      if (w.asks.length > 1) return false;
      w.toPage({ t: 'error', reqId: x.reqId, code: 'internal', message: 'lost on the way' });
      return true;
    },
  });
  await foldedHand(a.page, b.page, 'e2e-rabbit-lost');
  const ask = a.page.getByTestId('rabbit-hunt');
  await ask.click();
  // A failure with a way to ask again (not "too late", and not a toast over the game).
  await expect(ask).toHaveAttribute('data-phase', 'error');
  await expect(ask).toContainText('다시 시도');
  await expect(a.page.getByTestId('rabbit-failed')).toContainText('응답을 받지 못했습니다.');
  await expect(a.page.getByTestId('table-stack').getByRole('alert')).toHaveCount(0);
  await a.page.screenshot({ path: 'test-results/rabbit-failed-desktop.png', animations: 'disabled' });
  await ask.click();
  await expect(a.page.getByTestId('rabbit-card')).toHaveCount(5);
  await expect(a.page.getByTestId('rabbit-failed')).toHaveCount(0);
  expect(net.asks).toHaveLength(2);
  expect(net.asks[1]!.handId).toBe(net.asks[0]!.handId);
  expect(net.asks[1]!.reqId).not.toBe(net.asks[0]!.reqId);
  expect(net.answers).toEqual([expect.objectContaining({ reqId: net.asks[1]!.reqId, handId: net.asks[0]!.handId })]);
  await a.page.screenshot({ path: 'test-results/rabbit-retried-desktop.png', animations: 'disabled' });
  await expect.poll(() => net.deals, { timeout: 20_000 }).toBe(1);
  await nothingOfIt(a.page, 'the next hand');
});

test('a request the room refuses only after the next deal (an older game worker, or its time is up), or never answers at all: nothing is said or drawn for the hand before, then or after its wait', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  let held: Ask | null = null;
  const net = await wire(a.page, {
    ask: (_, x) => ((held = x), true),
    // What a room from before this change answers once the next hand is dealt.
    deal: (w) => held && w.toPage({ t: 'error', reqId: held.reqId, code: 'conflict', message: 'no finished hand to rabbit hunt' }),
  });
  await foldedHand(a.page, b.page, 'e2e-rabbit-old');
  await a.page.getByTestId('rabbit-hunt').click();
  const asked = Date.now();
  await expect.poll(() => net.deals, { timeout: 20_000 }).toBe(1);
  await nothingOfIt(a.page, 'refused after the deal');
  // Past the time a request is waited for (8 s): no failure is said for it either.
  await a.page.waitForTimeout(Math.max(0, asked + 9_500 - Date.now()));
  await nothingOfIt(a.page, 'after its wait');
  expect(net.asks).toHaveLength(1);
});

test('answers that come twice, for another hand, or unasked change nothing: the board shows the cards of its own hand’s answer, and an answer about a hand before is drawn nowhere in the hand played now', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  const fake = ['2c', '2d', '2h', '2s', '3c'];
  const net = await wire(a.page, {
    answered: (w, x) => {
      // The same answer again, the same hand with other cards, and an answer about some other hand.
      w.toPage({ t: 'rabbit', ...x });
      w.toPage({ t: 'rabbit', reqId: x.reqId, handId: x.handId, cards: fake });
      w.toPage({ t: 'rabbit', reqId: 'nobody-asked', handId: 'some-other-hand', cards: fake });
    },
    deal: (w) => {
      // After the deal: about the hand before, and about the hand played now, which nobody asked.
      for (const handId of [w.asks[0]?.handId, w.hand]) w.toPage({ t: 'rabbit', reqId: w.asks[0]?.reqId ?? 'x', handId, cards: fake });
      w.toPage({ t: 'chat', message: { id: 'mark', userId: 'x', nickname: 'mark', text: 'after-the-fakes', at: Date.now() } });
    },
  });
  await foldedHand(a.page, b.page, 'e2e-rabbit-dup');
  await b.page.getByTestId('rabbit-hunt').click();
  await expect(b.page.getByTestId('rabbit-card')).toHaveCount(5);
  const real = await cardsIn(b.page, '[data-testid="rabbit-card"]');
  await a.page.getByTestId('rabbit-hunt').click();
  await expect(a.page.getByTestId('rabbit-card')).toHaveCount(5);
  await expect.poll(() => net.answers.length).toBe(1);
  expect(await cardsIn(a.page, '[data-testid="rabbit-card"]')).toEqual(real);
  await expect(a.page.getByTestId('rabbit-note')).toContainText('래빗헌팅 결과');
  await expect(a.page.getByTestId('rabbit-note').locator('svg.lucide-rabbit')).toHaveCount(1);
  await expect(a.page.getByTestId('rabbit-label').locator('svg.lucide-rabbit')).toHaveCount(1);
  expect(net.asks).toHaveLength(1);

  // The next hand: the fakes went to the page before this state was drawn; its board holds no card at all.
  await expect.poll(() => net.deals, { timeout: 20_000 }).toBe(1);
  await expect(a.page.getByTestId('rabbit-card')).toHaveCount(0);
  await expect(a.page.getByTestId('board').locator('.jc-card[data-card]')).toHaveCount(0);
  await nothingOfIt(a.page, 'the next hand');
});

test('the connection drops with the rabbit request on it: the page reconnects with nothing of the hunt left, and does not send the request again', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  const net = await wire(a.page, {
    ask: (w) => {
      if (w.asks.length > 1) return false;
      w.cut();
      return true;
    },
  });
  await foldedHand(a.page, b.page, 'e2e-rabbit-drop');
  await a.page.getByTestId('rabbit-hunt').click();
  await expect.poll(() => net.opens, { timeout: 20_000 }).toBe(2);
  // On the new connection the hunt is gone: the button, if its hand is still up, is offered as new (or the next hand is
  // dealt), not still asking.
  await expect(a.page.locator('[data-testid="rabbit-hunt"]:is([data-phase="requesting"], [data-phase="error"])')).toHaveCount(0, { timeout: 15_000 });
  await nothingOfIt(a.page, 'reconnected');
  await a.page.waitForTimeout(3_000);
  expect(net.asks).toHaveLength(1);
  expect(net.answers).toHaveLength(0);
});

test('on two phones, a tablet, a laptop and a desktop: the HUD’s bars fit their card; figures asked for one seat never show in another’s card', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  await foldedHand(a.page, b.page, 'e2e-rabbit-sizes');

  // My own HUD, opened, on the same five screens.
  await seatOf(a.page, a.nickname).click();
  const card = a.page.getByTestId('player-card');
  const hud = card.getByTestId('seat-hud');
  await hud.getByTestId('seat-hud-more').click();
  for (const [width, height] of SCREENS) {
    await a.page.setViewportSize({ width, height });
    await expect.poll(() => expectHudBars(hud), `${width}`).toBe(8);
    expect(await widerThanDevice(a.page), `${width}`).toBe(false);
    const box = (await hud.boundingBox())!;
    expect(box.x, `${width}`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${width}`).toBeLessThanOrEqual(width);
    await a.page.screenshot({ path: `test-results/hud-bars-${width}x${height}.png`, animations: 'disabled' });
  }
  await a.page.setViewportSize({ width: 1440, height: 900 });
  await a.page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);

  // My figures answered late, after I have gone on to the other seat (private): they are not drawn into that card.
  const aId = await a.page.evaluate(async () => ((await (await fetch('/api/auth/me')).json()) as { id: string }).id);
  const mine = new RegExp(`/api/players/${aId}/hud`);
  await a.page.route(mine, async (route) => {
    await new Promise((done) => setTimeout(done, 1_500));
    await route.continue().catch(() => {});
  });
  const late = a.page.waitForResponse((r) => mine.test(r.url()));
  await seatOf(a.page, a.nickname).click();
  await expect(card).toContainText(a.nickname);
  await a.page.keyboard.press('Escape');
  await seatOf(a.page, b.nickname).click();
  await expect(card).toContainText(b.nickname);
  await expect(card.getByTestId('seat-hud-hidden')).toBeVisible();
  expect((await late).status()).toBe(200);
  await expect(card.getByTestId('seat-hud-hidden')).toBeVisible();
  await expect(a.page.getByTestId('seat-hud')).toHaveCount(0);
  await expect(a.page.locator('[data-fill]')).toHaveCount(0);
});

test('a refusal that comes only after the page gave the request up (its 20 s deadline swept it, the connection still alive and the next hand dealt): no toast, nothing of the hunt', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  let held: Ask | null = null;
  const net = await wire(a.page, { ask: (_, x) => ((held = x), true) });
  await foldedHand(a.page, b.page, 'e2e-rabbit-swept');
  await a.page.getByTestId('rabbit-hunt').click();
  const asked = Date.now();
  await expect.poll(() => net.asks.length).toBe(1);
  // Past the outbox's deadline (20 s from the press, swept on its 2 s tick), on the same connection: its pings were
  // answered by the room all along.
  await a.page.waitForTimeout(Math.max(0, asked + 24_000 - Date.now()));
  expect(net.opens).toBe(1);
  expect(net.deals).toBeGreaterThanOrEqual(1);
  net.toPage({ t: 'error', reqId: held!.reqId, code: 'internal', message: 'answered late' });
  // (A toast stays 3.5 s: one would still be up.)
  await a.page.waitForTimeout(1_000);
  await nothingOfIt(a.page, 'refused after the sweep');
  expect(net.asks).toHaveLength(1);
});
