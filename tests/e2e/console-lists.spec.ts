import { expect, type Browser, type Page } from '@playwright/test';
import { ADMIN, adminLogin, sql } from './analytics-helpers';
import { PASSWORD, signUp, test } from './helpers';
import { promoteSql } from '../support/grants';

async function operator(browser: Browser) {
  const op = await signUp(browser);
  sql(promoteSql(`email = '${op.email}'`));
  return adminLogin(browser, op.email);
}

/** Sensitive changes ask for the password again unless it was confirmed a few minutes ago. */
async function reauthIfAsked(page: Page) {
  const prompt = page.getByTestId('reauth-confirm');
  if (await prompt.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)) {
    await page.getByRole('dialog').getByLabel(/^(비밀번호|Password)$/).fill(PASSWORD);
    await prompt.click();
  }
}

/** A member with `n` referrals held for review (`<tag>-r1` is the newest), made straight in the database. */
function heldReferrals(tag: string, n: number) {
  const now = Date.now();
  const user = (id: string, nick: string) => `('${id}', '${id}@e2e.dev', '${nick}', 'x', ${now}, ${now})`;
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  sql(
    `INSERT INTO users (id, email, nickname, password_hash, created_at, updated_at) VALUES ${[user(tag, `${tag}_top`), ...ids.map((i) => user(`${tag}-${i}`, `${tag}_${i}`))].join(', ')};` +
      `INSERT INTO referrals (id, code, referrer_id, invitee_id, status, referrer_status, invitee_status, policy_version, referrer_amount, invitee_amount, min_hands, email_hash, failure_code, created_at, updated_at) VALUES ` +
      `${ids.map((i) => `('${tag}-r${i}', '${tag}', '${tag}', '${tag}-${i}', 'review', 'pending', 'pending', 1, 1000, 1000, 0, '${tag}-${i}', 'burst', ${now - i * 1000}, ${now})`).join(', ')}`,
  );
}
const tagOf = (letter: string) => `${letter}${Date.now().toString(36).slice(-6)}`;
const row = (page: Page, id: string) => page.locator(`[data-referral="${id}"]`);

async function reject(page: Page, id: string) {
  await row(page, id).getByTestId('referral-reject').click();
  await page.getByTestId('referral-act').getByRole('textbox').fill('e2e not a new member');
  await page.getByTestId('referral-act-confirm').click();
  await reauthIfAsked(page);
}

test('the review queue keeps its filters and its page after a refused and an applied decision, and goes back a page when the last row of one is gone', async ({ browser }) => {
  test.setTimeout(150_000);
  const page = await operator(browser);
  const tag = tagOf('q');
  heldReferrals(tag, 52);

  await page.goto(`${ADMIN}/referrals?user=${tag}`);
  await page.getByTestId('referral-filter-status').selectOption('review');
  await expect(row(page, `${tag}-r1`)).toBeVisible();
  await page.getByTestId('referral-list-pager').getByTestId('page-next').click();
  await expect(row(page, `${tag}-r51`)).toBeVisible();
  await expect(row(page, `${tag}-r1`)).toHaveCount(0);

  // Refused by the server: said, and the queue stays where it was.
  await page.route(`**/api/admin/referrals/${tag}-r51/reject`, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: 'try again' } }) }), { times: 1 });
  await reject(page, `${tag}-r51`);
  await expect(page.getByTestId('referral-feedback')).toBeVisible();
  await expect(page.getByTestId('referral-filter-status')).toHaveValue('review');
  await expect(row(page, `${tag}-r52`)).toBeVisible();

  await reject(page, `${tag}-r51`);
  await expect(row(page, `${tag}-r51`)).toHaveCount(0);
  await expect(page.getByTestId('referral-filter-status')).toHaveValue('review');
  await expect(row(page, `${tag}-r52`)).toBeVisible();

  // The only row left on this page: the page before it is next, not an empty list.
  await reject(page, `${tag}-r52`);
  await expect(row(page, `${tag}-r50`)).toBeVisible();
  await expect(page.getByTestId('referral-filter-status')).toHaveValue('review');
});

