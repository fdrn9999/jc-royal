# 아키텍처

## 구성

```
                       ┌──────────────── Cloudflare ─────────────────────────────────────┐
 Player browser ──────►│ jc-royal-api (Worker)                                            │
  jc-royal.site        │  • Static assets: apps/web (React SPA, _headers CSP)            │
                       │  • /api/*  Hono REST  ── D1 (jc-royal-db)                        │
                       │  • /ws/tables/:id  session cookie check → TableRoom DO           │
                       │  • /ws/realtime  session cookie check → RealtimeHub DO           │
                       │  • /ws/admin/monitor  admin session check → AdminMonitorHub DO   │
                       │                                   │ (DO binding, script_name)   │
                       │ jc-royal-game (Worker, no public routes)                         │
                       │  • TableRoom Durable Object × N (1 per table, SQLite storage)    │
                       │      WebSocket Hibernation · alarms · poker-engine-ts · D1      │
                       │                                                                  │
 Admin browser ───────►│ jc-royal-admin (Worker)                                          │
  admin.jc-royal.site  │  • Static assets: apps/admin   • /api/admin/* → API (service)    │
                       │  • /ws/admin/monitor → API (service)                             │
                       └──────────────────────────────────────────────────────────────────┘
```

| 패키지 | 역할 |
|---|---|
| `packages/poker-engine` | poker-engine-ts 어댑터(핸드 생성, 액션 매핑, 투영, 영속화, 정체 해소). 규칙 판단은 엔진만 한다 |
| `packages/types` | 공용 타입, zod 스키마(WebSocket 메시지, REST 입력). 웹의 첫 로드가 쓰는 상수는 스키마를 만들지 않는 모듈에 둔다: 스키마 모듈에서는 상수 하나만 가져와도 그 모듈과 zod가 함께 온다(`tests/bundle-check.mjs`가 막는다) |
| `packages/db` | Drizzle D1 스키마, 마이그레이션, 원장 함수(`applyLedger`) |
| `packages/ui` | 디자인 토큰, 4개 테마, 공통 컴포넌트, 카드·칩 |
| `packages/audio` | 카드·칩 녹음 효과음(Pixabay), 그 밖의 소리와 불러오기 전·실패 시에는 Web Audio 합성음, 테이블 배경 음악(BGM) 목록·음원·재생 |
| `apps/api` | REST, 인증, WS 진입, 정적 사이트, 회원 프로필 이미지 전달(`/api/avatars`) |
| `apps/game-worker` | TableRoom DO, 플랫폼 실시간 `RealtimeHub`·접속 상태 `PresenceHub`·관리자 관제 `AdminMonitorHub`·멀티 테이블 토너먼트 진행 `TournamentCoordinator` DO |
| `apps/web` / `apps/admin` | 사용자 / 관리자 SPA. 관리 콘솔은 로그인 화면만 처음 번들에 두고 나머지 화면은 경로별로 늦게 불러온다(`React.lazy`, 셸의 `Suspense`) |

## 게임 흐름

```
클릭 → WS {t:'action', intentId, handId, seq, type, amount}
  → API Worker: 세션 쿠키 검증, Origin 검사 → DO로 신원 헤더 전달 (업그레이드 시 1회)
  → TableRoom: zod 검증 · 소켓 레이트 리밋 · 직렬화 큐(run)
  → seq 확인(오래된 화면 거부) · intentId 멱등
  → HandEngine.act → poker-engine-ts SessionManager.applyIntent (유일한 규칙 판단)
  → 정체 해소(블라인드 올인 등) · 칩 보존 검사
  → DO storage 저장(room + hand 이벤트 로그)
  → 보는 사람별 TableView 투영 + 연출 cue 브로드캐스트
  → 핸드 종료: 스택 반영 → D1 기록(hands, hand_players) → 알람으로 다음 핸드
```

