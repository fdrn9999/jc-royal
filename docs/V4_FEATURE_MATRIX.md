# JC-ROYAL V4 기능표

기준: main `77124bf`, 운영 `77124bf`, 2026-12-30 11:00(KST) @@PENDING:기준 커밋@@. V4 지시서 7.1–7.9의 기능 영역마다 무엇이 있고 무엇이 없는지 적는다. 다른 문서를 옮기지 않고 라우트, 화면, 시험 파일을 이 커밋에서 찾아 확인했다. 이 문서를 쓰면서 시험을 다시 돌리지는 않았다. "시험" 칸은 그 기능을 다루는 파일이고, 이번 작업에서 바꾼 기능의 실행 결과는 해당 PR에 있다.

## 읽는 법

| 상태 | 뜻 |
|---|---|
| 있음 | 이번 작업 전부터 있다 |
| 이번에 추가 | 이번 작업(#78부터)에서 새로 만들어 main에 병합했다 |
| 이번에 개선 | 있던 기능을 이번 작업에서 고쳐 main에 병합했다 |
| 일부 | 일부만 있거나, 있지만 운영에서 꺼져 있다 |
| 없음 | main에 코드가 없다 |

- **병합, 배포, 켜짐은 다르다.** 운영은 `7f2b262`이다(2026-12-30 20:01 배포). #78–#130이 들어 있다. @@PENDING:배포 상태@@
- `332b860`을 배포한 뒤 운영에서 확인한 것은 버전, 상태 점검 응답, 로그인 전 화면뿐이다. 로그인한 뒤의 화면은 운영에서 확인하지 않았다. 그래서 "운영에 있음"과 "배포됨"은 코드가 운영 버전에 들어 있다는 뜻이지, 운영에서 눌러 보았다는 뜻이 아니다.
- 환경 변수로 된 기능 플래그는 둘이다: `MTT_ENABLED`, `TOURNAMENT_HANDS_ENABLED`. 값이 정확히 `1`일 때만 켜지고(`apps/api/src/lib/tournament.ts`), 운영에서는 둘 다 꺼져 있다. 봇, 소셜, 타임뱅크, 칩 리필, 추천은 환경 변수가 아니라 관리자 콘솔의 정책으로 조절한다.
- "플래그 없음"은 배포되면 바로 쓰인다는 뜻이다. "운영에 있음"과 "배포됨"은 둘 다 운영 버전에 들어 있다는 뜻이고, "배포됨"은 이번 작업의 변경까지 들어 있을 때 썼다.
- PR 칸의 "이전 #N"은 그 코드를 더하거나 바꾼 앞선 PR이다. PR로 찾지 못한 것은 "이전"이라고만 적었다.
- 경로를 줄여 적었다. `web/` = `apps/web/src/`, `api/` = `apps/api/src/`, `game/` = `apps/game-worker/src/`, `admin/` = `apps/admin/src/`, `engine/` = `packages/poker-engine/`, `int/` = `tests/integration/`, `e2e/` = `tests/e2e/`.

## 7.1 분석 센터

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| 내 통계: VPIP, PFR, 3벳, C벳, 쇼다운, AF, BB/100, 포지션별 표, 기간(7·30·90일, 전체) | 이번에 개선 | `/me`, `web/components/PlayStats.tsx`, `GET /api/me/stats` (`api/routes/me.ts`) | 플래그 없음, 운영에 있음. 기본은 일반 테이블 핸드이고 종류를 고를 수 있다(#110). 읽는 양을 줄인 #104까지 배포됐다 | 이전 #1, #48, #57, 이번 #82, #104 | `int/stats.test.ts`, `int/hand-stats.test.ts`, `e2e/stats.spec.ts`, `e2e/stats-mobile.spec.ts` |
| 기간별 추이 | 있음 | `GET /api/me/stats/trend` | 플래그 없음, 운영에 있음 | 이전 #1 | `int/stats.test.ts` |
| 손익 그래프 | 있음 | `web/components/PlayStats.tsx`의 `TrendChart`. 손익, 핸드 수, BB/100, VPIP, 쇼다운 지표 가운데 하나를 골라 본다 | 플래그 없음, 운영에 있음 | 이전 #1, #57 | `e2e/stats-mobile.spec.ts` |
| 표본이 적을 때의 안내(30핸드 미만, BB/100은 1,000핸드 미만) | 있음 | `web/components/PlayStats.tsx` | 플래그 없음, 운영에 있음 | 이전 #57 | `e2e/stats.spec.ts` |
| 통계를 게임 종류(일반 테이블·SNG·MTT)와 블라인드로 나누기 | 이번에 추가 | `GET /api/me/stats`와 `/api/me/stats/trend`의 `scope`, `bb`(`api/routes/me.ts`), `web/components/PlayStats.tsx`, `web/pages/Me.tsx` | 플래그 없음, 배포됨(07:28). 대회 핸드 기록이 운영에서 꺼져 있어 지금 표본은 일반 테이블뿐이다 | #110 | `api/routes/me.test.ts`, `apps/web/test/play-stats.test.ts`, `int/stats.test.ts`, `e2e/stats-filter.spec.ts`, `e2e/stats-mobile.spec.ts` |
| 헤즈업과 멀티웨이 나누기 | 없음 | – | – | – | – |
| 핸드 목록과 필터(기간, 포지션, 결과, 팟 크기, 태그, 북마크) | 이번에 개선 | `/me/hands`, `web/pages/Hands.tsx`, `GET /api/me/hands` | 플래그 없음, 운영에 있음. 팟 크기는 실제로 겨룬 팟으로 거른다(#91) | 이전 #6, 이번 #91 | `int/hand-notes.test.ts`, `e2e/hand-review.spec.ts`, `e2e/hand-review-mobile.spec.ts` |
| 핸드 메모, 태그, 북마크 | 이번에 개선 | `web/components/HandNotes.tsx`, `api/lib/handNotes.ts`, `PUT /api/me/hands/:id/note` | 플래그 없음, 운영에 있음. 쓰다 만 메모를 다른 화면에 다녀와도 지킨다(#142 배포됨, #143 @@PENDING:#143 배포@@) | 이전 #6, 이번 #142, #143 | 위와 같음, `api/lib/handNotes.test.ts` |
| 핸드 기록 내보내기(CSV·JSON) | 이번에 추가 | `web/components/HandExport.tsx`, `api/lib/handExport.ts`, `GET /api/me/hands/export` | 플래그 없음. 배포됨 | #109 | `api/lib/handExport.test.ts`, `int/hand-export.test.ts`, `e2e/hand-export.spec.ts`, `e2e/hand-export-mobile.spec.ts` |
| 세션 리포트: 앉았다 일어난 한 번마다 결과, 손익 곡선, 포지션, 큰 팟 | 이번에 추가 | `/me/sessions`, `/me/sessions/:id`, `GET /api/me/play-sessions(/:id)`, `web/pages/PlaySessions.tsx`, `web/components/PlaySession.tsx`, `api/lib/playSessions.ts` | 플래그 없음, 배포됨(08:23). 이미 저장된 기록만으로 계산한다 | #119 | `int/play-sessions.test.ts`, `api/lib/playSessions.test.ts`, `apps/web/test/play-sessions.test.ts`, `e2e/play-sessions.spec.ts`, `e2e/play-sessions-mobile.spec.ts` |
| 테이블 HUD(좌석을 누르면 열리는 카드 안의 통계) | 있음 | `web/game/SeatHud.tsx`, `GET /api/players/:id/hud` (`api/routes/players.ts`) | 플래그 없음, 운영에 있음. 대회 범위는 `TOURNAMENT_HANDS_ENABLED`가 꺼져 있어 운영에서는 표본이 없다 | 이전 #57 | `int/players.test.ts`, `e2e/hud.spec.ts`, `apps/web/test/seat-hud.test.ts` |

## 7.2 플레이어 메모

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| 회원이 다른 플레이어에게 남기는 비공개 메모와 색 표시 | 이번에 추가 | 테이블의 플레이어 카드, `/me/players`, `/api/me/player-notes`(`api/routes/player-notes.ts`), `web/components/PlayerNote.tsx`, 마이그레이션 `0048` | 플래그 없음, 배포됨(20:01) | #130 | `int/player-notes.test.ts`, `e2e/player-notes.spec.ts` |

관리자 콘솔의 회원 메모(`POST /api/admin/users/:id/notes`)는 운영용이고 이 기능과 다르다. 핸드 메모(7.1)는 핸드에 붙는 것이다.

## 7.3 핸드 연구실

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| 핸드 리플레이 | 이번에 개선 | `/me/hands/:id`, `web/game/HandReplay.tsx`, `web/game/replay.ts` | 플래그 없음, 운영에 있음. 콜하지 않은 베팅을 사이드 팟으로 적지 않는다(#131, 배포됨) | 이전 #2, 이번 #131 | `e2e/replay-layout.spec.ts`, `e2e/replay-modes.spec.ts`, `e2e/replay-timeline.spec.ts`, `e2e/replay-window.spec.ts`, `e2e/replay-mobile.spec.ts`, `apps/web/test/replay.test.ts` |
| 리플레이 공유 이미지 | 있음 | `web/game/ShareDialog.tsx`, `web/game/ReplayCapture.tsx` | 플래그 없음, 운영에 있음 | 이전 #18 | `e2e/replay-share.spec.ts`, `e2e/share.spec.ts`, `apps/web/test/share.test.ts` |
| 결정 되돌아보기: 팟 오즈, SPR, 유효 스택, 학습용 오픈 레인지와 비교 | 있음 | `web/game/StrategyPanel.tsx`, `web/game/strategy.ts`, `web/game/potOdds.ts` | 플래그 없음, 운영에 있음. 휴리스틱이고 솔버 결과가 아니다 | 이전 #6, #35 | `e2e/replay-strategy.spec.ts`, `apps/web/test/strategy.test.ts` |
| 솔버 빈도 | 없음 | 연결할 자리만 있다: `SOLVER_PROVIDERS = []` (`web/game/strategy.ts`) | 화면은 연결된 솔버가 없다고 알린다 | – | – |
| 끝난 핸드에서 관련 강의로 가는 링크 | 있음 | `web/academy/handLinks.ts` | 플래그 없음, 운영에 있음 | 이전 #6 | `e2e/academy-followups.spec.ts`, `apps/web/test/academy-followups.test.ts` |
| 입문 강의, 정해진 상황 연습, 복습, 진도 | 있음 | `/academy/*`, `web/academy/`, `/api/academy/progress` | 플래그 없음, 운영에 있음 | 이전 #1 | `e2e/academy.spec.ts`, `e2e/academy-mobile.spec.ts`, `int/academy.test.ts`, `apps/web/test/academy.test.ts` |
| 봇과 하는 자유 연습 | 있음 | `/academy/practice/free`, `web/academy/practice/free.ts` | 플래그 없음, 운영에 있음. 브라우저 안에서만 돌고, 그 핸드는 서버의 핸드 기록과 통계에 들어가지 않는다 | 이전 #57 | `e2e/practice.spec.ts`, `apps/web/test/practice-review.test.ts` |
| GTO 과정: 모듈 열 개, 퀴즈, 용어집, 복습 | 있음 | `/academy/gto/*`, `web/academy/gto/` | 플래그 없음, 운영에 있음 | 이전 #15 | `apps/web/test/gto.test.ts`, `apps/web/test/gto-sync.test.ts` |
| 내 핸드로 하는 연습: 끝난 내 핸드의 결정 지점에서 다시 답하기 | 이번에 추가 | `/academy/gto/mine`, `/academy/gto/mine/:id`, `web/academy/gto/mine.tsx`, `web/academy/gto/own.ts` | 플래그 없음, 배포됨(07:28). 끝난 핸드만 쓴다. 솔버 결과가 아니다 | #115 | `apps/web/test/gto-own.test.ts`, `e2e/gto-mine.spec.ts`, `e2e/gto-mine-mobile.spec.ts` |

## 7.4 토너먼트

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| SNG(2–9명): 등록, 취소, 자동 시작, 블라인드 레벨, 순위 | 이번에 개선 | `/tournaments`, `api/routes/tournaments.ts`, `game/tournament.ts` | 플래그 없음, 배포됨. 바뀐 것은 아래의 자동 시작과 대회 결과다 | 이전 #6, 이번 #89, #96 | `int/tournaments.test.ts`, `game/tournament.test.ts`, `e2e/tournament-mobile.spec.ts` |
| 비공개 대회(참가 코드, 초대) | 이번에 개선 | `api/routes/tournaments.ts` | 플래그 없음, 배포됨. 차단한 사이의 초대는 무효다(#96) | 이전 #48, #57, 이번 #96 | `int/private-tournament.test.ts`, `int/tournament-invite.test.ts`, `e2e/tournament-private-mobile.spec.ts` |
| 실패한 자동 시작 다시 시도, 멈춘 대회 운영 경고 | 이번에 추가 | `api/lib/tournament-ops.ts` | 플래그 없음, 배포됨 | #89 | `api/lib/tournament-ops.test.ts`, `int/tournament-ops.test.ts`, `e2e/ops-log.spec.ts` |
| 대회 결과 다시 쓰기, 대회 칩 합계 확인 | 이번에 추가 | `game/tournament.ts`, `game/room.ts` | 플래그 없음, 배포됨. 합계가 다르면 콘솔에 알리기만 하고 칩을 바꾸지 않는다 | #96 | `game/room.test.ts` |
| 블라인드 구조 미리 보기: 지금 레벨, 다음 레벨, 전체 레벨 표 | 있음 | `web/pages/Tournaments.tsx`(`tn-levels`) | 플래그 없음, 운영에 있음 | 이전 #6 | – |
| 참가자 목록과 정원 | 있음 | `web/pages/Tournaments.tsx`(`tn-entries`), `api/routes/tournaments.ts` | 플래그 없음, 운영에 있음. 인원은 전체 수를 보이고 이름은 12명까지만 보인다. SNG는 최대 9명이라 모두 보이고, 꺼져 있는 MTT에서는 모자란다 | 이전 #6 | `e2e/tournament-mobile.spec.ts` |
| 관리자: 템플릿, 시작, 취소, 일시정지, 재개, 중단, 복구 | 이번에 개선 | `/tournaments`(콘솔), `api/routes/admin-tournaments.ts` | 플래그 없음, 운영에 있음. 복구 목록에 멈춘 MTT 테이블도 나온다(#105, 배포됨) | 이전 #6, #38, 이번 #89, #105, #139 | `int/tournaments.test.ts`, `e2e/admin-templates.spec.ts` |
| MTT(정원 60명까지): 테이블 나누기, 균형 맞추기, 테이블 합치기, 파이널 테이블 | 일부 | `game/coordinator.ts`, `game/mtt.ts` | `MTT_ENABLED`, **운영에서 꺼짐**. 코드는 #105까지 배포됐다 | 이전 #57, 이번 #105(멈춘 테이블 경고, 재시작 뒤 복구) | `game/mtt.test.ts`, `game/coordinator.test.ts`, `int/mtt.test.ts`(13명, 3테이블), `e2e/mtt-stranded.spec.ts`, `e2e/tournament-mtt-admin-mobile.spec.ts` |
| 대회 핸드 기록과 대회 통계 | 일부 | `recordHandsSql` (`api/lib/tournament.ts`), `tournaments.record_hands` | `TOURNAMENT_HANDS_ENABLED`, **운영에서 꺼짐**. 켠 뒤에 여는 대회부터 적용된다 | 이전 #61 | `int/tournament-hands.test.ts`, `e2e/hands-tournament.spec.ts` |
| 앤티, BB 앤티 | 없음 | 엔진 설정이 `antePolicy: { type: 'none' }`로 고정 (`engine/src/hand.ts`) | – | – | – |
| 휴식 시간 | 없음 | – | – | – | – |
| 핸드 포 핸드, 파이널 테이블 버튼 뽑기 | 없음 | – | – | – | – |
| 늦은 등록, 리바이·애드온, 예약 시작, 참가비와 상금 | 없음 | – | – | – | – |

MTT를 켜기 전에 남은 시험과 기능은 [TOURNAMENT_MTT.md](TOURNAMENT_MTT.md)의 "켜기 전에 남은 것"에 있다.

## 7.5 관전과 방송

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| 앉지 않고 테이블 보기(테이블마다 허용 여부 설정) | 있음 | `/table/:id`, `game/room-view.ts`, `game/room-facts.ts` | 플래그 없음, 운영에 있음. 관전자는 진행 중인 핸드의 홀 카드를 받지 않는다 | 이전 #1 | `int/multiplayer.test.ts`, `int/private-access.test.ts`, `e2e/private-access.spec.ts` |
| 대회 테이블 관전과 대회 줄(레벨, 블라인드, 남은 인원) | 있음 | `web/game/TournamentHud.tsx`, `tourneyView` (`game/room-view.ts`) | 플래그 없음, SNG는 운영에 있음. MTT는 `MTT_ENABLED`와 함께 꺼짐 | 이전 #6 | `e2e/tournament-mobile.spec.ts` |
| 지연 관전 | 없음 | – | – | – | – |
| 방송 화면(OBS용) | 없음 | – | – | – | – |

관리자 관제 화면(7.7)은 테이블의 상태를 보는 곳이고 관전이 아니다. 플레이어의 카드는 나오지 않는다.

## 7.6 로비

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| 테이블 목록: 탭, 인원·블라인드 필터, 검색 | 있음 | `/`, `web/pages/Lobby.tsx`, `web/lib/lobby.ts`, `GET /api/tables` | 플래그 없음, 운영에 있음 | 이전 #1, #76 | `e2e/lobby.spec.ts`, `e2e/lobby-mobile.spec.ts`, `apps/web/test/lobby.test.ts` |
| 빠른 참가 | 있음 | `web/components/QuickPlay.tsx`, `POST /api/tables/quick` | 플래그 없음, 운영에 있음 | 이전 #1 | `int/quickplay.test.ts`, `e2e/quickplay.spec.ts`, `e2e/quickplay-mobile.spec.ts` |
| 즐겨찾기, 최근 방문 | 있음 | `web/lib/lobby.ts` | 플래그 없음, 운영에 있음 | 이전 #1, #6 | `e2e/lobby.spec.ts`, `apps/web/test/lobby.test.ts` |
| 내 좌석과 대기 순번 표시, 테이블로 돌아가기 | 있음 | `web/pages/Lobby.tsx`, `api/routes/tables.ts` | 플래그 없음, 운영에 있음 | 이전 #39 | `int/lobby-participation.test.ts`, `e2e/lobby-participation.spec.ts`, `e2e/lobby-participation-mobile.spec.ts` |
| 대기 명단: 첫 순번의 자리를 잡아 두는 동안 남는 빈자리에는 앉을 수 있음 | 이번에 개선 | `game/room.ts`, `game/room-view.ts` | 플래그 없음, 배포됨 | 이번 #99 | `game/room.test.ts` |
| 목록 실시간 갱신(연결이 안 되면 주기적으로 읽음) | 있음 | `/ws/realtime`, `web/lib/realtime.ts` | 플래그 없음, 운영에 있음 | 이전 #40 | `int/realtime-public.test.ts`, `e2e/realtime-client.spec.ts`, `e2e/realtime-resync.spec.ts` |
| 회원이 만드는 방(비공개 코드 포함) | 이번에 개선 | `web/components/Rooms.tsx`, `api/routes/rooms.ts` | 플래그 없음, 배포됨. 만든 회원이 탈퇴하면 방 이름이 "탈퇴한 회원의 방"으로 바뀐다(#88) | 이전 #1, 이번 #88 | `int/rooms.test.ts`, `int/privacy.test.ts`, `e2e/rooms.spec.ts`, `e2e/rooms-mobile.spec.ts` |
| 친구의 접속 상태와 테이블 초대 | 있음 | `/friends`, `GET /api/friends/presence`, `POST /api/friends/:userId/invite` (`api/routes/social.ts`) | 플래그 없음, 운영에 있음. 상태는 온라인·자리 비움·오프라인이고, 오프라인이면 마지막 접속 시각도 보인다 | 이전 #1, #13 | `int/presence.test.ts`, `int/social.test.ts`, `e2e/social.spec.ts` |
| 친구가 앉은 공개 테이블 보기 | 없음 | 접속 상태 응답에 테이블 정보가 없다 (`packages/types/src/presence.ts`) | – | – | – |
| 점검 중 안내: 방 만들기, 빠른 참가, 입장 단추를 끄고 이유를 보인다 | 있음 | `web/pages/Lobby.tsx`, `web/components/MaintenanceNote.tsx`, `web/lib/service.ts` | 플래그 없음, 운영에 있음 | 이전 #6 | `int/service.test.ts`, `e2e/service.spec.ts` |
| 테이블의 평균 팟, 시간당 핸드 수 | 없음 | 로비와 `GET /api/tables`에 없다. 평균 팟은 내 통계(`web/pages/Me.tsx`)에만 있다 | – | – | – |

## 7.7 관리자 운영

화면은 모두 관리자 콘솔(`apps/admin`)에 있고, API는 `/api/admin` 아래에 있다. 관리자 작업 32가지를 그 기록과 한 번에 저장하는 #93은 여러 화면에 걸쳐 있어 "관리 이력" 줄에만 적었다. 표에 따로 적지 않은 콘솔 화면도 있다: `/tables/time-bank`, `/tables/social`, `/referrals`, `/economy/refill`, `/hands`, `/board`, `/messages`, `/academy`, `/service/brand`.

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| 대시보드: 회원, 접속, 테이블, 최근 24시간 핸드, 서버 상태 | 이번에 개선 | `/`, `admin/pages/Dashboard.tsx`, `GET /dashboard`, `GET /ops/live` | 플래그 없음, 운영에 있음. 분당 핸드 수는 없다 | 이전 #2, 이번 #139 | `int/ops.test.ts`, `api/lib/ops.test.ts` |
| 실시간 관제 | 이번에 개선 | `/control-center`, `api/routes/admin-monitor.ts`, `/ws/admin/monitor` | 플래그 없음, 운영에 있음. 읽지 못한 값을 0으로 보이지 않고, 보고 있는 동안 운영 경고를 1분마다 다시 읽는다(#140) | 이전 #44, 이번 #140 | `int/admin-monitor.test.ts`, `int/admin-monitor-socket.test.ts`, `e2e/control-center.spec.ts`, `e2e/control-center-mobile.spec.ts`, `e2e/console-watch.spec.ts` |
| 운영 경고와 사건 기록 | 이번에 개선 | `/ops`, `/ops/alerts/:id`, `api/lib/ops-watch.ts`, `api/routes/admin-ops.ts` | 플래그 없음, 배포됨. 테이블이 비거나 닫힌 뒤에도 기록되지 않은 핸드를 찾고(#78), 멈춘 대회(#89)와 멈춘 MTT 테이블(#105)도 찾는다 | 이전 #48, 이번 #78, #89, #105 | `api/lib/ops-watch.test.ts`, `int/ops-log.test.ts`, `e2e/ops-log.spec.ts`, `e2e/ops-log-mobile.spec.ts` |
| 테이블 비상 조작: 일시정지, 입장 막기, 안전하게 닫기 | 이번에 개선 | `admin/pages/Console.tsx`, `admin/pages/ControlCenter.tsx` | 플래그 없음, 운영에 있음. 답을 받지 못한 조작을 같은 요청으로 다시 보낸다(#138, 배포됨) | 이전 #2, 이번 #138 | `int/emergency.test.ts`, `int/admin-concurrency.test.ts`, `e2e/emergency.spec.ts`, `e2e/console-table.spec.ts` |
| 회원 관리: 검색, 활동 흐름, 메모, 정지, 칩 조정 | 이번에 개선 | `/users`, `/users/:id`, `api/routes/admin.ts` | 플래그 없음, 배포됨. 긴 검색어(#79)와 100개가 넘는 목록(#80)도 처리한다. 상세 화면은 주소에 있는 회원만 보인다(#134, 배포됨) | 이전 #2, 이번 #79, #80, #134 | `int/admin.test.ts`, `int/admin-lists.test.ts`, `int/admin-bulk.test.ts`, `int/search.test.ts`, `int/members.test.ts` |
| 회원 목록 CSV | 있음 | `POST /users/export`, `api/lib/csv.ts` | 플래그 없음, 운영에 있음 | 이전 | `api/lib/csv.test.ts`, `int/admin.test.ts`, `e2e/admin.spec.ts` |
| 칩 경제와 원장 대조 | 이번에 개선 | `/economy`, `/reconcile`, `/ledger`, `api/lib/economy.ts` | 플래그 없음, 운영에 있음. 불일치 목록은 아직 처리하지 않은 것을 먼저 보인다(#139, 배포됨) | 이전 #2, 이번 #139 | `int/economy.test.ts`, `api/lib/economy.test.ts`, `e2e/economy.spec.ts`, `e2e/console-lists.spec.ts`, `e2e/console-details.spec.ts` |
| 원장 정합성 모니터(돈 기록은 읽기만 하고, 어긋나면 운영 경고) | 이번에 추가 | `api/lib/ledger-watch.ts`, `api/lib/ops-watch.ts`, 마이그레이션 `0049_ledger_watch.sql`, 콘솔의 경고 목록 | 플래그 없음. 운영에 배포됨(12-30 10:47) | #116 | `api/lib/ledger-watch.test.ts`, `api/lib/ops-watch.test.ts`, `int/ops-log.test.ts`, `e2e/ops-log.spec.ts`, `e2e/ops-log-mobile.spec.ts` |
| 관리 이력 | 이번에 개선 | `/audit`, `api/lib/audit.ts` | 플래그 없음, 배포됨. 관리자 작업 32가지를 그 기록과 한 번에 저장한다(#93) | 이전 #2, 이번 #79, #93 | `api/routes/admin-records.test.ts`, `int/admin-permissions.test.ts`, `int/admin-bulk.test.ts` |
| 관리자 권한과 세션 | 있음 | `/security`, `api/routes/admin-security.ts` | 플래그 없음, 운영에 있음 | 이전 #2 | `int/admin-permissions.test.ts`, `e2e/admin-grants-mobile.spec.ts` |
| 콘솔 2단계 인증 | 없음 | 코드가 없다. 방식과 도입은 오너가 정한다 | – | – | – |
| 서비스 공지와 점검 안내 | 이번에 개선 | `/service`, `api/routes/admin-service.ts`, 회원 화면 `/maintenance` | 플래그 없음, 운영에 있음. 답을 받지 못한 공지를 다시 보내도 한 번만 올라간다(#136) | 이전 #2, 이번 #136 | `int/service.test.ts`, `e2e/service.spec.ts`, `e2e/console-notices.spec.ts` |
| 운영 통계(가입, 활동, 핸드) | 있음 | `/stats`, `api/routes/admin-stats.ts` | 플래그 없음, 운영에 있음 | 이전 #2 | `int/admin-analytics.test.ts`, `e2e/analytics.spec.ts`, `e2e/analytics-mobile.spec.ts` |
| 콘솔의 창과 단추: 겹친 요청, 창 안의 거절 이유 | 이번에 개선 | `admin/lib.tsx`, `admin/ui.tsx`, `admin/pages/Console.tsx` | 플래그 없음. 배포됨 | #108 | `e2e/console-actions.spec.ts`, `e2e/admin-sync-mobile.spec.ts` |
| 서비스 상태 페이지 | 없음 | – | – | – | – |
| 문의 티켓 | 없음 | 신고 처리(7.8)만 있다 | – | – | – |

## 7.8 공정한 플레이

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| 카드 섞기: 서버에서 `crypto.getRandomValues`로 섞음 | 있음 | `engine/src/deck.ts` | 플래그 없음, 운영에 있음 | 이전(시험 #73) | `engine/test/deck.test.ts` |
| 이상 플레이 신호: 칩이 한쪽으로 넘어간 것으로 보이는 회원 쌍 목록(7일, 30일) | 이번에 개선 | `/reports`(콘솔)의 "이상 신호" 탭, `admin/pages/Integrity.tsx`, `api/lib/integrity.ts`, `api/routes/admin-integrity.ts` | 플래그 없음, 배포됨. 핸드가 치러진 때의 블라인드로 판정한다(#91) | 이전 #35, 이번 #91 | `api/lib/integrity.test.ts`, `int/admin-integrity.test.ts`, `e2e/integrity-admin.spec.ts` |
| 신호에서 검토 열기(신고 대기열로 보냄) | 있음 | `POST /api/admin/integrity/review` | 플래그 없음, 운영에 있음 | 이전 #35 | 위와 같음 |
| 회원 신고와 처리: 심각도, 담당자, 메모, 결과 안내 | 이번에 개선 | `api/routes/reports.ts`, `admin/pages/Reports.tsx` | 플래그 없음, 운영에 있음. 정지 버튼은 권한이 있을 때만 보인다(#138, 배포됨) | 이전 #1, 이번 #138 | `int/reports-workflow.test.ts`, `e2e/reports.spec.ts` |
| 같은 사람의 여러 계정 의심 | 일부 | 따로 찾아 주는 화면은 없다. 다른 신호가 있는 쌍에만 같은 네트워크 표시를 더하고(`api/lib/integrity.ts`), 추천 목록에 같은 네트워크를 표시한다(`api/routes/admin-referral.ts`). 신고와 정지에 쓸 사유가 있다(`admin/adminTemplates.ts`) | 플래그 없음, 운영에 있음. 그 표시만으로는 증거가 아니라고 화면에 적혀 있다 | 이전 #6, #35, #38 | `api/lib/integrity.test.ts` |
| 반복해서 연결을 끊는 행동 신호 | 없음 | 연결 끊김은 따로 세지 않는다 | – | – | – |
| 자동 제재 | 없음(의도) | 신호와 신고는 운영자가 살펴볼 자료이고, 정지는 사람이 한다 | – | – | `int/reports-workflow.test.ts`, `e2e/integrity-admin.spec.ts` |
| 회원 차단 | 이번에 개선 | `api/routes/social.ts` | 플래그 없음, 배포됨. 차단한 사람의 대회 초대는 무효가 된다(#96) | 이전 #1, 이번 #96 | `int/social.test.ts`, `e2e/social-safety.spec.ts` |
| 봇 좌석 표시 | 있음 | `web/game/Seat.tsx`, `web/components/MemberName.tsx` | 플래그 없음, 운영에 있음 | 이전 #6 | `e2e/bots-icon.spec.ts`, `e2e/bots-mobile.spec.ts` |

신호의 뜻과 처리 방법은 [ADMIN_SECURITY.md](ADMIN_SECURITY.md)에 있다.

## 7.9 봇 AI

| 기능 | 상태 | 코드 위치 | 플래그·운영 | PR | 시험 |
|---|---|---|---|---|---|
| 결정 엔진(`bot-ai-2.2`): 자기 카드와 공개 정보만 사용 | 이번에 개선 | `engine/src/bot.ts`, `engine/src/ai/` | 플래그 없음, 배포됨. 봇이 따거나 잃을 수 있는 칩만 센다(#85), 콜 값보다 많이 넣지 않는다(#86) | 이전 #17, 이번 #85, #86 | `engine/test/bot-ai.test.ts`, `engine/test/bot.test.ts` |
| 포지션, 스택 깊이, SPR | 있음 | `engine/src/ai/postflop.ts`(`sprOf`), `engine/src/ai/preflop.ts` | 플래그 없음, 배포됨 | 이전 #17 | `engine/test/bot-ai.test.ts` |
| 3벳과 4벳, 벳 크기, 밸류와 블러프의 비율 | 이번에 개선 | `engine/src/ai/preflop.ts`, `engine/src/ai/postflop.ts` | 플래그 없음, 배포됨. 따거나 잃을 수 있는 칩만 센다(#85) | 이전 #17, 이번 #85 | `engine/test/bot-ai.test.ts` |
| 여러 명이 남은 팟, 턴·리버 배럴과 방어 | 이번에 개선 | `engine/src/ai/equity.ts`(상대마다 다른 레인지로 계산), `engine/src/ai/postflop.ts` | 플래그 없음, 배포됨. 따거나 잃을 수 있는 칩만 센다(#85) | 이전 #17, 이번 #85 | `engine/test/bot-ai.test.ts` |
| 난이도 네 가지, 스타일 여섯 가지(자동 혼합은 캐주얼을 뺀 다섯 가지에서 고름) | 있음 | `engine/src/ai/persona.ts`, `packages/types/src/bots.ts` | 콘솔의 테이블 설정과 봇 계정별 설정 | 이전 #17, #35 | `engine/test/bot-ai.test.ts`, `int/bots.test.ts` |
| 상대 적응: 공개된 액션과 쇼다운만 셈 | 있음 | `engine/src/ai/profile.ts`, `game/opp-stats.ts` | 플래그 없음, 운영에 있음. 테이블마다 따로이고 테이블이 닫히면 사라진다 | 이전 #17 | `game/opp-stats.test.ts` |
| 봇별 난이도, 스타일, 바이인 | 이번에 개선 | `/bots`, `PUT /api/admin/bots/:id/profile` | 콘솔에서 조절. 목록이 처리한 뒤에도 필터와 페이지를 지킨다(#137, 배포됨) | 이전 #34, 이번 #137 | `int/bots.test.ts`, `int/bot-profiles-migration.test.ts` |
| 앉기, 일어나기, 봇 기금, 비상 정지 | 있음 | `game/bots.ts`, `api/routes/admin-bots.ts` | 콘솔의 봇 정책 | 이전 #6, #77, 이번 #81(시험만) | `game/bots.test.ts`, `game/bot-fund.test.ts`, `int/bots.test.ts`, `e2e/bots-admin.spec.ts` |
| 핸드가 끝난 뒤의 카드 공개와 반응 | 있음 | `game/bot-manners.ts` | 플래그 없음, 운영에 있음. 반응은 테이블의 소셜 정책을 따른다 | 이전 #35 | `game/bot-manners.test.ts` |
| 난이도별 봇 플레이 성향(VPIP, PFR 등)과 비교 기준 | 이번에 개선 | `game/bot-stats.ts`, `admin/botExpect.ts` | 플래그 없음, 배포됨. 비교 기준은 `bot-ai-2.2` 시뮬레이션의 값이다 | 이전 #18, 이번 #85 | `game/bot-stats.test.ts` |
| 시뮬레이션 | 일부 | `engine/sim/` | 같은 시드로 다시 돌리면 같은 결과가 나온다. CI에서는 돌지 않고 손으로 돌린다. 결과를 저장해 두고 견주는 전략 회귀 시험은 없다. CI가 지키는 것은 `bot-ai.test.ts`의 규칙 시험이다 | 이전 #17, 이번 #85 | – |
| 실제 회원과의 플레이로 봇의 세기를 잰 기록 | 없음 | [BOT_AI.md](BOT_AI.md)에도 재지 않았다고 적혀 있다 | – | – | – |

봇은 솔버도 AI API도 쓰지 않는다. 시뮬레이션의 방법, 수치, 한계는 [BOT_AI.md](BOT_AI.md) 11절과 12절에 있다.

## 새 기능 후보 채점

배점은 사용자 가치 30, 실현 가능성 20, 서비스 완성도 20, 유지보수성 15, 성능·보안 안정성 15이다. **점수는 코드를 읽고 매긴 판단이고 측정값이 아니다.** 이미 있는 기능(빠른 참가, 로비 즐겨찾기·최근 방문·필터, 결정 되돌아보기, 핸드 메모, 이상 플레이 신호, 운영 경고 기록, 관리자 CSV)은 후보에서 뺐다.

| 후보 | 영역 | 가치 | 가능성 | 완성도 | 유지 | 안정 | 합 | 근거 | 지금 상태 |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| 플레이어 개인 메모 | 7.2 | 26 | 18 | 17 | 13 | 13 | 87 | 테이블에서 바로 쓴다. 메모는 쓴 계정만 봐야 한다 | 구현, 배포됨(#130) |
| 세션 리포트 | 7.1 | 25 | 18 | 17 | 13 | 13 | 86 | 이미 저장된 기록만으로 계산된다 | #119로 병합, 배포됨 |
| 내 핸드로 하는 연습 | 7.3 | 23 | 18 | 16 | 13 | 14 | 84 | 서버와 DB를 바꾸지 않는다. 끝난 핸드만 쓴다 | #115로 병합, 배포됨 |
| 원장 정합성 모니터 | 7.7 | 17 | 18 | 19 | 13 | 14 | 81 | 읽기 전용이다. 회원에게는 보이지 않는다 | #116으로 배포(12-30 10:47) |
| 핸드·세션 내보내기(CSV·JSON) | 7.1 | 18 | 19 | 14 | 14 | 13 | 78 | CSV 코드가 이미 있다. 내 기록만 담고, 다른 플레이어의 카드는 담지 않는다 | 핸드는 #109로 배포됐다. 세션 내보내기는 없다 |
| 통계 범위 나누기(게임 종류, 블라인드) | 7.1 | 20 | 15 | 17 | 12 | 12 | 76 | 대회 핸드 기록이 운영에서 꺼져 있어 지금 표본은 일반 테이블뿐이다 | #110으로 병합, 배포됨 |
| 헤즈업·멀티웨이 나누기 | 7.1 | 16 | 15 | 14 | 12 | 12 | 69 | 핸드마다 플랍을 본 인원을 계산해야 한다 | 만들지 않음 |
| 휴식·앤티·BB 앤티 | 7.4 | 20 | 11 | 17 | 10 | 10 | 68 | 엔진, 화면, 봇, 기록이 모두 바뀐다 | 만들지 않음 |
| 서비스 상태 페이지 | 7.7 | 14 | 16 | 14 | 12 | 12 | 68 | 장애 때도 열려야 쓸모가 있다 | 만들지 않음 |
| 친구가 앉은 공개 테이블 보기 | 7.6 | 18 | 14 | 14 | 11 | 9 | 66 | 회원이 어디에 있는지를 알리는 기능이다 | 만들지 않음 |
| 문의 티켓 | 7.7 | 15 | 13 | 15 | 10 | 11 | 64 | 개인정보를 받아 보관하게 된다 | 만들지 않음 |
| 지연 관전·방송 화면 | 7.5 | 15 | 9 | 13 | 9 | 8 | 54 | 테이블의 사건을 늦춰 내보내는 새 경로가 필요하다 | 만들지 않음 |

계획한 순서는 위의 네 개를 먼저 배포까지 마친 뒤 내보내기와 통계 범위로 넘어가는 것이었다. 실제로는 내보내기(#109)와 통계 범위(#110)가 먼저 병합됐다.

### 70점 아래를 이번에 만들지 않은 이유

| 후보 | 합 | 만들지 않은 이유 | 다시 볼 때 |
|---|---:|---|---|
| 헤즈업·멀티웨이 나누기 | 69 | 저장된 값만으로는 바로 나눌 수 없고, 핸드마다 플랍을 본 인원을 따로 계산해야 한다 | 통계 범위 나누기(#110)가 배포되어 조건은 채워졌다. 로드맵의 다음 할 일이다 |
| 휴식·앤티·BB 앤티 | 68 | 엔진 라이브러리에는 앤티 설정이 있지만 어댑터, 화면, 봇, 핸드 기록이 모두 바뀐다. MTT가 꺼져 있어 급하지 않다 | MTT를 켜기로 할 때 |
| 서비스 상태 페이지 | 68 | 점검 안내는 이미 있다. 같은 Worker에 두면 그 Worker에 장애가 났을 때 함께 열리지 않는다 | 서비스와 따로 둘 곳을 정한 뒤 |
| 친구가 앉은 공개 테이블 보기 | 66 | 위치를 공개하는 일이라 본인이 동의하는 설정이 먼저 있어야 한다. 지금은 초대로 부를 수 있다 | 동의 설정을 설계한 뒤 |
| 문의 티켓 | 64 | 개인정보 보관 기간과 답변 담당이 먼저 정해져야 한다 | 두 가지를 정한 뒤 |
| 지연 관전·방송 화면 | 54 | 새 전송 경로가 필요하고, 진행 중인 핸드의 정보가 일찍 나가지 않게 하는 설계와 시험이 가장 크다 | 따로 설계 문서를 쓴 뒤 |

채점표에 없는 "없음" 항목(솔버 빈도, 핸드 포 핸드, 늦은 등록, 리바이·애드온, 예약 시작, 분당 핸드 수 등)은 이번에 채점하지 않았다.
