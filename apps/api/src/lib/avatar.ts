/**
 * Members' profile pictures, read from the address they saved and given to other members from our own (routes/avatars.ts).
 * What comes from outside is only bytes: their type and size are read from the bytes themselves.
 */
import type { Env } from '../env';
import { sha256 } from './crypto';

export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
/** Drawn at 80 px at most, but a browser unpacks all of it: 25 million pixels are 100 MB. */
const MAX_PIXELS = 25_000_000;
const MAX_REDIRECTS = 3;
/** For the whole of it: every redirect, the headers and the bytes. */
const READ_MS = 5_000;
/** All requests of one isolate share its memory: how much of outside pictures they may hold together, and one viewer's. */
const MAX_HELD_BYTES = 24 * 1024 * 1024;
const MAX_VIEWER_BYTES = 2 * MAX_PICTURE_BYTES;

export interface PictureInfo {
  type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif';
  width: number;
  height: number;
}

/** Type and size as the file's own first bytes give them, or null if it is none of the types we show. */
export function pictureInfo(b: Uint8Array): PictureInfo | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ascii = (at: number, size: number) => String.fromCharCode(...b.subarray(at, at + size));
  const found = (type: PictureInfo['type'], width: number, height: number): PictureInfo | null => (width > 0 && height > 0 ? { type, width, height } : null);
  try {
    if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
      return ascii(12, 4) === 'IHDR' ? found('image/png', view.getUint32(16), view.getUint32(20)) : null;
    }
    if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return gifSize(view, found);
    if (view.getUint16(0) === 0xffd8) return jpegSize(view, found);
    if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
      const u24 = (at: number) => view.getUint16(at, true) | (view.getUint8(at + 2) << 16);
      switch (ascii(12, 4)) {
        case 'VP8 ':
          return found('image/webp', view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
        case 'VP8L': {
          const bits = view.getUint32(21, true);
          return found('image/webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
        }
        case 'VP8X':
          return found('image/webp', u24(24) + 1, u24(27) + 1);
      }
      return null;
    }
    if (ascii(4, 4) === 'ftyp') return avifSize(view, ascii, found);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e; // the file ends before its size
  }
  return null;
}

type Found = (type: PictureInfo['type'], width: number, height: number) => PictureInfo | null;

/** The screen, or the first frame where that is larger: browsers make the screen as large as it. */
function gifSize(view: DataView, found: Found) {
  const table = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let at = 13 + table(view.getUint8(10));
  while (view.getUint8(at) === 0x21) {
    at += 2;
    while (view.getUint8(at) !== 0) at += view.getUint8(at) + 1;
    at += 1;
  }
  if (view.getUint8(at) !== 0x2c) return null;
  const u16 = (i: number) => view.getUint16(i, true);
  return found('image/gif', Math.max(u16(6), u16(at + 1) + u16(at + 5)), Math.max(u16(8), u16(at + 3) + u16(at + 7)));
}

function jpegSize(view: DataView, found: Found) {
  for (let at = 2; ; ) {
    if (view.getUint8(at) !== 0xff) return null;
    const marker = view.getUint8(at + 1);
    if (marker === 0xff) at += 1;
    // No length behind these: a decoder goes on right after them. No ordinary file has one before its size.
    else if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd9)) return null;
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return found('image/jpeg', view.getUint16(at + 7), view.getUint16(at + 5));
    else at += 2 + view.getUint16(at + 2);
  }
}

/** Boxes at the top of a file: an ordinary one has three or four. */
const MAX_BOXES = 16;

