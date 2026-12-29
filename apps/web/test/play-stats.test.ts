import type { PositionStatsDto, StatsDto } from '@jc/types';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EVERY_HAND, PositionTable, StatDefinitions, StatsFilter, statsQuery, StatsTrend, type StatsView } from '../src/components/PlayStats';
import { I18nProvider } from '../src/lib/i18n';

// The provider reads ?lang= from the address on its first render.
(globalThis as { window?: unknown }).window ??= { location: { search: '' } };

const html = (node: ReactNode) => renderToStaticMarkup(h(I18nProvider, null, node));
const text = (node: ReactNode) => html(node).replace(/<[^>]+>/g, '|');
/** The test ids drawn, in order, that start with a prefix. */
const ids = (markup: string, prefix: string) => [...markup.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]!).filter((id) => id.startsWith(prefix));

type Played = Pick<StatsDto, 'blinds' | 'scopes'>;
const played = (blinds: [number | null, number][], scopes: StatsDto['scopes'] = ['cash']): Played => ({ blinds: blinds.map(([bigBlind, hands]) => ({ bigBlind, hands })), scopes });
const filter = (all: Played, view: Partial<StatsView> = {}, shown: Played | null = all) => html(h(StatsFilter, { all, shown, value: { ...EVERY_HAND, ...view }, onChange: () => {} }));

describe('the address the statistics are read from', () => {
  it('stays as it was for cash hands of every blind', () => {
    expect(statsQuery(EVERY_HAND, 540)).toBe('');
    expect(statsQuery({ period: 30, scope: 'cash', blind: null }, 540)).toBe('days=30&tz=540');
  });

  it('names the kind of game and the blind after the period', () => {
    expect(statsQuery({ period: 30, scope: 'cash', blind: 10 }, -300)).toBe('days=30&tz=-300&bb=10');
    expect(statsQuery({ period: 'all', scope: 'cash', blind: 10 }, 540)).toBe('bb=10');
    expect(statsQuery({ period: 90, scope: 'sng', blind: null }, 0)).toBe('days=90&tz=0&scope=sng');
    expect(statsQuery({ period: 'all', scope: 'mtt', blind: null }, 540)).toBe('scope=mtt');
  });
});

describe('the choices over the statistics', () => {
  it('are the period alone for a member who played one blind and no recorded tournament', () => {
    const m = filter(played([[10, 40]]));
    expect(ids(m, 'stats-days')).toEqual(['stats-days-7', 'stats-days-30', 'stats-days-90', 'stats-days-all']);
    expect(ids(m, 'stats-scope')).toEqual([]);
    expect(ids(m, 'stats-blind')).toEqual([]);
  });

  it('offer the blinds played, smallest first, once there are two', () => {
    const m = filter(played([[10, 40], [2_000, 5], [null, 3]]), { blind: 2_000 });
    expect(ids(m, 'stats-blind-')).toEqual(['stats-blind-all', 'stats-blind-10', 'stats-blind-2000', 'stats-blind-unknown']);
    expect(m).toMatch(/aria-checked="true"[^>]*data-testid="stats-blind-2000"[^>]*>BB 2,000</);
  });

  it('say how many hands have no blind on record, only while one blind is chosen', () => {
    const all = played([[10, 40], [20, 5], [null, 1_234]]);
    expect(filter(all)).not.toContain('stats-blind-unknown');
    expect(filter(all, { blind: 10 })).toContain('1,234핸드');
    // The period's own count, not the whole history's; none of it before the period is read.
    expect(filter(all, { blind: 10, period: 7 }, played([[10, 4]]))).not.toContain('stats-blind-unknown');
    expect(filter(all, { blind: 10, period: 7 }, null)).not.toContain('stats-blind-unknown');
  });

  it('offer the kinds of game only to a member with recorded tournament hands, and no blind there', () => {
    const all = played([[10, 40], [20, 5]], ['cash', 'sng']);
    const m = filter(all);
    expect(ids(m, 'stats-scope-')).toEqual(['stats-scope-cash', 'stats-scope-sng']);
    expect(ids(m, 'stats-blind-')).toEqual(['stats-blind-all', 'stats-blind-10', 'stats-blind-20']);
    const sng = filter(all, { scope: 'sng' }, played([], ['cash', 'sng']));
    expect(sng).toMatch(/aria-checked="true"[^>]*data-testid="stats-scope-sng"/);
    expect(ids(sng, 'stats-blind')).toEqual([]);
  });
});

describe('tournament chips are not shown as won or lost chips', () => {
  const position: PositionStatsDto = { position: 'BTN', hands: 12, vpip: 3, pfr: 2, net: 4_321, counted: 12, bb100: 30 };

  it('leaves the net column out of the positions', () => {
    // A long amount may break after its commas, so the amount is looked for with the tags closed up.
    expect(text(h(PositionTable, { positions: [position], chips: true })).replaceAll('|', '')).toContain('4,321');
    const t = text(h(PositionTable, { positions: [position], chips: false })).replaceAll('|', ' ');
    expect(t).not.toMatch(/321|손익/);
    expect(t).toMatch(/12 .*25%.*16\.7%/);
  });

  it('draws the trend without the net chips', () => {
    const cash = html(h(StatsTrend, { view: EVERY_HAND }));
    expect(ids(cash, 'stats-trend-metric')).toEqual(['stats-trend-metric-net', 'stats-trend-metric-hands', 'stats-trend-metric-bb100', 'stats-trend-metric-vpip', 'stats-trend-metric-showdown']);
    expect(cash).toContain('data-metric="net"');
    const sng = html(h(StatsTrend, { view: { period: 30, scope: 'sng', blind: null } }));
    expect(ids(sng, 'stats-trend-metric')).toEqual(['stats-trend-metric-hands', 'stats-trend-metric-bb100', 'stats-trend-metric-vpip', 'stats-trend-metric-showdown']);
    expect(sng).toContain('data-metric="hands"');
  });
});

it('the definitions say what each kind of game counts, and that practice hands are not in it', () => {
  const t = text(h(StatDefinitions));
  expect(t).toMatch(/캐시.*SNG.*MTT/);
  expect(t).toContain('연습 핸드');
});
