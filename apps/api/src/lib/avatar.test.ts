// What counts as a profile picture, where it may come from and how it is read (lib/avatar.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Held, MAX_PICTURE_BYTES, addressAllowed, hold, pictureInfo, readPicture, release } from './avatar';
import { avif, box, gif, jpeg, png, webpExtended, webpLossless, webpLossy } from './test-pictures';

const OWN = ['play.test', 'admin.play.test'];
const body = (bytes: Uint8Array) => bytes as Uint8Array<ArrayBuffer>;

afterEach(() => void vi.useRealTimers());

describe('pictureInfo', () => {
  it.each([
    ['image/png', png(300, 200)],
    ['image/gif', gif(300, 200)],
    ['image/jpeg', jpeg(300, 200)],
    ['image/webp', webpLossy(300, 200)],
    ['image/webp', webpLossless(300, 200)],
    ['image/webp', webpExtended(300, 200)],
    ['image/avif', avif([[300, 200]])],
  ])('reads type and size of %s from its first bytes', (type, bytes) => {
    expect(pictureInfo(bytes)).toEqual({ type, width: 300, height: 200 });
  });

  it('reads a real WebP file', () => {
    // The first bytes of packages/ui/assets/logo-128.webp.
    const file = '524946469223000057454250565038580a000000100000007f00007f0000414c50489b090000010c';
    expect(pictureInfo(Uint8Array.from(file.match(/../g)!, (hex) => parseInt(hex, 16)))).toEqual({ type: 'image/webp', width: 128, height: 128 });
  });

  it('takes the larger of the sizes a file names', () => {
    expect(pictureInfo(gif(10, 10, 9000, 8000))).toMatchObject({ width: 9000, height: 8000 });
    expect(pictureInfo(avif([[64, 64], [9000, 8000]]))).toMatchObject({ width: 9000, height: 8000 });
  });

  it.each([
    ['an SVG', '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'],
    ['a page', '<!doctype html><title>x</title>'],
    ['nothing', ''],
  ])('does not take %s', (_, content) => {
    expect(pictureInfo(new TextEncoder().encode(content))).toBeNull();
  });

  it('does not take a file that ends before its size', () => {
    for (const whole of [png(300, 200), jpeg(300, 200), gif(300, 200), webpLossy(300, 200), webpLossless(300, 200), webpExtended(300, 200), avif([[300, 200]])]) {
      expect(pictureInfo(whole.slice(0, 14))).toBeNull();
    }
    expect(pictureInfo(jpeg(300, 200).slice(0, 18))).toBeNull();
    expect(pictureInfo(avif([]))).toBeNull();
    expect(pictureInfo(avif([[300, 200]], 'avis'))).toBeNull();
  });

  it.each([0x00, 0x01, 0xd0, 0xd7, 0xd8, 0xd9])('does not take a JPEG with a marker before its size that has no length (%i)', (marker) => {
    const file = new Uint8Array(66_000);
    file.set([0xff, 0xd8, 0xff, marker, ...jpeg(9000, 8000).slice(2)]);
    // Where the next marker would be if the two bytes behind this one (0xffe1) were its length: another size.
    file.set(jpeg(300, 200).slice(15), 4 + 0xffe1);
    expect(pictureInfo(file)).toBeNull();
  });

  it('reads all of an AVIF file: a second size, a moving picture, the last box without a length', () => {
    const still = [...avif([[300, 200]], 'mif1')];
    expect(pictureInfo(new Uint8Array(still))).toEqual({ type: 'image/avif', width: 300, height: 200 });
    expect(pictureInfo(new Uint8Array([...still, 0, 0, 0, 0, ...new TextEncoder().encode('mdat'), 1, 2, 3]))).toMatchObject({ width: 300 });
    expect(pictureInfo(new Uint8Array([...still, 0, 0, 0, 1, ...new TextEncoder().encode('mdat'), 0, 0, 0, 0, 0, 0, 0, 17, 1]))).toMatchObject({ width: 300 });
    expect(pictureInfo(new Uint8Array([...still, ...box('moov', [0])]))).toBeNull();
    expect(pictureInfo(new Uint8Array([...still, ...avif([[9000, 8000]]).slice(24)]))).toMatchObject({ width: 9000, height: 8000 });
  });

  it('gives up on a file of very many boxes', () => {
    const many = Array.from({ length: 100 }, () => box('free')).flat();
    expect(pictureInfo(new Uint8Array([...avif([[300, 200]]), ...many]))).toBeNull();
  });
});