/** A still AVIF: the largest size named in its `meta` box (tiles and transparency have their own beside the picture's). */
function avifSize(view: DataView, ascii: (at: number, size: number) => string, found: Found) {
  const brands = ascii(8, Math.min(view.getUint32(0), 256) - 8);
  if (!brands.includes('avif') || brands.startsWith('avis')) return null;
  let width = 0;
  let height = 0;
  for (let at = 0, boxes = 0; at < view.byteLength; boxes++) {
    let size = view.getUint32(at);
    if (size === 0) size = view.byteLength - at; // up to the end of the file
    else if (size === 1) size = view.getUint32(at + 8) * 2 ** 32 + view.getUint32(at + 12);
    const type = ascii(at + 4, 4);
    // `moov` holds a moving picture, with a size of its own that is not the one read here.
    if (size < 8 || boxes === MAX_BOXES || type === 'moov') return null;
    if (type === 'meta') {
      for (let i = at + 8; i < at + size - 15; i++) {
        if (view.getUint32(i) !== 0x69737065) continue; // 'ispe'
        width = Math.max(width, view.getUint32(i + 8));
        height = Math.max(height, view.getUint32(i + 12));
      }
    }
    at += size;
  }
  return found('image/avif', width, height);
}

/** The address as a URL if a picture may be read from it: a public host's name, https, nothing of our own. */
function targetOf(address: string, ownHosts: string[]): URL | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  const labels = url.hostname.split('.');
  const top = labels.at(-1)!;
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  // An IPv4 address, however it was written, is four numbers here; an IPv6 one is in brackets.
  if (labels.length < 2 || labels.includes('') || !/^[a-z][a-z0-9-]*$/.test(top)) return null;
  if (['localhost', 'local', 'internal', 'invalid'].includes(top) || url.hostname.endsWith('.home.arpa')) return null;
  return ownHosts.some((own) => url.hostname === own || url.hostname.endsWith(`.${own}`)) ? null : url;
}

export const addressAllowed = (address: string, ownHosts: string[]) => targetOf(address, ownHosts) !== null;

/** `lasting`: this address will not do until somebody changes something. `passing`: it may work in a minute. */
export type ReadResult = { result: 'picture'; type: string; bytes: Uint8Array<ArrayBuffer> } | { result: 'lasting' | 'passing' } | { result: 'busy' };
export type Get = (url: string, init: RequestInit) => Promise<Response>;

/** What one request holds of a picture. `until`: a request cut off by its caller never says it is done. */
export interface Held {
  viewer: string;
  bytes: number;
  until: number;
}
const holding = new Set<Held>();
/** From before a picture is read until it is with the copies. */
export function hold(viewer: string): Held {
  const held = { viewer, bytes: 0, until: Date.now() + READ_MS + 5_000 };
  holding.add(held);
  return held;
}
export const release = (held: Held) => holding.delete(held);

function noRoom(viewer: string): boolean {
  let all = 0;
  let own = 0;
  for (const h of holding) {
    if (h.until < Date.now()) holding.delete(h);
    else {
      all += h.bytes;
      if (h.viewer === viewer) own += h.bytes;
    }
  }
  return all > MAX_HELD_BYTES || own > MAX_VIEWER_BYTES;
}

/**
 * Cloudflare puts the address of whoever made our request into these headers, unless the Worker sets them. This is the
 * address it uses itself between two sites.
 */
const NO_VIEWER = '2a06:98c0:3600::103';
const HEADERS = {
  accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif',
  'user-agent': 'Mozilla/5.0 (compatible; avatar-fetch)',
  'cf-connecting-ip': NO_VIEWER,
  'x-forwarded-for': NO_VIEWER,
  'x-real-ip': NO_VIEWER,
};

