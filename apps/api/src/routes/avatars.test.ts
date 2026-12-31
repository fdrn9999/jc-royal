// A member's picture, given to other members from our own address (routes/avatars.ts).
import { avatarPath, MEMBER_HEADER } from '@jc/types';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { sha256 } from '../lib/crypto';
import { png } from '../lib/test-pictures';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from '../lib/test-sqlite';

beforeAll(loadSqlite);

const ORIGIN = 'https://jc.test';
const ADDRESS = 'https://img.test/me.png';

let db: SqliteDb;
let outside: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;
/** What the data centre keeps: like the real one, it takes no answer marked private or no-store and says nothing. */
let kept: Map<string, { response: Response; seconds: number }>;

async function get(path: string, session: string | null = 'viewer', vars: Record<string, string> = {}): Promise<Response> {
  const later: Promise<unknown>[] = [];
  const bindings = { DB: d1Of(db), ENVIRONMENT: 'test', ALLOWED_ORIGINS: `${ORIGIN},https://second.test`, ADMIN_ORIGIN: 'https://admin.other.test', APP_ORIGIN: ORIGIN, INTERNAL_SECRET: 'test-secret', ...vars };
  const ctx = { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException: () => undefined, props: {} };
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: session ? { cookie: `jc_sid=${session}`, [MEMBER_HEADER]: session } : {} }), bindings as unknown as Env, ctx as unknown as ExecutionContext);
  await Promise.all(later);
  return r;
}

const setAddress = (address: string | null, id = 'owner') => db.prepare('UPDATE users SET avatar_url = ?1 WHERE id = ?2').run(address, id);
const path = (address = ADDRESS, id = 'owner') => avatarPath(id, address)!;
const picture = () => new Response(png(40, 30) as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'text/html', 'set-cookie': 'a=b', 'cache-control': 'max-age=99999999' } });
const limits = () => db.prepare(`SELECT key, count FROM rate_limits`).all();

