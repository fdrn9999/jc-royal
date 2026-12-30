import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Choice } from '../src/components/Choice';

/** The options the Tab key stops at, by test id. */
const stops = (value: number) => {
  const html = renderToStaticMarkup(h(Choice<number>, { label: 'seats', value, options: [2, 6, 9], onChange: () => {}, render: String, testid: 'seats' }));
  const buttons = html.match(/<button[^>]*>/g)!;
  expect(buttons).toHaveLength(3);
  return buttons.filter((b) => !b.includes('tabindex="-1"')).map((b) => /data-testid="([^"]+)"/.exec(b)![1]);
};

describe('Choice', () => {
  it('is one stop for the Tab key: the chosen option', () => {
    expect(stops(6)).toEqual(['seats-6']);
    expect(stops(9)).toEqual(['seats-9']);
  });

  it('stops at the first option while none of them is chosen', () => {
    expect(stops(4)).toEqual(['seats-2']);
  });
});
