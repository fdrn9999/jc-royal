/** Play sessions (a stay at a cash table, buy-in to cash-out): their words, and the sums behind the report's drawing. */
import type { PlaySessionReportDto } from '@jc/types';
import { createTranslator, formatDate } from '@jc/ui';

// Kept here, in the pages' own chunk, rather than in the dictionaries every page loads first.
const ko = {
  title: '플레이 세션',
  what: '캐시 테이블에 앉아서 일어날 때까지가 한 세션입니다. 토너먼트 칩은 지갑과 따로라서 여기에 없습니다.',
  empty: '아직 캐시 테이블에 앉은 기록이 없습니다.',
  toLobby: '로비에서 테이블 고르기',
  more: '더 보기',
  loadFailed: '세션 기록을 불러오지 못했습니다.',
  notFound: '이 세션을 찾을 수 없습니다.',
  seated: '앉아 있음',
  underMinute: '1분 미만',
  minutes: '{m}분',
  hours: '{h}시간',
  hoursMinutes: '{h}시간 {m}분',
  hands: '{n}핸드',
  hand1: '1핸드',
  bigBlind: '빅블라인드 {n}',
  net: '세션 손익',
  notYet: '아직 앉아 있습니다. 손익은 테이블에서 일어나면 나옵니다.',
  handsNet: '기록된 핸드의 손익 합',
  buyIn: '가져간 칩',
  buyInSub: '바이인과 추가 구매를 모두 더한 값',
  cashOut: '가지고 일어난 칩',
  when: '시간',
  played: '플레이',
  unrecorded: '기록된 핸드의 합({sum})과 {diff} 차이가 납니다. 기록이 남지 않은 핸드가 있다는 뜻이며, 아래 수치에는 그 핸드가 빠져 있습니다.',
  noHands: '이 세션에는 기록된 핸드가 없습니다.',
  curve: '칩 흐름',
  curveChart: '핸드마다 더한 손익 그래프. 마지막 {net}',
  pick: '그래프에서 핸드 고르기',
  start: '시작',
  nth: '{n}번째 핸드',
  at: '{n}번째 핸드 · {time} · 여기까지 {net}',
  atOwn: '{n}번째 핸드 · {time} · 이 핸드 {own} · 여기까지 {net}',
  extremes: '가장 높았을 때 {top} ({t}번째) · 가장 낮았을 때 {bottom} ({b}번째)',
  sampled: '핸드가 많아 {n}개 지점만 고르게 뽑아 그렸습니다.',
  figures: '지표',
  figure: '지표',
  value: '값',
  sample: '해당 / 기회',
  won: '이긴 핸드',
  afSample: '베팅·레이즈 {bets} / 콜 {calls}',
  smallNote:
    '회색 값은 표본이 작습니다(비율은 {ratio}핸드, BB/100은 {bb}핸드 미만). 한 세션은 실력을 판단하기에 짧은 표본이니, 흐름은 마이페이지의 플레이 통계에서 보세요.',
  swings: '칩이 가장 많이 움직인 핸드',
};
const en: Record<keyof typeof ko, string> = {
  title: 'Play sessions',
  what: 'A session runs from sitting down at a cash table to standing up. Tournament chips are kept apart from your wallet, so tournaments are not listed.',
  empty: 'You have not sat down at a cash table yet.',
  toLobby: 'Pick a table in the lobby',
  more: 'Show more',
  loadFailed: 'Could not load your sessions.',
  notFound: 'This session could not be found.',
  seated: 'Still seated',
  underMinute: 'under a minute',
  minutes: '{m}m',
  hours: '{h}h',
  hoursMinutes: '{h}h {m}m',
  hands: '{n} hands',
  hand1: '1 hand',
  bigBlind: 'big blind {n}',
  net: 'Session result',
  notYet: 'You are still seated. The result appears once you stand up.',
  handsNet: 'Sum of the recorded hands',
  buyIn: 'Chips brought',
  buyInSub: 'the buy-in and every top-up together',
  cashOut: 'Chips taken away',
  when: 'Time',
  played: 'Played',
  unrecorded: 'The recorded hands add up to {sum}, which is {diff} apart. Some hands have no record, and the figures below leave them out.',
  noHands: 'No hands were recorded in this session.',
  curve: 'Chips over the session',
  curveChart: 'Running result hand by hand. At the end {net}',
  pick: 'Pick a hand on the chart',
  start: 'Start',
  nth: 'Hand {n}',
  at: 'Hand {n} · {time} · so far {net}',
  atOwn: 'Hand {n} · {time} · this hand {own} · so far {net}',
  extremes: 'Highest {top} (hand {t}) · lowest {bottom} (hand {b})',
  sampled: 'With this many hands, only {n} evenly spaced points are drawn.',
  figures: 'Figures',
  figure: 'Figure',
  value: 'Value',
  sample: 'Hands / chances',
  won: 'Hands won',
  afSample: 'bets and raises {bets} / calls {calls}',
  smallNote:
    'Values in grey rest on a small sample (fewer than {ratio} hands for a share, {bb} for BB/100). One session is too short to judge play by: see the play statistics on My Page for the trend.',
  swings: 'Hands that moved the most chips',
};
export const sessionText = createTranslator({ ko, en });
type Locale = 'ko' | 'en';

