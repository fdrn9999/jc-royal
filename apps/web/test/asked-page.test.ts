import { describe, expect, it } from 'vitest';
import { askedPage } from '../src/lib/back';

describe('askedPage: where signing in leads', () => {
  it('is the page asked for before signing in, with its query', () => {
    for (const from of [
      '/',
      '/tournaments',
      '/table/t1?sit=1',
      '/me/hands?position=BTN&from=https://example.com//x',
      '/board/p-1/edit',
      '/friends/',
      '/players/%ED%95%9C',
      '/board/..%2F..%2Fx',
    ])
      expect(askedPage({ from }), from).toBe(from);
  });

  it('is the lobby when nothing was asked for', () => {
    for (const state of [null, undefined, {}, { notice: 'x' }, 'x', 7, { from: null }, { from: 7 }, { from: ['/me'] }, { from: '' }]) expect(askedPage(state)).toBe('/');
  });

  it('is the lobby for anything a browser could read as another site, or that is no path of this one', () => {
    for (const from of [
      'https://evil.example/x',
      '//evil.example/x',
      '///evil.example',
      '/\\evil.example',
      '\\\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      '/.//evil.example',
      '/..//evil.example',
      '/me//evil.example',
      ' //evil.example',
      'javascript:alert(1)',
      'evil.example/x',
      'me/hands',
      '?x=1',
      '#x',
    ])
      expect(askedPage({ from }), JSON.stringify(from)).toBe('/');
  });

  it('answers a very long address at once', () => {
    const t0 = performance.now();
    expect(askedPage({ from: `${'/a'.repeat(50_000)}//` })).toBe('/');
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
