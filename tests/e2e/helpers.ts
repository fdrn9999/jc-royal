import { test as base, expect, type Browser, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';

/**
 * Closes the contexts a test opened with browser.newContext() (signUp, admin) when it ends. The worker keeps one
 * browser for the whole run, so contexts left open kept polling and holding sockets, and about twenty tests in
 * Chrome failed page loads with net::ERR_INSUFFICIENT_RESOURCES.
 */
export const test = base.extend<{ closeContexts: void }>({
  closeContexts: [
    async ({ browser }, use) => {
      const before = new Set(browser.contexts());      await use();
      await Promise.all(browser.contexts().filter((c) => !before.has(c)).map((c) => c.close()));
    },
    { auto: true },
  ],
});

/** Meets the password policy (letter, digit, symbol, 8+). */
export const PASSWORD = 'Password123!';

let n = 0;
export function uid(prefix: string) {
  n += 1;
  return `${prefix}${Date.now().toString(36).slice(-5)}${n}`;
}

/**
 * Whether the page is wider than the phone. A mobile browser widens its layout to fit wide content (and
 * window.innerWidth grows with it), so this compares with the device width the context was opened with.
 */
export async function widerThanDevice(page: Page) {
  const width = page.viewportSize()!.width;
  return page.evaluate((w) => document.documentElement.scrollWidth > w + 1, width);
}

/** Each page's reads of who is signed in that have no answer yet: signUp counts them from the start. */
const looks = new WeakMap<Page, Set<Request>>();
function countLooks(page: Page) {
  const waiting = new Set<Request>();
  looks.set(page, waiting);
  page.on('request', (r) => {
    if (r.method() === 'GET' && new URL(r.url()).pathname === '/api/auth/me') waiting.add(r);
  });
  const ended = (r: Request) => void waiting.delete(r);
  page.on('requestfinished', ended).on('requestfailed', ended);
  // Those of a document the page has left are cut off, and nothing tells of their end.
  let next = false;
  page.on('response', (r) => {
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) next = true;
  });
  page.on('framenavigated', (f) => {
    if (!next || f !== page.mainFrame()) return;
    next = false;
    waiting.clear();
  });
}

/**
 * Another member signs in in this browser, as in another tab: their cookies replace those of the member signUp made.
 * The answer to a read of the member before renews that member's cookie, so one still on its way is waited for first.
 */
export async function switchMember(page: Page, cookies: Awaited<ReturnType<BrowserContext['cookies']>>) {
  await expect.poll(() => looks.get(page)!.size).toBe(0);
  await page.context().addCookies(cookies);
}

/**
 * Signs up through the real UI and lands on the lobby. `ref` opens a referral link (/register?ref=…) instead, and
 * `beforeSubmit` looks at the filled form before it is sent. `nick`: what the nickname starts with (8 letters at most:
 * a nickname is 16 at most, and the rest makes it unique). `asked`: a page for members opened first, signed out; the form
 * is reached from the sign-in page it turns into, and the new member lands on that page.
 */
