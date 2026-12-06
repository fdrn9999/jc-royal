// Makes packages/ui/assets/felt-texture.webp: the table cloth's grain, drawn here from a seeded random source (no
// photo, no third-party art), so the project owns it. A 128×128 tile of light and dark specks at low alpha with a faint
// twill, transparent elsewhere: the theme's felt colour shows through, so one tile serves every theme. Every feature
// repeats within the tile (per-pixel noise, a 4px twill), so it tiles without seams.
//
// Usage: node tools/make-felt-texture.mjs   (needs Chrome, as the e2e suite does; PW_CHANNEL to pick another)
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const SIZE = 128;
const SEED = 0x4a43; // "JC"
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome' });
const page = await browser.newPage();
const dataUrl = await page.evaluate(
  ({ SIZE, SEED }) => {
    let s = SEED >>> 0;
    const rnd = () => {
      // mulberry32
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const c = document.createElement('canvas');
    c.width = c.height = SIZE;
    const g = c.getContext('2d');
    const img = g.createImageData(SIZE, SIZE);
    const d = img.data;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const i = (y * SIZE + x) * 4;
        // Fibre: most pixels a whisper, a few a visible speck.
        const n = rnd();
        const fleck = rnd() < 0.06 ? 0.1 + rnd() * 0.08 : n * 0.05;
        // Twill: a faint 45° rib every 4px, darker on one side.
        const twill = (x + y) % 4 === 0 ? 0.035 : (x + y) % 4 === 1 ? -0.015 : 0;
        const v = (rnd() < 0.5 ? -1 : 1) * fleck - twill;
        const light = v > 0;
        d[i] = d[i + 1] = d[i + 2] = light ? 255 : 0;
        d[i + 3] = Math.round(Math.min(1, Math.abs(v)) * 255);
      }
    }
    g.putImageData(img, 0, 0);
    return c.toDataURL('image/webp', 0.7);
  },
  { SIZE, SEED },
);
await browser.close();
const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
writeFileSync('packages/ui/assets/felt-texture.webp', buf);
console.log(`felt-texture.webp ${SIZE}x${SIZE} ${buf.length} bytes`);
