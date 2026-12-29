import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PracticeSession } from '../src/academy/practice/runner';
import { buildScenarios } from '../src/academy/practice/scenarios';
import { realTableOptions } from '../src/game/short';
import { TableScene, useTableLayout, type TableLayout } from '../src/game/TableScene';
import { I18nProvider } from '../src/lib/i18n';

// The provider reads ?lang= from the address on its first render.
(globalThis as { window?: unknown }).window ??= { location: { search: '' } };

/** A hand with its bets in the middle. */
const start = new PracticeSession(buildScenarios()[0]!).view();
const view = { ...start, seats: start.seats.map((x) => ({ ...x, streetBet: 0 })) };

/** How far off the middle of its room the table draws the pot, and where the layout has it. */
function pot(w: number, height: number) {
  let layout!: TableLayout;
  const Table = () => {
    layout = useTableLayout({ w, h: height }, 6, view.you.seatIndex ?? 0, { me: true, ...realTableOptions(false) });
    return h(TableScene, { s: view, layout, mySeat: view.you.seatIndex, canSit: false, onSit: () => {}, nextIn: null, cues: [], consumeCues: () => {}, reducedMotion: true } as never);
  };
  const html = renderToStaticMarkup(h(I18nProvider, null, h(Table)));
  const tag = /<div[^>]*data-testid="pot"[^>]*>/.exec(html)![0];
  const { plan } = layout;
  return { drawn: Number(/[ ";]left:(-?[\d.]+)/.exec(tag)?.[1] ?? 0), planned: plan.pot.x - (plan.block.x + plan.block.w / 2) };
}

describe('the pot is drawn where the layout has it, where its chips fly to', () => {
  it('beside a bet in its row on a 320×568 phone (TEST_REPORT)', () => {
    const { drawn, planned } = pot(312, 320);
    expect(Math.abs(planned)).toBeGreaterThan(8);
    expect(drawn).toBeCloseTo(planned, 1);
  });

  it('in the middle where everything has its room', () => {
    expect(pot(1280, 620)).toEqual({ drawn: 0, planned: 0 });
  });
});