export async function signUp(browser: Browser, opts: { mobile?: boolean; ref?: string; nick?: string; asked?: string; beforeSubmit?: (page: Page) => Promise<void> } = {}) {
  const ctx = await browser.newContext(opts.mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  countLooks(page);
  const nickname = uid(opts.nick ?? 'p');
  const local = opts.nick ? uid('p') : nickname;
  const email = `${local}@e2e.dev`;
  if (opts.asked) {
    await page.goto(opts.asked);
    await page.getByRole('link', { name: /^(회원가입|Sign up)$/ }).click();
    await expect(page).toHaveURL('/register');
  } else await page.goto(opts.ref ? `/register?ref=${encodeURIComponent(opts.ref)}` : '/register');
  // Split email field: local part + domain picker ("직접입력" for other domains).
  await page.getByLabel(/이메일 아이디|Email name/).fill(local);
  await page.getByLabel(/이메일 도메인|Email domain/).selectOption('__custom__');
  await page.getByLabel(/도메인 직접 입력|^Domain$/).fill('e2e.dev');
  // Email code step: outside production the API returns the code and the page shows it.
  await page.getByRole('button', { name: /^(인증번호 받기|Send code)$/ }).click();
  const code = ((await page.getByTestId('dev-code').textContent()) ?? '').match(/\d{6}/)?.[0];
  expect(code).toBeTruthy();
  await page.getByLabel(/^(인증번호|Verification code)$/).fill(code!);
  await page.getByRole('button', { name: /^(확인|Verify)$/ }).click();
  await expect(page.getByText(/^(인증 완료|Verified)$/)).toBeVisible();
  await page.getByLabel(/닉네임|Nickname/).fill(nickname);
  await page.getByLabel(/^(생년월일|Date of birth)$/).fill('1990-01-01');
  await page.getByLabel(/^(비밀번호|Password)$/).fill(PASSWORD);
  await page.getByLabel(/^(비밀번호 확인|Confirm password)$/).fill(PASSWORD);
  await page.getByLabel(/전체 동의|Agree to all/).check();
  await expect(page.getByText(/사용 가능한 닉네임|Nickname available/)).toBeVisible();
  await opts.beforeSubmit?.(page);
  await page.getByRole('button', { name: /회원가입|Create account/ }).click();
  await expect(page).toHaveURL(opts.asked ?? /\/$/);
  return { page, email, nickname };
}

/**
 * Clicks check or call when it is this page's turn. Returns true if it acted. The buttons stay disabled while this
 * page's last action waits for its answer: a click then would wait for them to come back, and once the answer passes
 * the turn on, they come back only after the other page acts — which the caller, waiting on this click, never gets to.
 * The answer can also come between the two looks: the button seen by the first is gone for the second, which would wait
 * for it in the same way. So that look has a limit, after which it is not this page's turn and the caller goes on.
 */
export async function checkOrCall(page: Page): Promise<boolean> {
  const bar = page.getByTestId('action-bar');
  if (!(await bar.isVisible().catch(() => false))) return false;
  const check = bar.getByRole('button', { name: /^(체크|Check)$/ });
  const call = bar.getByRole('button', { name: /^(콜|Call)/ });
  const button = (await check.isVisible().catch(() => false)) ? check : (await call.isVisible().catch(() => false)) ? call : null;
  if (!button || !(await button.isEnabled({ timeout: 2_000 }).catch(() => false))) return false;
  await button.click();
  await page.waitForTimeout(250);
  return true;
}

/**
 * Folds on this page, pressing until the press is heard. The action bar takes none in the 350 ms after it appears, so
 * that one meant for the buttons before is not an action, and says nothing about it: a test that sees the bar and
 * presses at once can be that early. A press that is heard disables the button until the room answers, so none that
 * was heard is pressed again. For a fold that faces a bet: where checking is free the first press only asks for a
 * second one, under another label.
 */
export async function pressFold(page: Page) {
  const live = page.getByTestId('action-bar').getByRole('button', { name: /^(폴드|Fold)/, disabled: false });
  await expect(async () => {
    if (await live.count()) await live.click({ timeout: 1_000 });
    await expect(live).toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
}

/** Plays one hand check/call to showdown, then both players stand up before the next hand and get their chips back. */
export async function playOneHand(a: Page, b: Page) {
  await expect(async () => {
    (await checkOrCall(a)) || (await checkOrCall(b));
    await expect(a.getByText(/승리|Winner/).first()).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 60_000 });
  const before = await Promise.all([a, b].map((p) => balanceOf(p)));
  for (const p of [a, b]) await standUp(p);
  for (const [i, p] of [a, b].entries()) await expect.poll(() => balanceOf(p), { timeout: 45_000 }).toBeGreaterThan(before[i]!);
}

/**
 * Stands up from the table. While this page's hand is still being played, standing up folds it, so the button asks
 * first and the answer is yes; folded, all in or between hands, it stands up at once. Should the hand end while it
 * asks, the question goes away and the button is pressed again.
 */
export async function standUp(page: Page) {
  const leave = page.getByTestId('leave');
  const fold = page.getByTestId('leave-fold');
  await leave.click();
  const asked = await fold.waitFor({ timeout: 1_000 }).then(
    () => true,
    () => false,
  );
  if (asked && !(await fold.click({ timeout: 2_000 }).then(() => true, () => false))) await leave.click();
}

/**
 * Opens a table the player still sits at and stands up. Until the table's first state is here the page does not know of
 * the seat: the same button only leads to the lobby then, and the seat stays taken for the next test.
 */
export async function returnAndStandUp(page: Page, tableId: string) {
  await page.goto(`/table/${tableId}`);
  await expect(page.getByTestId('leave')).toHaveAccessibleName(/^(일어서기|Stand up)$/);
  await standUp(page);
}

/** Moves a range input the way a drag does (React only sees an input event from the native value setter). */
export async function setRange(range: Locator, value: number) {
  await range.evaluate((el, v) => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(v));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

/** Opens the table's buy-in dialog and sits down with the given amount. */
export async function sitWith(page: Page, tableId: string, buyIn: number) {
  await page.goto(`/table/${tableId}?sit=1`);
  const confirm = page.getByTestId('buyin-confirm');
  await expect(confirm).toBeVisible();
  await setRange(page.getByRole('dialog').locator('input[type="range"]'), buyIn);
  await expect(confirm).toContainText(buyIn.toLocaleString('en-US'));
  await confirm.click();
  await expect(confirm).toHaveCount(0);
}

/** Wallet balance as reported by the server for this page's session. */
export async function balanceOf(page: Page): Promise<number> {
  return page.evaluate(async () => ((await (await fetch('/api/auth/me')).json()) as { balance: number }).balance);
}

/**
 * Sets synced settings of the account signed in on this page, as another device would (they are the account's, not the
 * device's); the page shows them once it reads the account's settings, on its next load at the latest.
 */
export async function setAccountPrefs(page: Page, prefs: Record<string, unknown>) {
  const status = await page.evaluate(async (p) => {
    const me = (await (await fetch('/api/auth/me')).json()) as { id: string };
    const s = (await (await fetch(`/api/me/settings?for=${me.id}`)).json()) as { epoch: number; rev: number };
    const body = { user: me.id, epoch: s.epoch, base: s.rev, prefs: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, { v, ago: 0 }])) };
    const r = await fetch('/api/me/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return r.status;
  }, prefs);
  expect(status).toBe(200);
}

/**
 * My cards on a seat in the order they were dealt (the order the room and the show buttons go by), read off the table,
 * which draws them with the higher rank on the left: each is the card over its show button (show-card-N), so the show
 * buttons must be up.
 */
export function dealtCards(page: Page, seat: string): Promise<string[]> {
  return page.evaluate((seat) => {
    const root = document.querySelector(`[data-testid=${seat}]`)!;
    const cards = Array.from(root.querySelectorAll('.jc-card[data-card]')).map((c) => ({ card: c.getAttribute('data-card')!, x: c.getBoundingClientRect().left + c.getBoundingClientRect().width / 2 }));
    return [0, 1].map((n) => {
      const b = root.querySelector(`[data-testid=show-card-${n}], [data-testid=shown-card-${n}]`)!.getBoundingClientRect();
      const x = b.left + b.width / 2;
      return cards.reduce((best, c) => (Math.abs(c.x - x) < Math.abs(best.x - x) ? c : best)).card;
    });
  }, seat);
}

/**
 * A HUD's bars as they are drawn (apps/web SeatHud): every share shown has one, 4 to 6 px high, filled as far as the
 * number beside it says (a dash: an idle track with nothing in it; 0%: an empty one), inside its cell. The sample and
 * AF have none, and AF is never a percentage. Returns how many shares were looked at.
 */
export async function expectHudBars(hud: Locator) {
  const seen = await hud.evaluate((root) => {
    const cells = Array.from(root.querySelectorAll<HTMLElement>('[data-testid^="seat-hud-"][data-small]'));
    return {
      strays: root.querySelectorAll('[data-testid="seat-hud-hands"] [data-fill], [data-testid="seat-hud-af"] [data-fill]').length,
      af: root.querySelector('[data-testid="seat-hud-af"]')?.textContent ?? null,
      titles: root.querySelectorAll('[title]').length,
      cells: cells.map((cell) => {
        const id = cell.dataset.testid!;
        const bar = cell.querySelector<HTMLElement>(`[data-testid="${id}-bar"]`);
        const fill = bar?.firstElementChild as HTMLElement | null;
        const track = bar?.getBoundingClientRect();
        const box = cell.getBoundingClientRect();
        return {
          id,
          text: cell.querySelector('dd')?.textContent ?? '',
          small: cell.dataset.small,
          mark: bar?.dataset.fill ?? null,
          height: track?.height ?? 0,
          width: track?.width ?? 0,
          filled: fill ? fill.getBoundingClientRect().width : 0,
          gold: fill ? fill.className.includes('gold') : null,
          inside: !!track && track.left >= box.left - 0.5 && track.right <= box.right + 0.5,
        };
      }),
    };
  });
  expect(seen.strays).toBe(0);
  expect(seen.titles).toBe(0);
  if (seen.af !== null) expect(seen.af).not.toContain('%');
  expect(seen.cells.length).toBeGreaterThanOrEqual(3);
  for (const c of seen.cells) {
    expect(c.mark, c.id).not.toBeNull();
    expect(c.height, c.id).toBeGreaterThanOrEqual(4);
    expect(c.height, c.id).toBeLessThanOrEqual(6);
    expect(c.width, c.id).toBeGreaterThan(40);
    expect(c.inside, c.id).toBe(true);
    if (c.text === '—') {
      expect(c.mark, c.id).toBe('none');
      expect(c.filled, c.id).toBe(0);
      continue;
    }
    expect(c.text, c.id).toMatch(/^\d+(\.\d)?%$/);
    const share = Number(c.text.replace('%', ''));
    expect(Number(c.mark), c.id).toBe(share);
    // The page was drawn with its animations at rest or still running: the end of the bar is where the number says.
    expect(Math.abs(c.filled - (c.width * share) / 100), c.id).toBeLessThanOrEqual(1);
    if (share > 0) expect(c.gold, c.id).toBe(c.small === 'true');
  }
  return seen.cells.length;
}