describe('addressAllowed', () => {
  it.each(['https://img.test/a.png', 'https://img.test:443/a.png', 'https://IMG.test/a?b=c#d', 'https://notplay.test/a.png'])('takes %s', (address) => {
    expect(addressAllowed(address, OWN)).toBe(true);
  });

  it.each([
    'http://img.test/a.png', 'https://img.test:8443/a.png', 'https://me@img.test/a.png', 'https://me:pw@img.test/a.png', 'data:image/png;base64,AAAA', 'not an address',
    'https://127.0.0.1/a.png', 'https://2130706433/a.png', 'https://0x7f.1/a.png', 'https://127.0.0.1./a.png', 'https://[::1]/a.png', 'https://[::ffff:7f00:1]/a.png',
    'https://localhost/a.png', 'https://localhost./a.png', 'https://a.localhost/a.png', 'https://printer/a.png', 'https://a.local/a.png', 'https://a.internal/a.png',
    'https://router.home.arpa/a.png', 'https://a.invalid/a.png', 'https://img.test./a.png', 'https://img..test/a.png',
    'https://play.test/a.png', 'https://PLAY.test/a.png', 'https://play.test./a.png', 'https://admin.play.test/a.png', 'https://x.play.test/a.png',
  ])('does not take %s', (address) => {
    expect(addressAllowed(address, OWN)).toBe(false);
  });
});