- **플레이어별 투영**: 본인 홀카드와 쇼다운에서 공개된 카드만 담는다. 덱, 시드, 다른 사람 카드는 서버 밖으로 나가지 않는다.
- **연출 cue**: 칩 이동이나 카드 공개 같은 cue는 표시용이다. 화면은 항상 같이 받은 상태(TableView)를 그대로 그린다. 오래된 cue는 버린다.
- **타이머**: DO 알람 하나로 처리한다. 턴 마감, 다음 핸드, 대기열 예약 만료, 장기 자리비움 일어서기, 빈 회원 방 자동 닫기, 닫힌 방의 채팅 삭제, 봇의 액션·착석·퇴장, 대회 테이블 닫기, 점검 시작·종료, 끝나지 않은 작업의 재시도 중 가장 빠른 시각에 알람을 건다.

## 상태와 복구

| 상태 | 저장소 | 복구 방법 |
|---|---|---|
| 좌석, 버튼, 대기열, 버전 | DO storage `room` | 생성자에서 로드 |
| 진행 중 핸드 | DO storage `hand`(초기 스냅샷 + 이벤트 로그) | `HandEngine.restore` → 엔진 재생. 강제 종료 테스트로 동일성 확인 |
| 바이인 진행 중 좌석 | `phase: 'pending'` | 재시작 시 D1 원장 키 존재 여부로 확정 또는 취소 |
| 환급 진행 중 좌석 | `phase: 'cashing'` | 재시작 시 멱등 환급 재시도 |
| 정산된 핸드 | `settledHandId` | 미반영 시 재정산, D1 기록은 `INSERT OR IGNORE` |
| 대기 중 충전 | 좌석 `topUp.state: 'queued'` | 그대로 유지, 다음 정산(또는 핸드 시작 직전)에 적용 |
| 차감 중 충전 | 좌석 `topUp.state: 'debiting'` | 재시작 시 D1 원장 키가 있으면 원장이 차감한 금액만큼 스택에 반영, 없으면 취소. 원장에 이미 있는 키로는 이 표시를 만들지 않음(한 번만 반영) |
| 시간 은행 | DO storage `room`(회원별 남은 시간·이번 차례 마감) | 생성자에서 로드. 일어난 뒤 6시간·100명까지 보관해 다시 앉아도 늘지 않음(D1에 없음) |
| 토너먼트 진행(SNG) | D1 `tournaments`·`tournament_entries` + DO storage `room`(대회 좌석·스택·레벨·다음 레벨 시각·순위) | 생성자에서 로드. 레벨 시계는 벽시계 시각이라 재시작 뒤 첫 핸드에서 지난 레벨까지 오름(`docs/TOURNAMENT.md` 서버 재시작·장애) |
| 토너먼트 진행(MTT) | `TournamentCoordinator`의 DO storage `mtt`(진행 중에는 이쪽이 앞서고 D1은 사본) | 첫 호출이나 알람에서 로드. storage가 없으면 D1의 사본으로 다시 만듦(`docs/TOURNAMENT_MTT.md`) |

## 칩 경제

- **지갑**: `users.balance`. 반드시 `chip_ledger` 행과 같은 D1 batch(트랜잭션) 안에서만 바뀐다.
- **멱등 키**:

  | 거래 | 키 |
  |---|---|
  | 가입 지급 | `signup:<user>` |
  | 바이인 | `buyin:<tableSession>` |
  | 환급 | `cashout:<tableSession>` |
  | 스택 충전 | `topup:<tableSession>:<reqId>` |
  | 자동 리바이 | `rebuy:<tableSession>:<handId>` |
  | 자동 충전 | `autotop:<tableSession>:<handId>` |
  | 관리자 조정 | `admin:<key>` |
  | 정합성 해결 | `reconcile:<event>:record`(차이를 원장에 기록하고 지갑은 그대로 둠), 되돌릴 때는 같은 batch에서 `reconcile:<event>:revert`도 쓰고 지갑을 그만큼 되돌림 |
  | 무료 칩 보충 | `refill:<user>:<seq>` |
  | 추천 보상 | `referral:<referral>:invitee`, `referral:<referral>:referrer` |
  | 봇 기금 지급 | `botfund:<tableSession>`(봇 지갑을 바이인 금액까지 채우고, 같은 batch에서 `bot_fund.issued`를 정책 한도 안에서 올림) |
  | 봇 기금 반환 | `botreturn:<tableSession>`(봇이 일어날 때 환급·세션 닫기와 같은 batch에서 지갑의 칩을 `bot_fund.issued`까지 기금으로 돌려주고 그만큼 내림. 마이그레이션 0047의 한 번 반환은 `botreturn:0047:<bot>`) |