beforeEach(async () => {
  db = migratedDb();
  const now = Date.now();
  for (const id of ['owner', 'viewer', 'third']) {
    db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, 'x')`).run(id);
    db.prepare(`INSERT INTO sessions (id, user_id, token_hash, kind, reauth_at, created_at, last_seen_at, expires_at) VALUES (?1, ?1, ?2, 'user', ?3, ?3, ?3, ?4)`).run(id, await sha256(id), now, now + 3_600_000);
  }
  setAddress(ADDRESS);
  outside = vi.fn(async () => picture());
  vi.stubGlobal('fetch', outside);
  kept = new Map();
  vi.stubGlobal('caches', {
    open: async () => ({
      match: async (key: string) => kept.get(key)?.response.clone(),
      put: async (key: string, response: Response) => {
        const rule = response.headers.get('cache-control') ?? '';
        if (!/private|no-store/.test(rule)) kept.set(key, { response, seconds: Number(/max-age=(\d+)/.exec(rule)?.[1]) });
      },
    }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/avatars/:userId', () => {
  it('gives the picture with headers of our own', async () => {
    const r = await get(path());
    expect(r.status).toBe(200);
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([...png(40, 30)]);
    expect(Object.fromEntries(['content-type', 'cache-control', 'content-security-policy', 'cross-origin-resource-policy', 'x-content-type-options', 'set-cookie'].map((h) => [h, r.headers.get(h)]))).toEqual({
      'content-type': 'image/png',
      'cache-control': 'private, max-age=3600',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
      'set-cookie': null,
    });
  });

  it('asks the outside host once for all members, and counts only that against the viewer', async () => {
    const sizes = [];
    for (const viewer of ['viewer', 'third', 'owner', 'viewer']) sizes.push((await (await get(path(), viewer)).arrayBuffer()).byteLength);
    expect(new Set(sizes)).toEqual(new Set([png(40, 30).length]));
    expect(outside).toHaveBeenCalledTimes(1);
    expect([...kept.values()].map((k) => k.seconds)).toEqual([86_400]);
    expect([...kept.keys()][0]).not.toContain('img.test');
    expect(limits()).toEqual([{ key: 'avatar:viewer', count: 1 }]);
  });

  it('shows a changed picture at once, and lets the browser keep an old path only briefly', async () => {
    await get(path());
    setAddress('https://img.test/new.png');
    const r = await get(path());
    expect(outside.mock.calls.map((c) => c[0])).toEqual([ADDRESS, 'https://img.test/new.png']);
    expect(r.headers.get('cache-control')).toBe('private, max-age=60');
  });

  it('is for signed-in members', async () => {
    const r = await get(path(), null);
    expect(r.status).toBe(401);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(outside).not.toHaveBeenCalled();
  });

  it('has nothing for a member without a picture, an unknown one or one who is not active', async () => {
    await get(path());
    setAddress(null, 'third');
    expect((await get('/api/avatars/third')).status).toBe(404);
    expect((await get('/api/avatars/nobody')).status).toBe(404);
    db.exec(`UPDATE users SET status = 'suspended' WHERE id = 'owner'`);
    const r = await get(path());
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it.each([
    ['stays', () => new Response('<svg/>'), 600],
    ['passes', () => new Response(null, { status: 503 }), 60],
  ])('remembers a failure that %s, without an answer the browser keeps', async (_, answer, seconds) => {
    outside.mockImplementation(async () => answer());
    for (const viewer of ['viewer', 'third']) {
      const r = await get(path(), viewer);
      expect(r.status).toBe(404);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
    expect(outside).toHaveBeenCalledTimes(1);
    expect([...kept.values()].map((k) => k.seconds)).toEqual([seconds]);
  });

  it('lets the member themself try a failed address again, for everyone', async () => {
    outside.mockImplementationOnce(async () => new Response('<svg/>'));
    expect((await get(path())).status).toBe(404);
    expect((await get(path(), 'owner')).status).toBe(200);
    expect((await get(path())).status).toBe(200);
    expect(outside).toHaveBeenCalledTimes(2);
  });

  it('does not ask our own hosts', async () => {
    for (const host of ['jc.test', 'x.jc.test', 'second.test', 'admin.other.test']) {
      setAddress(`https://${host}/a.png`);
      expect((await get(path(`https://${host}/a.png`))).status).toBe(404);
    }
    expect(outside).not.toHaveBeenCalled();
  });

  it('answers from the copy it has just made', async () => {
    const copied = png(41, 31);
    const store = await caches.open('avatars-1');
    vi.stubGlobal('caches', {
      open: async () => ({ put: store.put, match: async (key: string) => (kept.has(key) ? new Response(copied as Uint8Array<ArrayBuffer>, kept.get(key)!.response) : undefined) }),
    });
    expect([...new Uint8Array(await (await get(path())).arrayBuffer())]).toEqual([...copied]);
  });

  it('does not lose a picture to a failure that comes in after it', async () => {
    let refuse = () => {};
    outside.mockImplementationOnce(() => new Promise((ok) => (refuse = () => ok(new Response(null, { status: 403 })))));
    const late = get(path());
    await vi.waitFor(() => expect(outside).toHaveBeenCalledTimes(1));
    expect((await get(path(), 'third')).status).toBe(200);
    refuse();
    expect((await late).status).toBe(200);
    expect((await get(path())).status).toBe(200);
    expect(outside).toHaveBeenCalledTimes(2);
  });

  it('nor to one that is kept at the same moment', async () => {
    const store = await caches.open('avatars-1');
    let goOn = () => {};
    const putting = vi.fn((_key: string, r: Response) => (r.headers.get('content-type') ? null : new Promise<void>((ok) => (goOn = ok))));
    vi.stubGlobal('caches', { open: async () => ({ match: store.match, put: async (key: string, r: Response) => (await putting(key, r), store.put(key, r)) }) });
    outside.mockImplementationOnce(async () => new Response(null, { status: 403 }));
    const late = get(path());
    await vi.waitFor(() => expect(putting).toHaveBeenCalledTimes(1));
    expect((await get(path(), 'third')).status).toBe(200);
    goOn();
    await late;
    expect((await get(path())).status).toBe(200);
    expect(outside).toHaveBeenCalledTimes(2);
  });

  it('works without the copies, and says so in the log without the address', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('caches', { open: async () => Promise.reject(new Error(`no room for ${ADDRESS}`)) });
    expect((await get(path())).status).toBe(200);
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain('img.test');
  });

  it('asks a viewer to come back when too many of their pictures are still on the way', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('caches', { open: async () => Promise.reject(new Error('none')) });
    outside.mockImplementation(async () => new Response(png(10, 10, 4 * 1024 * 1024) as Uint8Array<ArrayBuffer>));
    expect((await get(path(), 'third')).status).toBe(200);
    expect((await get(path(), 'third')).status).toBe(200);
    const r = await get(path(), 'third');
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('5');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect((await get(path())).status).toBe(200);
  });

  it('stops asking for a viewer who asks for too many new pictures', async () => {
    const start = Date.now();
    db.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 600)').run('avatar:viewer', start - (start % 60_000));
    vi.spyOn(Date, 'now').mockReturnValue(start);
    const r = await get(path());
    expect(r.status).toBe(429);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(kept.size).toBe(0);
    expect((await get(path(), 'third')).status).toBe(200);
    expect((await get(path())).status).toBe(200);
  });

  it('uses the local picture host of the tests, after the same checks and never in production', async () => {
    const AVATAR_SINK_URL = 'http://127.0.0.1:9/avatars';
    await get(path(), 'viewer', { AVATAR_SINK_URL });
    expect(outside.mock.calls[0]![0]).toBe(AVATAR_SINK_URL);
    expect(new Headers(outside.mock.calls[0]![1].headers).get('x-avatar-url')).toBe(ADDRESS);
    kept.clear();
    await get(path(), 'viewer', { AVATAR_SINK_URL, ENVIRONMENT: 'production' });
    expect(outside.mock.calls[1]![0]).toBe(ADDRESS);
    kept.clear();
    await get(path(), 'viewer', { AVATAR_SINK_URL: 'https://img.other/avatars' });
    expect(outside.mock.calls[2]![0]).toBe(ADDRESS);
    setAddress('https://127.0.0.1/a.png');
    await get(path(), 'viewer', { AVATAR_SINK_URL });
    expect(outside).toHaveBeenCalledTimes(3);
  });
});

