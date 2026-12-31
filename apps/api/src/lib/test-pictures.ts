// The first bytes of small pictures, for the tests of lib/avatar.ts and routes/avatars.ts.
const text = (s: string) => [...s].map((ch) => ch.charCodeAt(0));
const be = (n: number, size: number) => Array.from({ length: size }, (_, i) => (n / 256 ** (size - 1 - i)) & 255);
const le = (n: number, size: number) => be(n, size).reverse();
export const box = (type: string, ...body: number[][]) => {
  const bytes = body.flat();
  return [...be(bytes.length + 8, 4), ...text(type), ...bytes];
};
const riff = (chunk: string, body: number[]) =>
  new Uint8Array([...text('RIFF'), ...le(body.length + 12, 4), ...text('WEBP'), ...text(chunk), ...le(body.length, 4), ...body]);

export const png = (w: number, h: number, extra = 0) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be(13, 4), ...text('IHDR'), ...be(w, 4), ...be(h, 4), 8, 6, 0, 0, 0, ...new Array<number>(extra).fill(0)]);

/** A GIF whose screen is `w` x `h` and whose first frame is `fw` x `fh`, after a comment and a colour table. */
export const gif = (w: number, h: number, fw = w, fh = h) =>
  new Uint8Array([
    ...text('GIF89a'), ...le(w, 2), ...le(h, 2), 0x80, 0, 0, 0, 0, 0, 255, 255, 255,
    0x21, 0xfe, 3, ...text('abc'), 0,
    0x2c, 0, 0, 0, 0, ...le(fw, 2), ...le(fh, 2), 0, 2, 0,
  ]);

/** A JPEG with a segment before its size that itself holds something looking like one. */
export const jpeg = (w: number, h: number) =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xe1, ...be(11, 2), 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 0xff, 0xff, 0xc2, ...be(17, 2), 8, ...be(h, 2), ...be(w, 2), 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

export const webpLossy = (w: number, h: number) => riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...le(w, 2), ...le(h, 2)]);
export const webpLossless = (w: number, h: number) => riff('VP8L', [0x2f, ...le((w - 1) | ((h - 1) << 14), 4)]);
export const webpExtended = (w: number, h: number) => riff('VP8X', [0, 0, 0, 0, ...le(w - 1, 3), ...le(h - 1, 3)]);

/** An AVIF with one `ispe` box for each size given (tiles, transparency and the picture itself have one each). */
export const avif = (sizes: [number, number][], major = 'avif') =>
  new Uint8Array([
    ...box('ftyp', text(major), be(0, 4), text('mif1avif')),
    ...box('meta', be(0, 4), box('iprp', box('ipco', ...sizes.map(([w, h]) => box('ispe', be(0, 4), be(w, 4), be(h, 4)))))),
    ...box('mdat', [0]),
  ]);