- **테이블 칩**: 바이인 후에는 DO의 좌석 스택이 된다. 핸드 중에는 엔진 스냅샷이 기준이다. 봇도 같은 바이인·환급 원장을 쓰고, 이기거나 져도 원장 밖에서 칩을 만들거나 없애지 않는다.
- **토너먼트 칩**: 그 대회 안에서만 쓰는 숫자다. 지갑·`chip_ledger`·`table_sessions`와 이어지지 않고, 룸은 대회 좌석에 원장을 부르는 경로(바이인·충전·자동 리바이·캐시아웃)를 막는다(`docs/TOURNAMENT.md`).
- **스택 충전(`top_up`)**: 핸드 사이에만 스택에 더한다. 핸드에 참여 중인 요청은 차감 없이 대기했다가 정산 직후 적용한다. 충전 후 스택은 테이블 바이인 범위 안이어야 하고, 같은 착석 세션 안에서 원장 키로 한 번만 차감된다. 자동 칩 정책은 좌석마다 하나(꺼짐·자동 리바이·자동 충전, 기본 꺼짐)이며, 켤 때 명시적 동의·1회 금액(자동 충전은 목표 스택과 발동 기준)·총 한도가 필요하다(한도를 다 쓰거나 지갑이 부족하면 꺼진다). 자동 리바이는 스택이 0으로 끝난 핸드 뒤 정한 금액을, 자동 충전은 발동 기준 미만으로 끝난 핸드 뒤 목표까지 부족분을 같은 `top_up` 경로로 차감한다. 한 핸드에 자동 차감은 한 번이다: 룸은 차감을 시도하기 전에 그 핸드를 시도 기록과 함께 저장하므로, D1 호출이 실패하거나 룸이 재시작돼 결과가 불확실하면 원장 키로만 정리하고 그 핸드는 (정책을 바꿔 키가 달라져도) 다시 차감하지 않는다. 정책은 착석 세션에만 있고(재접속·DO 재시작 뒤 유지, 일어나면 사라짐) 토너먼트 테이블에는 없다.
- **검증 두 가지**:
  1. 게임 내 칩 보존: 매 액션마다 스택+팟 합계를 확인한다.
  2. 원장 검증: 관리자 정합성 검사에서 `balance = Σ ledger`인지, 열린 착석 세션 수와 룸 좌석 수가 맞는지 확인한다. 불일치는 `reconciliation_events`에 기록하고, 관리자가 명시적으로 해결 처리한다.
- 모든 금액은 정수다. 클라이언트가 보낸 금액은 엔진의 합법 범위를 통과해야만 반영된다.

## 데이터 모델 (D1)

정의는 `packages/db/src/schema.ts`, 마이그레이션은 `packages/db/migrations/`(`0000`–`0049`, 배포 순서는 `docs/DEPLOYMENT.md` 3절).