export function stayText(ms: number, locale: Locale): string {
  const m = sessionText(locale);
  const all = Math.max(0, Math.floor(ms / 60_000));
  const v = { h: Math.floor(all / 60), m: all % 60 };
  return all === 0 ? m('underMinute') : v.h === 0 ? m('minutes', v) : v.m === 0 ? m('hours', v) : m('hoursMinutes', v);
}

/** From when to when: the day is said once where both are on the same one. */
export function whenText(from: number, to: number | null, locale: Locale): string {
  if (to === null || to < from) return formatDate(from, locale);
  return new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).formatRange(from, to);
}

export interface CurvePoint {
  /** 0: before the first hand. */
  hand: number;
  endedAt: number | null;
  /** Won or lost up to here. */
  net: number;
  /** The hand's own result; null at the start, and where the hand before it is not drawn. */
  change: number | null;
}

export interface CurveView {
  points: CurvePoint[];
  /** What the drawing spans; zero is always in it. */
  lo: number;
  hi: number;
  /** Every hand is drawn: only then are the highest and the lowest point known. */
  every: boolean;
  top: CurvePoint | null;
  bottom: CurvePoint | null;
}

export function curveView(curve: PlaySessionReportDto['curve']): CurveView {
  const points: CurvePoint[] = [{ hand: 0, endedAt: null, net: 0, change: null }];
  for (const p of curve) {
    const before = points[points.length - 1]!;
    points.push({ ...p, change: p.hand === before.hand + 1 ? p.net - before.net : null });
  }
  const played = points.slice(1);
  const every = played.length > 0 && played.every((p) => p.change !== null);
  const nets = points.map((p) => p.net);
  const flat = nets.every((n) => n === 0);
  return {
    points,
    // All even: zero in the middle rather than along an edge.
    lo: flat ? -1 : Math.min(...nets),
    hi: flat ? 1 : Math.max(...nets),
    every,
    top: every ? played.reduce((a, p) => (p.net > a.net ? p : a)) : null,
    bottom: every ? played.reduce((a, p) => (p.net < a.net ? p : a)) : null,
  };
}

/** The point nearest to `x`, a place across the drawing from 0 to 1. */
export function nearestPoint(points: CurvePoint[], x: number): number {
  const at = x * points[points.length - 1]!.hand;
  let best = 0;
  points.forEach((p, i) => {
    if (Math.abs(p.hand - at) < Math.abs(points[best]!.hand - at)) best = i;
  });
  return best;
}

/** What a finished session won or lost beyond its recorded hands; null when they agree, and while still seated. */
export function unrecorded(r: Pick<PlaySessionReportDto, 'net' | 'handsNet'>): number | null {
  return r.net === null || r.net === r.handsNet ? null : r.net - r.handsNet;
}