/** Reads the picture at a member's address, checking every address on the way to it. */
export async function readPicture(address: string, ownHosts: string[], get: Get, held: Held): Promise<ReadResult> {
  const signal = AbortSignal.timeout(READ_MS);
  try {
    let next = address;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const url = targetOf(next, ownHosts);
      if (!url) return { result: 'lasting' };
      const res = await get(url.href, { headers: HEADERS, redirect: 'manual', cache: 'no-store', signal });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel();
        if (!URL.canParse(location, url.href)) return { result: 'lasting' };
        next = new URL(location, url.href).href;
        continue;
      }
      if (res.status !== 200 || !res.body) {
        await res.body?.cancel();
        return { result: res.status >= 500 || res.status === 408 || res.status === 429 ? 'passing' : 'lasting' };
      }
      return await readBody(res.body, Number(res.headers.get('content-length')), held);
    }
    return { result: 'lasting' };
  } catch {
    // Not reached, cut off or too slow: the host's side, and what it says about it is of no use to anybody here.
    return { result: 'passing' };
  }
}

async function readBody(body: ReadableStream<Uint8Array>, announced: number, held: Held): Promise<ReadResult> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  held.bytes = 0;
  let tooLarge = announced > MAX_PICTURE_BYTES;
  while (!tooLarge) {
    const { done, value } = await reader.read();
    if (done) break;
    held.bytes += value.length;
    tooLarge = held.bytes > MAX_PICTURE_BYTES;
    if (!tooLarge && noRoom(held.viewer)) {
      await reader.cancel();
      return { result: 'busy' };
    }
    chunks.push(value);
  }
  if (tooLarge) {
    await reader.cancel();
    return { result: 'lasting' };
  }
  const bytes = new Uint8Array(held.bytes);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  const info = pictureInfo(bytes);
  return info && info.width * info.height <= MAX_PIXELS ? { result: 'picture', type: info.type, bytes } : { result: 'lasting' };
}

/**
 * Development and tests only: the outside hosts are a local one (tests/support/picture-host.mjs) that gets the real
 * address in a header. Never in production, and only on 127.0.0.1.
 */
export function pictureGetter(env: Env): Get {
  const sink = env.AVATAR_SINK_URL;
  if (!sink || env.ENVIRONMENT === 'production' || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/[A-Za-z0-9/_-]*$/.test(sink)) return (url, init) => fetch(url, init);
  return (url, init) => fetch(sink, { ...init, headers: { ...(init.headers as Record<string, string>), 'x-avatar-url': url } });
}

/** How long one data centre keeps what it read, in seconds. */
const KEEP = { picture: 86_400, lasting: 600, passing: 60 };
const RESULT = 'x-picture-result';

/** The data centre's own copies: for each address its picture, or else that there was none. Without them every view is read from outside: slower, not wrong. */
export class PictureCopies {
  private constructor(private readonly key: string) {}

  static async of(address: string, origin: string): Promise<PictureCopies> {
    return new PictureCopies(`${origin}/api/avatars/copies/${await sha256(address)}`);
  }

  // Two names: whichever of two requests ends last, a failure takes nothing away from a picture.
  private name = (result: string) => (result === 'picture' ? this.key : `${this.key}?failed`);

  async read(): Promise<{ result: 'picture'; type: string; body: ReadableStream | null } | { result: 'lasting' | 'passing' } | null> {
    try {
      const cache = await caches.open('avatars-1');
      const hit = await cache.match(this.name('picture'));
      if (hit) return { result: 'picture', type: hit.headers.get('content-type')!, body: hit.body };
      const failed = await cache.match(this.name('failed'));
      return failed ? { result: failed.headers.get(RESULT) === 'passing' ? 'passing' : 'lasting' } : null;
    } catch (e) {
      console.warn('profile picture copy not read', (e as Error).name);
      return null;
    }
  }

  async write(read: Exclude<ReadResult, { result: 'busy' }>): Promise<void> {
    const headers = { [RESULT]: read.result, 'cache-control': `public, max-age=${KEEP[read.result]}`, ...(read.result === 'picture' && { 'content-type': read.type }) };
    try {
      await (await caches.open('avatars-1')).put(this.name(read.result), new Response(read.result === 'picture' ? read.bytes : null, { headers }));
    } catch (e) {
      console.warn('profile picture copy not kept', (e as Error).name);
    }
  }
}