describe('where members see each other', () => {
  const json = async (url: string, session = 'viewer') => {
    const r = await get(url, session);
    expect(r.status, url).toBe(200);
    return r.json();
  };

  it.each([
    ['friends', () => db.exec(`INSERT INTO friendships (user_a, user_b, requester_id, status, accepted_at) VALUES ('owner', 'viewer', 'owner', 'accepted', 1)`), '/api/friends'],
    ['a friend request', () => db.exec(`INSERT INTO friendships (user_a, user_b, requester_id, status) VALUES ('owner', 'viewer', 'owner', 'pending')`), '/api/friends'],
    ['a player card', () => undefined, '/api/players/owner/card'],
    ['a post', () => db.exec(`INSERT INTO posts (id, author_id, title, body) VALUES ('p', 'owner', 'title', 'body')`), '/api/board/posts/p'],
    ['a note on a player', () => db.exec(`INSERT INTO player_notes (user_id, subject_id, color) VALUES ('viewer', 'owner', 'red')`), '/api/me/player-notes'],
  ])('gives our own path in %s', async (_, prepare, url) => {
    prepare();
    const text = JSON.stringify(await json(url));
    expect(text).toContain(`"avatarUrl":"${path()}"`);
    expect(text).not.toContain('img.test');
  });

  it('gives the member their own address for the form, and the path for the picture beside it', async () => {
    expect(await json('/api/auth/me', 'owner')).toMatchObject({ avatarUrl: ADDRESS, avatarSrc: path() });
    expect(await json('/api/auth/me', 'third')).toMatchObject({ avatarUrl: null, avatarSrc: null });
  });
});