describe('readPicture', () => {
  let held: Held;
  beforeEach(() => void (held = hold('viewer')));
  afterEach(() => void release(held));

  const answers = (...list: (Response | (() => Response | Promise<Response>))[]) => {
    const asked: { url: string; init: RequestInit }[] = [];
    const get = async (url: string, init: RequestInit) => {
      asked.push({ url, init });
      const next = list[asked.length - 1];
      if (!next) throw new Error('asked once too often');
      return typeof next === 'function' ? next() : next;
    };
    return { asked, get };
  };
  const to = (location: string, status = 302) => new Response(null, { status, headers: { location } });

  it('gives the bytes with the type they really have', async () => {
    const bytes = png(300, 200, 50);
    const { get } = answers(new Response(body(bytes), { headers: { 'content-type': 'text/html' } }));
    const read = await readPicture('https://img.test/a.png', OWN, get, held);
    expect(read).toMatchObject({ result: 'picture', type: 'image/png' });
    expect(read.result === 'picture' && [...read.bytes]).toEqual([...bytes]);
  });

  it('asks without anything of the viewer, past the shared cache, and does not follow by itself', async () => {
    const { asked, get } = answers(new Response(body(png(1, 1))));
    await readPicture('https://img.test/a.png', OWN, get, held);
    const headers = new Headers(asked[0]!.init.headers);
    expect(asked[0]!.init).toMatchObject({ redirect: 'manual', cache: 'no-store' });
    expect(asked[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect([...headers.keys()].sort()).toEqual(['accept', 'cf-connecting-ip', 'user-agent', 'x-forwarded-for', 'x-real-ip']);
    for (const name of ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip']) expect(headers.get(name), name).toBe('2a06:98c0:3600::103');
  });

  it('follows up to three redirects, relative ones too', async () => {
    const { asked, get } = answers(to('/b.png'), to('https://cdn.test/c.png', 301), to('//cdn2.test/d.png', 307), new Response(body(png(1, 1))));
    expect((await readPicture('https://img.test/a.png', OWN, get, held)).result).toBe('picture');
    expect(asked.map((a) => a.url)).toEqual(['https://img.test/a.png', 'https://img.test/b.png', 'https://cdn.test/c.png', 'https://cdn2.test/d.png']);
    const four = answers(to('/1'), to('/2'), to('/3'), to('/4'), new Response(body(png(1, 1))));
    expect((await readPicture('https://img.test/a.png', OWN, four.get, held)).result).toBe('lasting');
    expect(four.asked).toHaveLength(4);
  });

  it.each(['http://img.test/b.png', 'https://127.0.0.1/b.png', 'https://play.test/b.png', 'https://play.test./b.png', 'http://[', 'file:///etc/hosts'])('does not follow a redirect to %s', async (location) => {
    const { asked, get } = answers(to(location));
    expect((await readPicture('https://img.test/a.png', OWN, get, held)).result).toBe('lasting');
    expect(asked).toHaveLength(1);
  });

  it('asks nobody about an address that is not allowed', async () => {
    const { asked, get } = answers();
    expect((await readPicture('https://127.0.0.1/a.png', OWN, get, held)).result).toBe('lasting');
    expect(asked).toHaveLength(0);
  });

  it.each([
    [404, 'lasting'], [410, 'lasting'], [403, 'lasting'], [302, 'lasting'],
    [408, 'passing'], [429, 'passing'], [500, 'passing'], [503, 'passing'],
  ])('tells a failure that stays from one that passes: %i is %s', async (status, result) => {
    const { get } = answers(new Response(null, { status }));
    expect((await readPicture('https://img.test/a.png', OWN, get, held)).result).toBe(result);
  });

  it('calls a host that cannot be reached or stops halfway a failure that passes', async () => {
    const away = answers(() => Promise.reject(new TypeError('no route')));
    expect((await readPicture('https://img.test/a.png', OWN, away.get, held)).result).toBe('passing');
    const half = answers(new Response(new ReadableStream({ pull: (ctl) => ctl.error(new TypeError('gone')) })));
    expect((await readPicture('https://img.test/a.png', OWN, half.get, held)).result).toBe('passing');
  });

  it('refuses what is not a picture, or one too large to draw', async () => {
    for (const bytes of [new TextEncoder().encode('<svg/>'), png(20_000, 20_000)]) {
      const { get } = answers(new Response(body(bytes)));
      expect((await readPicture('https://img.test/a.png', OWN, get, held)).result).toBe('lasting');
    }
  });

  it('takes a file of exactly the limit and stops reading a larger one, announced or not', async () => {
    const chunk = body(png(10, 10, 1024 * 1024 - 29));
    const source = (chunks: number, seen: { given: number; cancelled: boolean }) =>
      new ReadableStream<Uint8Array<ArrayBuffer>>({
        pull: (ctl) => (seen.given === chunks ? ctl.close() : (seen.given++, ctl.enqueue(chunk))),
        cancel: () => void (seen.cancelled = true),
      }, { highWaterMark: 0 });
    const exact = { given: 0, cancelled: false };
    expect(MAX_PICTURE_BYTES).toBe(5 * chunk.length);
    expect((await readPicture('https://img.test/a.png', OWN, answers(new Response(source(5, exact))).get, held)).result).toBe('picture');
    const long = { given: 0, cancelled: false };
    expect((await readPicture('https://img.test/a.png', OWN, answers(new Response(source(100, long))).get, held)).result).toBe('lasting');
    expect(long).toEqual({ given: 6, cancelled: true });
    const announced = { given: 0, cancelled: false };
    const res = new Response(source(100, announced), { headers: { 'content-length': String(MAX_PICTURE_BYTES + 1) } });
    expect((await readPicture('https://img.test/a.png', OWN, answers(res).get, held)).result).toBe('lasting');
    expect(announced).toEqual({ given: 0, cancelled: true });
  });

  it('holds only so much at once, and has room again when the others are done', async () => {
    const chunk = body(png(10, 10, 4 * 1024 * 1024));
    const ends: (() => void)[] = [];
    const slow = () => {
      let sent = false;
      return new Response(new ReadableStream<Uint8Array<ArrayBuffer>>({
        pull: (ctl) => (sent ? new Promise<void>((done) => ends.push(() => (ctl.close(), done()))) : void ((sent = true), ctl.enqueue(chunk))),
      }, { highWaterMark: 0 }));
    };
    const places = Array.from({ length: 8 }, (_, i) => hold(`viewer-${i}`));
    const reads = places.map((held) => readPicture('https://img.test/a.png', OWN, answers(slow()).get, held));
    await vi.waitFor(() => expect(ends).toHaveLength(5));
    const refused = (await Promise.all(reads.map((r) => Promise.race([r.then((x) => x.result), new Promise((done) => setTimeout(done, 20, 'reading'))])))).filter((r) => r !== 'reading');
    expect(refused).toEqual(['busy', 'busy', 'busy']);
    ends.forEach((end) => end());
    expect((await Promise.all(reads)).filter((r) => r.result === 'picture')).toHaveLength(5);
    // Read is not gone: they are in memory until whoever asked lets go of them.
    const next = hold('viewer-9');
    expect((await readPicture('https://img.test/a.png', OWN, answers(new Response(chunk)).get, next)).result).toBe('busy');
    places.forEach(release);
    expect((await readPicture('https://img.test/a.png', OWN, answers(new Response(chunk)).get, next)).result).toBe('picture');
    release(next);
  });

  it('leaves room for others when one viewer asks for many', async () => {
    const chunk = body(png(10, 10, 4 * 1024 * 1024));
    const read = (held: Held) => readPicture('https://img.test/a.png', OWN, answers(new Response(chunk)).get, held);
    const places = [hold('one'), hold('one'), hold('one'), hold('other')];
    const results: string[] = [];
    for (const held of places) results.push((await read(held)).result);
    places.forEach(release);
    expect(results).toEqual(['picture', 'picture', 'busy', 'picture']);
  });
});