| 영역 | 테이블 |
|---|---|
| 계정 | `users`, `sessions`, `password_resets`, `email_verifications`, `user_settings` |
| 칩·게임 | `chip_ledger`, `tables`, `table_sessions`, `hands`, `hand_players`, `hand_notes`, `reconciliation_events` |
| 정책(버전으로 쌓고 최신 행이 현재 정책) | `refill_policies`, `bot_policies`, `time_bank_policies`, `social_policies`, `referral_policies` |
| 무료 칩·봇·추천 | `refill_claims`, `bot_fund`, `bot_profiles`, `bot_events`, `referral_codes`, `referrals` |
| 토너먼트 | `tournament_templates`, `tournaments`, `tournament_entries` |
| 커뮤니티·소셜 | `posts`, `post_hands`, `comments`, `messages`, `friendships`, `user_blocks`, `player_notes`(다른 플레이어에 대한 내 메모·색, 본인만), `direct_messages`, `reports`, `report_events` |
| 아카데미·업적·도전과제 | `academy_progress`, `academy_gto_progress`(고급 GTO 진도), `user_badges`(아카데미 배지와 `play:` 업적), `academy_stats`, `challenge_completions`(일일·주간 도전과제 완료, 회원·코드·기간마다 한 행) |
| 알림·실시간 | `notifications`(알림함), `notification_settings`, `notification_consents`, `push_subscriptions`, `notification_events`(푸시 큐), `realtime_outbox`(놓치면 안 되는 실시간 이벤트) |
| 운영 | `admin_audit_log`, `admin_permissions`, `admin_notes`, `service_notices`, `maintenance_windows`, `ops_metrics`, `ops_alerts`·`ops_events`·`ops_watch`(지속 운영 경고·기록·매분 점검), `table_chips`·`ledger_watch`·`ledger_unlike`(원장이 말하는 테이블별 칩, 어디까지 맞춰 봤는지, 원장과 다른 착석), `active_days`, `daily_stats`, `rate_limits` |

**D1 한도**: 문장 하나에 바인드 값은 100개까지, `LIKE` 패턴은 50바이트(`%` 두 개 사이에 한글 16자)까지다. 넘으면 문장이 실패해 요청이 500으로 끝난다. 사람이 입력한 글자로 찾을 때는 `LIKE`가 아니라 `apps/api/src/lib/search.ts`의 `instr` 조건을 쓴다(`%`·`_`도 그 글자 그대로 찾는다). id 목록은 90개씩 나누거나 JSON 하나로 묶어 `json_each`로 푼다.

**관리자 권한**: 요청마다 역할 권한 표와 그 관리자의 기능 스위치(`admin_permissions`, 기본 거부)를 함께 검사한다. 최고관리자는 스위치를 읽지 않는다. 경제 정책·대회 구조처럼 위임하지 않는 작업은 최고관리자 전용이다(`docs/ADMIN_SECURITY.md`).

**플레이 통계**: `hand_players`의 `position`·`vpip`·`pfr`·`saw_flop`·`pot_won`은 핸드 이벤트 로그(`hands.event_log`)에서 계산한 값이다. 계산은 `packages/db/src/handStats.ts`의 SQL 하나(`HAND_STATS_SQL`)뿐이며, 게임 워커가 핸드 기록 직후 실행하고 마이그레이션 `0010`이 같은 SQL로 기존 핸드를 채운다(2026-11-30부터 `pfr`은 이벤트 로그의 `blinds.bb`까지 보아, 블라인드보다 적은 칩으로 올인한 빅블라인드를 상대로 한 빅블라인드 이하의 올인을 레이즈로 세지 않는다. 0010이 채운 핸드의 값은 그대로 같다). `pot_won`이 비어 있는 행만 처리하므로 몇 번을 돌려도 결과가 같고, 실행이 실패해도 다음 핸드 기록 때 다시 채운다. 로그에서 행동을 읽을 수 없는 핸드는 `vpip`·`pfr`·`saw_flop`을 NULL로 두어 해당 지표의 분모에서 뺀다(추정하지 않음). `three_bet`·`fold_3bet`·`cbet`·`fold_cbet`·`post_bets`·`post_calls`·`big_blind`(마이그레이션 `0040`)는 게임 워커가 같은 자리에서 엔진의 `handCounters`(봇이 상대를 읽는 셈과 같은 함수, 공개 행동만 읽음)로 세어 쓴다(`apps/game-worker/src/detail-stats.ts`). 기회가 없었던 지표는 NULL이라 분모에서 빠지고, `big_blind IS NULL`인 행만 쓰므로 다시 돌려도 같다. 실패해도 핸드 기록은 그대로 남고, 룸이 그 핸드를 세 번까지 다시 써서 채운다(그래도 실패하면 세지 않고, 테이블의 최근 문제로 남긴다). 0040 전에 기록된 핸드는 채우지 않았다(`event_log`로 나중에 채울 수 있다). 마이페이지 통계 API는 이 열을 모아 본인 것만 돌려준다.

