// A tournament that needs an operator (docs/TOURNAMENT.md "복구 필요 표시") among the persistent alerts and in the operations
// log (src/opsText.ts): what the console says of it in both of its languages, and which tournament it is.
import { OPS_ALERT_CODES, TOURNAMENT_RECOVERY_CODES, type OpsEventKind } from '@jc/types';
import { describe, expect, it, vi } from 'vitest';
import { setLocale, useT, type Key } from '../src/i18n';
import { opsAlertText, opsEventText, tournamentOf } from '../src/opsText';

// The console's own words, read outside of a component: its hook then has only the store's value to give.
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, value: () => unknown) => value() }));
const words = (locale: 'ko' | 'en') => {
  setLocale(locale);
  return useT().t;
};
const ko = words('ko');
const en = words('en');

const TN = 'tnrecover001';
const alert = (issue: string) => ({ code: 'tournament_issue' as const, detail: { issue, tournament: TN } });
/** The log's lines of one alert, as the api writes them (lib/ops-watch.ts, routes/admin-ops.ts). */
const LINES: [kind: OpsEventKind, summary: string][] = [
  ['alert_opened', `tournament ${TN} needs recovery: start_stuck`],
  ['alert_handled', `tournament ${TN}: handling new -> investigating`],
  ['alert_resolved', `tournament ${TN} needs recovery: start_stuck: no longer seen`],
];

describe('a tournament that needs an operator, in words', () => {
  it('its alert says what is wrong', () => {
    expect(opsAlertText(ko, alert('room_silent'))).toBe('토너먼트 복구 필요: 룸 응답 없음');
    expect(opsAlertText(en, alert('room_silent'))).toBe('Tournament needs recovery: Room silent');
  });

  it('and so do the lines of the log', () => {
    const say = (t: typeof ko) => LINES.map(([kind, summary]) => opsEventText(t, { kind, code: 'tournament_issue', summary }));
    expect(say(ko)).toEqual(['경고 시작: 토너먼트 복구 필요: 자동 시작 지연', '토너먼트 복구 필요 — 처리 상태 조치 중', '경고 해소: 토너먼트 복구 필요: 자동 시작 지연']);
    expect(say(en)).toEqual(['Alert opened: Tournament needs recovery: Auto start stuck', 'Tournament needs recovery — marked Investigating', 'Alert resolved: Tournament needs recovery: Auto start stuck']);
  });

  it('every line names its tournament; one about a table or the whole service names none', () => {
    for (const [, summary] of LINES) expect(tournamentOf({ code: 'tournament_issue', summary })).toBe(TN);
    expect(tournamentOf({ code: 'room_issue', summary: 'room reports stalled_hand' })).toBeUndefined();
    expect(tournamentOf({ code: 'server_errors', summary: 'handling new -> ack' })).toBeUndefined();
  });

  it('every kind of alert, and every state of a tournament that raises one, has a name in both languages', () => {
    const names = [...OPS_ALERT_CODES.map((code) => `opsCode_${code}`), ...TOURNAMENT_RECOVERY_CODES.map((code) => `tnRecoveryHint_${code}`)] as Key[];
    for (const key of names) {
      expect(ko(key)).toMatch(/[가-힣]/);
      expect(en(key)).toMatch(/^[A-Z][^가-힣]+$/);
      expect(en(key)).not.toBe(key);
    }
    for (const issue of TOURNAMENT_RECOVERY_CODES) for (const t of [ko, en]) expect(opsAlertText(t, alert(issue))).not.toContain(issue);
  });
});
