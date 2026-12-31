/**
 * Local stand-in for the hosts members' profile pictures are on. The API calls it (AVATAR_SINK_URL, honoured outside
 * production only) with the picture's address in `x-avatar-url`; the answer follows the first word of the address's
 * last part (`https://img.test/ok-123`), and `GET /received?address=` tells how often, and with which headers, an
 * address was asked for. Plain JavaScript, because the browser tests' server (e2e/server.mjs) starts it too.
 */
import { createServer } from 'node:http';
import { crc32, deflateSync } from 'node:zlib';

/** A real picture, one colour, with an ellipse of another in it. */
function png(size, hue) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2], 8);
  const rows = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = Math.hypot(x - size / 2, y - size * 0.45) < size * 0.28;
      rows.set(inside ? [240, 220, 190] : [40 + (hue % 5) * 40, 60 + (hue % 3) * 50, 90 + (hue % 4) * 40], y * (size * 3 + 1) + 1 + x * 3);
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

export async function startPictureHost() {
  const asked = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/received') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(asked.filter((a) => a.address === url.searchParams.get('address'))));
      return;
    }
    const address = String(req.headers['x-avatar-url'] ?? '');
    if (url.pathname !== '/picture' || !address) {
      res.writeHead(400).end();
      return;
    }
    asked.push({ address, headers: req.headers });
    const last = new URL(address).pathname.split('/').pop() ?? '';
    const picture = { 'Content-Type': 'image/png', 'Set-Cookie': 'seen=1', 'X-From-Outside': '1' };
    switch (last.split('-')[0]) {
      case 'ok':
        return void res.writeHead(200, picture).end(png(160, crc32(last)));
      case 'moved':
        return void res.writeHead(302, { Location: `https://cdn.img.test/ok-${last}` }).end();
      case 'inside':
        return void res.writeHead(302, { Location: 'https://127.0.0.1/ok-inside' }).end();
      case 'page':
        return void res.writeHead(200, picture).end('<!doctype html><title>not a picture</title>');
      case 'large':
        return void res.writeHead(200, picture).end(Buffer.alloc(5 * 1024 * 1024 + 1));
      case 'back': // not there when first asked for
        return void (asked.filter((a) => a.address === address).length > 1 ? res.writeHead(200, picture).end(png(160, crc32(last))) : res.writeHead(404).end());
      case 'stuck': // begins, and never ends
        return void res.writeHead(200, picture).write(png(160, 0).subarray(0, 40));
      case 'busy':
        return void res.writeHead(503).end();
      default:
        return void res.writeHead(404).end();
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(undefined)));
  const at = server.address();
  if (!at || typeof at === 'string') throw new Error('picture host did not start');
  return {
    url: `http://127.0.0.1:${at.port}/picture`,
    close: () => new Promise((ok) => {
      server.close(() => ok());
      server.closeAllConnections();
    }),
  };
}
