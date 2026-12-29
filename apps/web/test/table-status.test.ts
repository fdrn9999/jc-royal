import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PracticeSession } from '../src/academy/practice/runner';
import { buildScenarios } from '../src/academy/practice/scenarios';
import { realTableOptions } from '../src/game/short';
import { TableScene, useTableLayout } from '../src/game/TableScene';
import { I18nProvider } from '../src/lib/i18n';

// The provider reads ?lang= from the address on its first render.
(globalThis as { window?: unknown }).window ??= { location: { search: '' } };

/** Between two hands. */
const between = { ...new PracticeSession(buildScenarios()[0]!).view(), hand: null };

/** The table's status line as drawn, `nextIn` seconds before the next hand (null: none is coming). */
function line(nextIn: number | null) {
  const Table = () => {
    const layout = useTableLayout({ w: 1280, h: 620 }, 6, between.you.seatIndex ?? 0, { me: true, ...realTableOptions(false) });
    return h(TableScene, { s: between, layout, mySeat: between.you.seatIndex, canSit: false, onSit: () => {}, nextIn, cues: [], consumeCues: () => {}, reducedMotion: true });
  };
  const html = renderToStaticMarkup(h(I18nProvider, null, h(Table)));
  return /data-testid="table-status"[^>]*>(<span[^>]*>[^<]*<\/span>)/.exec(html)![1]!;
}

describe('what the table status line has read out', () => {
  it('that the table is waiting for players', () => {
    expect(line(null)).toContain('플레이어를 기다리는 중');
    expect(line(null)).not.toContain('aria-live');
  });

  it("not the next hand's countdown: it changes every second", () => {
    expect(line(5)).toContain('다음 핸드 5초 후');
    expect(line(5)).toContain('aria-live="off"');
  });
});
