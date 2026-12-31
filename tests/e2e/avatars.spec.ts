// Profile pictures: saved as an address, shown from our own (apps/api/src/routes/avatars.ts). The hosts they are on are
// a local stand-in here (tests/support/picture-host.mjs), which answers by the first word of the address's last part.
import { expect, type Locator, type Page } from '@playwright/test';
import { signUp, sitWith, test, uid } from './helpers';
import { openRoom } from './showdown-helpers';

const address = (kind: string) => `https://img.test/${uid(`${kind}-`)}`;

/** Fills in the picture's address on My Page and saves it. */
async function savePicture(page: Page, url: string) {
  const form = page.getByTestId('me-panel-account').locator('form').first();
  await form.getByLabel('프로필 이미지 URL (https)').fill(url);
  await form.getByRole('button', { name: '저장', exact: true }).click();
  await expect(form.getByText('저장되었습니다.')).toBeVisible();
}

/** The picture itself is there, read from our own address, not just an element for it. */
async function expectPicture(within: Locator) {
  const img = within.locator('img').first();
  await expect(img).toHaveAttribute('src', /^\/api\/avatars\//);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(160);
}

/** Every request of the page that left our own origin for a picture's host. */
function outsideRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).hostname.endsWith('img.test')) seen.push(r.url());
  });
  return seen;
}

test('a saved picture is shown from our own address, to its member and to others', async ({ browser }) => {
  const [owner, viewer] = await Promise.all([signUp(browser), signUp(browser)]);
  const seen = [owner.page, viewer.page].map(outsideRequests);
  await owner.page.goto('/me?tab=account');
  await savePicture(owner.page, address('ok'));
  await expectPicture(owner.page.getByTestId('me-header'));
  await expect(owner.page.getByTestId('avatar-failed')).toHaveCount(0);

  const { id } = await (await owner.page.request.get('/api/auth/me')).json();
  await viewer.page.goto(`/players/${id}`);
  await expectPicture(viewer.page.locator('main'));
  expect(seen.flat()).toEqual([]);
});

test('at a table too, and a page shows no picture from anywhere else', async ({ browser }) => {
  const [owner, viewer] = await Promise.all([signUp(browser), signUp(browser)]);
  const seen = [owner.page, viewer.page].map(outsideRequests);
  await owner.page.goto('/me?tab=account');
  await savePicture(owner.page, address('ok'));
  const table = await openRoom(owner.page);
  await sitWith(owner.page, table, 500);
  await viewer.page.goto(`/table/${table}`);
  for (const p of [owner.page, viewer.page]) await expectPicture(p.getByTestId('seat-0'));
  expect(seen.flat()).toEqual([]);

  const refused = await viewer.page.evaluate(
    (src) =>
      new Promise<string>((ok) => {
        document.addEventListener('securitypolicyviolation', (e) => ok(e.effectiveDirective), { once: true });
        const img = new Image();
        img.onload = () => ok('shown');
        img.src = src;
      }),
    address('ok'),
  );
  expect(refused).toBe('img-src');
});

test('without a picture that can be shown there are initials, and My Page says what is needed', async ({ browser }) => {
  const { page, nickname } = await signUp(browser);
  await page.goto('/me?tab=account');
  await savePicture(page, address('gone'));
  const header = page.getByTestId('me-header');
  await expect(header.getByText(nickname.slice(0, 2), { exact: true })).toBeVisible();
  await expect(header.locator('img')).toHaveCount(0);
  await expect(page.getByTestId('avatar-failed')).toContainText('PNG·JPEG·GIF·WebP·AVIF');

  await savePicture(page, address('ok'));
  await expectPicture(header);
  await expect(page.getByTestId('avatar-failed')).toHaveCount(0);
});

test('saving the same address again looks for the picture again', async ({ browser }) => {
  const { page } = await signUp(browser);
  await page.goto('/me?tab=account');
  const url = address('back');
  await savePicture(page, url);
  await expect(page.getByTestId('avatar-failed')).toBeVisible();
  await savePicture(page, url);
  await expectPicture(page.getByTestId('me-header'));
  await expect(page.getByTestId('avatar-failed')).toHaveCount(0);
});

test('a picture that failed is tried again, from a minute to a quarter of an hour later', async ({ browser }) => {
  const [owner, { page }] = await Promise.all([signUp(browser), signUp(browser)]);
  const saved = await owner.page.request.patch('/api/auth/me', { data: { avatarUrl: address('ok') }, headers: { origin: new URL(owner.page.url()).origin } });
  expect(saved.ok()).toBe(true);
  const { id } = await saved.json();
  let refused = 0;
  await page.route('**/api/avatars/**', (r) => (refused < 4 ? (refused++, r.fulfill({ status: 404, json: { error: 'not_found' } })) : r.continue()));
  await page.clock.install();
  await page.goto(`/players/${id}`);
  const main = page.locator('main');
  await expect(main.getByText(owner.nickname.slice(0, 2).toUpperCase(), { exact: true }).first()).toBeVisible();
  await expect(main.locator('img')).toHaveCount(0);
  // The server keeps a failure for up to ten minutes: the last try comes after that.
  for (const [i, wait] of ['01:05', '02:05', '04:05'].entries()) {
    await expect.poll(() => refused).toBe(i + 1);
    await expect(main.locator('img')).toHaveCount(0);
    await page.clock.fastForward(wait);
  }
  await expect.poll(() => refused).toBe(4);
  await expect(main.locator('img')).toHaveCount(0);
  await page.clock.fastForward('08:05');
  await expectPicture(main);
});
