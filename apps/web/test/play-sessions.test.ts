import type { PlaySessionDto, PlaySessionReportDto } from '@jc/types';
import { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { SessionReport, SessionRow } from '../src/components/PlaySession';
import { I18nProvider, loadLocale } from '../src/lib/i18n';
import { curveView, nearestPoint, stayText, unrecorded } from '../src/lib/playSessions';

// English is a chunk of its own, loaded before the first render as in main.tsx; the provider reads ?lang= from the address.
beforeAll(() => loadLocale('en'));
const at = (search: string) => {
  (globalThis as { window?: unknown }).window = { location: { search } };
};
const html = (el: ReactElement, lang = '') => {
  at(lang);
  return renderToStaticMarkup(h(I18nProvider, null, h(MemoryRouter, null, el)));
};
/** What is read on the page, without the markup. */
const words = (el: ReactElement, lang = '') =>
  html(el, lang)
    .replace(/<wbr\/?>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

const MIN = 60_000;
const START = Date.UTC(2026, 11, 28, 12, 0);
const SESSION: PlaySessionDto = {
  id: 's1',
  tableId: 't1',
  tableName: '로열 홀',
  startedAt: START,
  endedAt: START + 65 * MIN,
  buyIn: 1000,
  cashOut: 2250,
  net: 1250,
  hands: 35,
  counted: 35,
  bbWon: 125,
  minBigBlind: 10,
  maxBigBlind: 10,
};
const none = { n: 0, of: 0 };
const REPORT: PlaySessionReportDto = {
  ...SESSION,
  handsNet: 1250,
  won: { n: 6, of: 35 },
  vpip: { n: 10, of: 35 },
  pfr: { n: 7, of: 35 },
  wtsd: { n: 2, of: 8 },
  wsd: { n: 1, of: 2 },
  threeBet: none,
  foldTo3Bet: none,
  cbet: none,
  foldToCbet: none,
  aggression: { bets: 9, calls: 4 },
  bb100: 357.14,
  positions: [],
  curve: [
    { hand: 1, endedAt: START + MIN, net: -20 },
    { hand: 2, endedAt: START + 2 * MIN, net: 1250 },
  ],
  swings: [{ id: 'h2', handNumber: 812, endedAt: START + 2 * MIN, net: 1270, holeCards: ['As', 'Kd'], position: 'BTN' }],
};
const OPEN = { endedAt: null, cashOut: null, net: null };

describe('how long a stay was', () => {
  it('in hours and minutes, and under a minute in words', () => {
    expect(stayText(20_000, 'ko')).toBe('1분 미만');
    expect(stayText(59 * MIN + 59_000, 'ko')).toBe('59분');
    expect(stayText(60 * MIN, 'ko')).toBe('1시간');
    expect(stayText(65 * MIN, 'ko')).toBe('1시간 5분');
    expect(stayText(25 * 60 * MIN, 'en')).toBe('25h');
    expect(stayText(65 * MIN, 'en')).toBe('1h 5m');
  });
  it('never below nothing when the clocks disagree', () => {
    expect(stayText(-5000, 'en')).toBe('under a minute');
  });
});

describe('the curve', () => {
  it('starts from nothing before the first hand and keeps zero in view', () => {
    const v = curveView([
      { hand: 1, endedAt: 1, net: 100 },
      { hand: 2, endedAt: 2, net: 300 },
    ]);
    expect(v.points[0]).toEqual({ hand: 0, endedAt: null, net: 0, change: null });
    expect([v.lo, v.hi]).toEqual([0, 300]);
    expect(curveView([{ hand: 1, endedAt: 1, net: -40 }])).toMatchObject({ lo: -40, hi: 0 });
  });
  it('gives a hand its own result only next to the hand before it', () => {
    const v = curveView([
      { hand: 1, endedAt: 1, net: 100 },
      { hand: 2, endedAt: 2, net: 60 },
      { hand: 7, endedAt: 7, net: 90 },
    ]);
    expect(v.points.map((p) => p.change)).toEqual([null, 100, -40, null]);
    expect(v.every).toBe(false);
  });
  it('knows its highest and lowest point when every hand is drawn', () => {
    const v = curveView([
      { hand: 1, endedAt: 1, net: 50 },
      { hand: 2, endedAt: 2, net: -70 },
      { hand: 3, endedAt: 3, net: 10 },
    ]);
    expect(v.every).toBe(true);
    expect(v.top).toMatchObject({ hand: 1, net: 50 });
    expect(v.bottom).toMatchObject({ hand: 2, net: -70 });
  });
  it('stays drawable when no hand moved a chip', () => {
    const v = curveView([{ hand: 1, endedAt: 1, net: 0 }]);
    expect(v.hi).toBeGreaterThan(v.lo);
    expect(v.lo).toBeLessThan(0);
  });
  it('finds the point nearest to where one points, also beyond the ends', () => {
    const { points } = curveView([
      { hand: 5, endedAt: 1, net: 0 },
      { hand: 10, endedAt: 2, net: 0 },
    ]);
    expect(nearestPoint(points, 0.3)).toBe(1);
    expect(nearestPoint(points, 0.8)).toBe(2);
    expect(nearestPoint(points, -1)).toBe(0);
    expect(nearestPoint(points, 4)).toBe(2);
  });
});

describe('chips the hand records do not explain', () => {
  it('are named for a finished session only', () => {
    expect(unrecorded(REPORT)).toBe(null);
    expect(unrecorded({ ...REPORT, handsNet: 1000 })).toBe(250);
    expect(unrecorded({ ...REPORT, ...OPEN, handsNet: 1000 })).toBe(null);
  });
});

describe('a session in the list', () => {
  const row = (s: Partial<PlaySessionDto> = {}) => h(SessionRow, { session: { ...SESSION, ...s } });
  it('leads to its report and says where, how long, how many hands and how it went', () => {
    expect(html(row())).toContain('href="/me/sessions/s1"');
    const w = words(row());
    for (const x of ['로열 홀', '1시간 5분', '35핸드', '빅블라인드 10', '+1,250']) expect(w).toContain(x);
  });
  it('says one is still seated instead of a result', () => {
    const w = words(row(OPEN));
    expect(w).toContain('앉아 있음');
    expect(w).not.toContain('1,250');
  });
  it('names both blinds where they were changed, and none where none is recorded', () => {
    expect(words(row({ maxBigBlind: 20 }))).toContain('빅블라인드 10–20');
    expect(words(row({ minBigBlind: null, maxBigBlind: null }))).not.toContain('빅블라인드');
  });
  it('in English', () => {
    const w = words(row(), '?lang=en');
    for (const x of ['1h 5m', '35 hands', 'big blind 10']) expect(w).toContain(x);
    expect(words(row({ hands: 1 }), '?lang=en')).toContain('1 hand ');
  });
});

describe('the report', () => {
  const report = (r: Partial<PlaySessionReportDto> = {}) => h(SessionReport, { report: { ...REPORT, ...r } });
  it('shows the result with what was brought and taken away', () => {
    const w = words(report());
    for (const x of ['+1,250', '1,000', '2,250', '+125.0 BB']) expect(w).toContain(x);
  });
  it('gives each share with the hands behind it, and a dash where there was no chance', () => {
    const w = words(report());
    expect(w).toContain('28.6% 10 / 35');
    // Its explanation stands between the name and the figure.
    expect(w).toMatch(/ 3-Bet [^—/]+ — 0 \/ 0/);
  });
  it('warns that a session is a small sample', () => {
    expect(words(report())).toContain('표본');
  });
  it('says so when hands are missing from the records', () => {
    expect(html(report())).not.toContain('session-unrecorded');
    const r = report({ handsNet: 1000 });
    expect(html(r)).toContain('session-unrecorded');
    expect(words(r)).toContain('+250');
  });
  it('gives the result in big blinds only when every hand has its blind', () => {
    expect(words(report({ counted: REPORT.hands - 1 }))).not.toMatch(/\+125\.0 BB/);
  });
  it('promises no result while still seated', () => {
    const w = words(report({ ...OPEN, handsNet: 1250 }));
    expect(w).toContain('아직 앉아 있습니다');
    expect(w).not.toContain('2,250');
  });
  it('has no curve and no figures without a recorded hand', () => {
    const r = report({ hands: 0, counted: 0, bbWon: null, bb100: null, handsNet: 0, curve: [], swings: [], minBigBlind: null, maxBigBlind: null });
    expect(html(r)).not.toContain('session-curve');
    expect(words(r)).toContain('기록된 핸드가 없습니다');
  });
  it('leads to the hands that moved the most, and back here from them', () => {
    expect(html(report())).toContain('href="/me/hands/h2"');
  });
  it('in English', () => {
    const w = words(report({ handsNet: 1000 }), '?lang=en');
    expect(w.replaceAll('로열 홀', '')).not.toMatch(/[가-힣]/);
    expect(w).toContain('+250');
  });
});
