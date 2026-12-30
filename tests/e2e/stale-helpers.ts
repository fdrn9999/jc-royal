import type { Page, Request } from '@playwright/test';

/**
 * Holds the answer to every request `match` picks until `release`. The request itself reaches the server at once, so
 * the answer is of the moment it was asked. `release(status)` answers with that error instead of the server's own.
 */
export async function hold(page: Page, match: (r: Request) => boolean) {
  const asked: string[] = [];
  let release!: (status?: number) => void;
  const released = new Promise<number | undefined>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      if (!match(route.request())) return route.fallback();
      asked.push(route.request().url());
      const response = await route.fetch();
      const status = await released;
      const answer = status ? { status, contentType: 'application/json', body: '{"error":{"code":"internal","message":"held"}}' } : { response };
      // A page that gave the request up takes no answer.
      await route.fulfill(answer).catch(() => undefined);
    },
  );
  return { asked, release };
}

/** Long enough for an answer just released to be read and drawn (nothing on the page may show it). */
export const settle = (page: Page) => page.waitForTimeout(500);

/** A tapped push: the open page goes to `url` in place (lib/push-nav.ts). */
export const tapPush = (page: Page, url: string) =>
  page.evaluate((u) => void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'jc-navigate', url: u } })), url);

/** A request by the page's member that the page itself knows nothing of. */
export async function call<T>(page: Page, path: string, body: unknown = {}): Promise<T> {
  return page.evaluate(
    async ([p, b]) => {
      const r = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`);
      return (await r.json()) as T;
    },
    [path, body] as const,
  );
}