**놓치면 안 되는 이벤트와 알림함**: 칩·VIP·계정 상태·친구·1:1·쪽지·토너먼트·공지·점검의 실시간 이벤트는 그 변경과 같은 D1 batch에 `realtime_outbox` 행으로 쓰고, 커밋 뒤 `RealtimeHub`로 보내며, 못 보낸 것은 매분 크론이 다시 보낸다(최소 한 번 전달, 페이지는 이벤트 id로 중복을 버리고 영역별 버전으로 늦게 온 응답을 버린다. `docs/REALTIME.md` 7절). 알림함(`notifications`)은 회원이 나중에 다시 보는 기록으로, 같은 batch에 쓰고 읽음은 탭 사이에 `notification.changed`로 맞춘다(`docs/API.md` 알림함).

**지속 운영 경고**: 매분 크론이 열린 테이블 룸에 상태를 묻고(`ops_watch`), 운영자가 필요한 토너먼트를 D1에서 찾아, 규칙에 맞는 상황을 `ops_alerts`(같은 상황은 `dedupe_key`로 한 행, 정상이 되면 해소)와 `ops_events`(발생·해소·관리자 조치의 기록)에 쓴다. 회원 개인정보와 비공개 카드는 쓰지 않는다. 자동 조치는 없다(`docs/CONTROL_CENTER.md`).

**원장과 테이블의 대조**: 매분 크론이 방의 답에 있는 칩을 원장의 합과, 닫힌 착석의 캐시아웃을 원장 행과 맞춰 보고, 두 번 이어서 같게 다르면 경고(`ledger_mismatch`)를 연다. 읽기만 하고 아무것도 고치지 않는다. 핸드 사이이고 방에 처리 중인 일이 없을 때만 비교한다(`apps/api/src/lib/ledger-watch.ts`, `docs/CONTROL_CENTER.md` '원장과 맞춰 보기').

**업적·도전과제·친구 테이블 알림**: 플레이 업적은 게임 워커가 핸드·토너먼트 기록 직후, 연속 접속은 매일 정리 작업이 `packages/db/src/achievementsSql.ts`의 SQL로 `user_badges`에 한 번만 쓴다(기록된 결과만 읽고, 머크한 패는 세지 않는다). 실패해도 핸드 기록은 그대로고, 업적과 도전과제도 위의 통계처럼 세 번까지 다시 시도한다. 도전과제는 같은 자리에서 `packages/db/src/challengesSql.ts`의 SQL로 그 핸드가 끝난 하루·주를, 회원이 과제를 열 때(`GET /api/me/challenges`) 오늘·이번 주를 다시 판정해 `challenge_completions`에 한 번만 쓴다(칩·원장과 무관, `docs/CHALLENGES.md`). 둘 다 시각은 그 일이 처음 일어난 때이고, 핸드를 나중 핸드보다 늦게 세면 시각만 앞당긴다. 한국 시간 날짜 계산은 `packages/db/src/days.ts` 하나를 통계와 함께 쓴다. 공개 테이블에 앉으면 룸이 바이인 커밋 뒤 친구에게 알림함 항목을 쓴다(`apps/game-worker/src/friend-table.ts`, 비공개·토너먼트 테이블은 쓰지 않음). 공개 범위는 `docs/SOCIAL.md`.

## 원본 저장소에서 가져온 것

| 출처 | 가져온 것 |
|---|---|
| Elite-Poker(MIT) | 카드·칩·좌석·타이머·액션바·테마·효과음 구조를 TypeScript로 재작성 |
| poker-engine-ts(MIT) | 의존성으로 사용(최소 패치 2건, 파일은 하나) |
| Ai-Poker | 라이선스가 불명확해 코드는 쓰지 않음. 구조만 참고 |

자세한 내용은 `THIRD_PARTY_NOTICES.md`와 `docs/INTEGRATION_ANALYSIS.md` 참고.