test('"Show list" of a top referrer starts at their first referral and names them in the search box', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await operator(browser);
  const many = tagOf('m');
  const other = tagOf('f');
  heldReferrals(many, 52);
  // Enough to be among the top referrers whatever other tests left in the database.
  heldReferrals(other, 60);

  await page.goto(`${ADMIN}/referrals?user=${many}`);
  await expect(row(page, `${many}-r1`)).toBeVisible();
  await page.getByTestId('referral-list-pager').getByTestId('page-next').click();
  await expect(row(page, `${many}-r52`)).toBeVisible();

  await page.getByTestId('referral-top').getByRole('row').filter({ hasText: `${other}_top` }).getByTestId('referral-top-pick').click();
  await expect(row(page, `${other}-r1`)).toBeVisible();
  await expect(row(page, `${many}-r52`)).toHaveCount(0);
  await expect(page.getByTestId('referral-filter-user')).toHaveValue(other);
});

test('the page’s own refresh reads the lists under it again, with the filters kept', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await operator(browser);
  const tag = tagOf('n');
  heldReferrals(tag, 1);
  await page.goto(`${ADMIN}/referrals`);
  await page.getByTestId('referral-filter-status').selectOption('review');
  await expect(row(page, `${tag}-r1`)).toBeVisible();
  const later = tagOf('l');
  heldReferrals(later, 1);
  await page.getByTestId('referral-reload').click();
  await expect(row(page, `${later}-r1`)).toBeVisible();
  await expect(page.getByTestId('referral-filter-status')).toHaveValue('review');

  /** Which of these the page asks for again when its refresh button is pressed. */
  const readAgain = async (path: string, button: string, lists: string[]) => {
    await page.goto(`${ADMIN}${path}`);
    await expect(page.getByTestId(button)).toBeVisible();
    await page.waitForLoadState('networkidle');
    const asked = new Set<string>();
    const note = (r: { url: () => string }) => {
      const hit = lists.find((l) => new URL(r.url()).pathname === l);
      if (hit) asked.add(hit);
    };
    page.on('request', note);
    await page.getByTestId(button).click();
    await expect.poll(() => [...asked].sort()).toEqual([...lists].sort());
    page.off('request', note);
  };
  await readAgain('/economy/refill', 'refill-reload', ['/api/admin/refill/stats', '/api/admin/refill/claims']);
  await readAgain('/bots', 'bots-reload', ['/api/admin/bots/accounts', '/api/admin/bots/events']);
});

test('a list that could not be read says so, and not that there is nothing', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await operator(browser);
  const lists = ['referrals/list', 'refill/claims', 'bots/events', 'bots/accounts'];
  for (const l of lists) {
    await page.route((u) => u.pathname === `/api/admin/${l}`, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'e2e' } }) }));
  }
  for (const [path, panels] of [['/referrals', 1], ['/economy/refill', 1], ['/bots', 2]] as const) {
    await page.goto(`${ADMIN}${path}`);
    await expect(page.getByTestId('retry')).toHaveCount(panels);
    await expect(page.getByTestId('list-empty')).toHaveCount(0);
  }
  await expect(page.getByRole('heading', { name: /봇 계정|Bot accounts/ })).not.toContainText('0');
  await page.screenshot({ path: 'test-results/console-lists-failed.png', fullPage: true });
});

test('figures keep the period they were read for when another period cannot be read', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await operator(browser);
  await page.route((u) => u.pathname.startsWith('/api/admin/') && u.searchParams.get('days') === '30', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'e2e' } }) }));
  const title = (n: number) => page.getByRole('heading', { name: new RegExp(`최근 ${n}일|last ${n} days`, 'i') });
  for (const [path, button] of [
    ['/referrals', 'referral-days-30'],
    ['/economy/refill', 'refill-days-30'],
    ['/tables/time-bank', 'tb-days-30'],
    ['/bots', 'bots-days-30'],
  ] as const) {
    await page.goto(`${ADMIN}${path}`);
    await expect(title(7)).toBeVisible();
    await page.getByTestId(button).click();
    await expect(page.getByTestId('retry').first()).toBeVisible();
    await expect(title(7)).toBeVisible();
    await expect(title(30)).toHaveCount(0);
  }
});
