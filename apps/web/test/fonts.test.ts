import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const repo = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), 'utf8');
/** The families a token of styles.css names, in order. */
const stack = (token: string) => (new RegExp(`${token}: ([^;]+);`).exec(read('packages/ui/src/styles.css'))?.[1] ?? '').split(',').map((f) => f.trim().replaceAll("'", ''));
const letters = (s: string) => decodeURIComponent(s).toLowerCase().replace(/[^a-z:]/g, '');

describe.each(['web', 'admin'])('fonts of the %s app', (app) => {
  const links = [...read(`apps/${app}/index.html`).matchAll(/<link\b[^>]*>/g)].map((m) => m[0]).filter((l) => /rel="stylesheet"/.test(l)).map((l) => /href="([^"]+)"/.exec(l)?.[1] ?? '');

  // Named but not loaded, a font is drawn only where somebody has installed it; everybody else gets what the system has.
  it.each(['--font-sans', '--font-display', '--font-mono'])('the first family of %s is loaded by the page', (token) => {
    expect(links.map(letters).filter((l) => l.includes(letters(stack(token)[0]!)))).not.toEqual([]);
  });

  it('may be loaded: the page policy names their hosts', () => {
    const policy = /style-src ([^;]+);/.exec(read(`apps/${app}/public/_headers`))?.[1] ?? '';
    for (const l of links) expect(policy).toContain(new URL(l).origin);
  });
});

// The amounts' font has no Hangul. On a Korean Windows the generic monospace is a bitmap font, for every Korean word in it.
it('Korean words among the amounts are drawn in the font of the interface', () => {
  const mono = stack('--font-mono');
  expect(mono).toContain('Pretendard Variable');
  expect(mono.indexOf('Pretendard Variable')).toBeLessThan(mono.indexOf('monospace'));
});
