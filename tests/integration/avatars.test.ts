// Profile pictures from our own address (apps/api/src/routes/avatars.ts) on the real runtime: read from a local
// stand-in for the hosts they are on (tests/support/picture-host.mjs), kept by the runtime's own cache.
import { avatarPath, type MeDto } from '@jc/types';
import { beforeAll, describe, expect, it } from 'vitest';
import { Client, newUser, uniq } from '../support/client';
import type { Asked } from '../support/picture-host.mjs';

type User = Awaited<ReturnType<typeof newUser>>;

let owner: User;
let viewer: User;
let other: User;
beforeAll(async () => {
  [owner, viewer, other] = await Promise.all([newUser(), newUser(), newUser()]);
});

const cookieOf = (u: User) => u.client.cookieHeader();
const view = (path: string, u?: User) => fetch(`${process.env.TEST_BASE_URL}${path}`, { headers: u ? { cookie: cookieOf(u) } : {} });
async function asked(address: string): Promise<Asked[]> {
  const url = new URL(process.env.TEST_PICTURE_HOST!);
  return (await fetch(`${url.origin}/received?address=${encodeURIComponent(address)}`)).json() as Promise<Asked[]>;
}
/** Saves an address nobody else uses, whose last part starts with `kind` (what the stand-in answers). */
async function save(kind: string): Promise<{ address: string; path: string }> {
  const address = `https://img.test/${uniq(`${kind}-`)}`;
  const r = await owner.client.req<MeDto>('PATCH', '/api/auth/me', { avatarUrl: address });
  expect(r.status).toBe(200);
  const path = avatarPath(owner.me.id, address)!;
  expect(r.body).toMatchObject({ avatarUrl: address, avatarSrc: path });
  return { address, path };
}
/** Views until a view is answered from the copy (it is kept after the answer), and says how often the host was asked. */
async function untilKept(address: string, path: string): Promise<number> {
  for (let i = 0; i < 20; i++) {
    const before = (await asked(address)).length;
    await (await view(path, viewer)).arrayBuffer();
    if (before > 0 && (await asked(address)).length === before) return before;
  }
  throw new Error('no copy was ever used');
}

describe('profile pictures', () => {
  it('are read from their host once and given to every member from here', async () => {
    const { address, path } = await save('ok');
    const first = await view(path, viewer);
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('image/png');
    expect(first.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(first.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(first.headers.get('x-content-type-options')).toBe('nosniff');
    expect(first.headers.get('x-from-outside')).toBeNull();
    expect(first.headers.get('set-cookie') ?? '').not.toContain('seen=');
    const bytes = Buffer.from(await first.arrayBuffer());
    expect(bytes.subarray(1, 4).toString()).toBe('PNG');

    const times = await untilKept(address, path);
    const second = await view(path, other);
    expect(second.status).toBe(200);
    expect(second.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await second.arrayBuffer()).equals(bytes)).toBe(true);
    expect(await asked(address)).toHaveLength(times);
  });

  it('say nothing to the host about who looks', async () => {
    const { address, path } = await save('ok');
    const r = await fetch(`${process.env.TEST_BASE_URL}${path}`, { headers: { cookie: cookieOf(viewer), referer: 'https://jc-royal.site/tables/x', 'x-forwarded-for': '203.0.113.9', 'cf-connecting-ip': '203.0.113.9', 'x-real-ip': '203.0.113.9', 'accept-language': 'ko' } });
    expect(r.status).toBe(200);
    const [{ headers }] = (await asked(address)) as [Asked];
    for (const name of ['cookie', 'referer', 'origin', 'accept-language']) expect(headers[name], name).toBeUndefined();
    expect(headers['cf-connecting-ip'] ?? '2a06:98c0:3600::103').toBe('2a06:98c0:3600::103');
    expect(JSON.stringify(headers)).not.toContain('203.0.113.9');
  });

  it('follow a redirect to another public host, and no other', async () => {
    const moved = await save('moved');
    expect((await view(moved.path, viewer)).status).toBe(200);
    const inside = await save('inside');
    expect((await view(inside.path, viewer)).status).toBe(404);
    expect(await asked(inside.address)).toHaveLength(1);
    expect(await asked('https://127.0.0.1/ok-inside')).toHaveLength(0);
  });

  it.each(['page', 'large', 'gone', 'busy'])('that cannot be shown (%s) are not asked for at every view, except by their own member', async (kind) => {
    const { address, path } = await save(kind);
    const r = await view(path, viewer);
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const times = await untilKept(address, path);
    expect((await view(path, other)).status).toBe(404);
    expect(await asked(address)).toHaveLength(times);
    expect((await view(path, owner)).status).toBe(404);
    expect(await asked(address)).toHaveLength(times + 1);
  });

  it('are not waited for longer than five seconds', async () => {
    const { address, path } = await save('stuck');
    const start = Date.now();
    expect((await view(path, viewer)).status).toBe(404);
    expect(Date.now() - start).toBeGreaterThan(4_000);
    expect(Date.now() - start).toBeLessThan(12_000);
    expect(await untilKept(address, path)).toBeLessThan(3);
  });

  it('are for signed-in members only, and gone when the address is taken out', async () => {
    const { path } = await save('ok');
    expect((await view(path)).status).toBe(401);
    expect((await view(path, viewer)).status).toBe(200);
    expect((await owner.client.req<MeDto>('PATCH', '/api/auth/me', { avatarUrl: null })).body.avatarSrc).toBeNull();
    expect((await view(path, viewer)).status).toBe(404);
    expect((await new Client().get(path)).status).toBe(401);
  });
});
