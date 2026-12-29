# poker-engine-ts 통합 노트

JC ROYAL은 `poker-engine-ts@0.1.3`(MIT)을 게임 규칙의 **유일한 판단 주체**로 사용한다. 합법 액션, 턴 순서, 스트리트 진행, 쇼다운 평가, 팟·사이드팟 정산은 모두 엔진의 `SessionManager.applyIntent`가 결정한다. 어댑터(`packages/poker-engine`)는 엔진이 호스트에게 맡기는 부분과, 통합 과정에서 발견한 엔진 결함의 보정만 담당한다.

## 어댑터의 책임

| 항목 | 내용 |
|---|---|
| 덱 | `crypto.getRandomValues` + 거부 샘플링 Fisher–Yates(`secureShuffledDeck`). 고정 덱은 테스트에서만 `deck` 인자로 주입 |
| 핸드 단위 세션 | 핸드마다 새 `SessionManager`를 만든다. 좌석·버튼(`nextButtonSeat`)·블라인드는 테이블 룸이 결정 |
| 홀카드 배분 | 버튼 왼쪽부터 시계방향으로 `dealHoleCards`. 결과를 `initialSnapshot`에 넣고 `SessionManager.resume` |
| 액션 매핑 | UI 액션(`fold/check/call/bet/raise/allin`, bet·raise는 "to" 총액)을 엔진 intent로 변환. intent id 멱등성(중복 제출 거부) |
| 투영 | 보는 사람별 좌석 정보. 본인 홀카드와 쇼다운 공개 카드만 포함(`partitionShowdownByVisibility`) |
| 공개 액션 | `publicActions()`: 지금까지의 액션(블라인드 포함, 좌석·스트리트·종류·넣은 칩). 비공개 정보가 없어 핸드 중에도 쓸 수 있고, 핸드 기록의 `actions`와 테이블 봇(`docs/BOT_AI.md`)이 같은 목록을 쓴다 |
| 영속화 | `persist()` → JSON(초기 스냅샷 + 이벤트 로그). `restore()`는 로그 재생으로 상태를 재구성 |
| 무결성 | 매 액션 후 칩 총량(스택+팟) 보존을 검사. 어긋나면 예외를 던져 해당 핸드는 정산되지 않음 |

## 발견한 엔진 결함과 보정

속성 기반 테스트와 고정 덱 규칙 테스트로 발견했다. 엔진 소스를 복제하지 않고, 공개 데이터 구조 보정 3건과 최소 패치 2건으로 해결했다.

### 1. 블라인드가 라운드 기여액에 기록되지 않음 (과다 청구)

- **증상**: 3인 5/10 테이블에서 SB가 콜하면 5가 아니라 10을 더 낸다. BB는 림프 팟에서 체크할 수 없고 10을 더 내야 한다.
- **원인**: `bootstrapSession`의 `applyBlinds`는 스택만 차감한다. 반면 베팅 계산(`deriveRoundComputation`)은 라운드의 `turns` 안에 있는 `post-blind` 이벤트로 기여액을 계산한다(엔진 자체 테스트 `short-all-in-reopen.test.ts`도 이렇게 구성한다).
- **보정(어댑터)**: 핸드 시작 시 실제로 포스팅된 금액(`pots.main.contributions`)으로 `post-blind` 턴을 `initialSnapshot`의 프리플랍 라운드에 기록한다.

### 2. 블라인드 포스팅을 "이미 행동함"으로 간주 (BB 옵션 소실) — **패치**

- **증상**: 1번을 보정하면 림프가 돌고 나서 BB에게 차례가 오지 않고 바로 플랍이 열린다.
- **원인**: `reduce`의 `determineNextActor`와 셀렉터의 `derivePlayersLeftToAct`가 `post-blind` 턴의 주인을 "이번 라운드에 행동한 사람"에 포함한다. 같은 엔진의 `round-context.ts` 주석("the big blind keeps its option even after a round of limps")과도 모순된다.
- **패치**: `patches/poker-engine-ts@0.1.3.patch`(pnpm `patchedDependencies`). 두 곳에서 `post-blind`/`post-ante` 턴을 행동 집합에서 제외한다(각 1줄).
- **검증**: 패치를 되돌리면 규칙 테스트가 실패하고(헤즈업 체크다운 10건 등), 복원하면 26건이 모두 통과한다.

### 3. 블라인드로 스택이 0이 된 플레이어를 탈락으로 처리 (핸드 정지)

- **증상**: 숏스택이 블라인드만으로 올인되면, 행동할 사람이 없는 상태로 프리플랍에서 핸드가 멈춘다. 또 스택 0인 플레이어에게 폴드/체크를 제시한다.
- **원인**:
  - `applyContributionToSeat`가 스택 0을 `status: 'leaving'` + `pendingEliminations`로 표시한다. 그러면 `resolveActivePlayers`에서 빠져 스트리트가 진행되지 않는다.
  - 자동 런아웃(`applyAutoRunout`)은 이벤트 처리 후에만 실행된다.
- **보정(어댑터)**:
  1. 초기 스냅샷에서 해당 좌석을 `occupied`로 되돌리고 `pendingEliminations`를 비운다. 액션으로 올인한 경우와 같은 표현이다.
  2. `isStalled()`는 다음 경우를 "정체"로 판단한다. 이때 클라이언트에는 선택지를 주지 않는다.
     - 행동할 사람이 없음
     - 액터의 스택이 0
     - 액터에게 가능한 액션이 없음
  3. `resolveStall()`은 칩 이동이 없는 엔진 표준 `timeout`(fallback: check) 이벤트를 제출해 엔진이 직접 런아웃·정산하게 한다. 규칙 판단은 계속 엔진이 한다.

### 4. 재생 시 시계 의존 필드

- **증상**: 로그로 복원한 스냅샷의 `clock.deadline`이 1ms 다르다.
- **원인**: 재생 중 스트리트 자동 진행이 현재 시각(`now()`)을 사용한다.
- **보정**: `restore()`는 시계를 마지막 이벤트 시각에 고정한 상태로 재생한다. 턴 타이머는 엔진의 `deadline`이 아니라 어댑터의 `turnStartedAt + turnMs`를 쓴다.

### 5. 폴드한 칩이 낀 팟을 낸 금액의 단계마다 따로 나눔 (홀수 칩이 여러 번) — **패치**

- **증상**: 누군가 올인한 핸드에서 두 명이 240을 비기면 120/120이 아니라 121/119로 나뉜다. 테이블에는 이길 수 있는 사람이 같은 사이드 팟이 여러 개로 보인다.
- **원인**: `rebuildPotLedger`는 낸 금액이 달라지는 곳마다 팟을 하나씩 만든다. 폴드한 플레이어가 덜 낸 금액도 단계가 되므로, 이길 수 있는 사람이 같은 팟이 여러 개가 되고 `settlePots`가 그 하나하나에서 홀수 칩을 따로 준다.
- **패치**: 이길 수 있는 사람이 바로 아래 단계와 같은 단계는 새 팟을 만들지 않고 아래 팟에 더한다. 이길 수 있는 사람은 위로 갈수록 줄기만 하므로 그런 단계는 늘 이웃한다. 한 사람만 낸 단계(콜 받지 못한 베팅)는 팟이 아니라 돌려줄 칩이라 따로 둔다.
- **지금 규칙**: 팟은 이길 수 있는 사람의 조합마다 하나이고 한 번만 나눈다. 진짜 홀수 칩은 전과 같이 버튼 왼쪽의 첫 승자부터 하나씩 받는다.
- **진행 중이던 핸드**: 저장된 상태에는 액션만 있고 팟이 없어서, 이전 빌드에서 시작한 핸드도 다시 재생되면 이 규칙으로 나뉜다. 끝난 핸드의 기록은 다시 계산하지 않는다.
- **검증**: `test/odd-chip.test.ts`. 패치의 이 부분을 되돌리면 8건 중 6건이 실패한다. `test/property.test.ts`는 무작위 핸드마다 팟의 몫이 1칩 넘게 차이 나지 않고 이길 수 있는 사람이 같은 팟이 둘이 아님을 확인한다.

## 지원 범위와 제한

- 테이블 정원: 엔진 `maxSeats` 타입에 따라 **2·6·9석**. 지시서의 10인 테이블은 지원하지 않는다(`INTEGRATION_ANALYSIS.md` §3.1).
- 쇼다운 공개 정책:
  - 쇼다운에 참여한 핸드는 기본적으로 모두 공개한다.
  - 승자는 항상 공개한다. 패자의 자동 머크는 `autoMuck` 집합으로 선택할 수 있다(엔진 `partitionShowdownByVisibility`). 룸은 2026-10-19부터 그 핸드에 카드를 받은 모든 플레이어를 넘겨 항상 머크한다(엔진은 그대로, `docs/WEBSOCKET_PROTOCOL.md` '쇼다운 머크').
- 홀수 칩: 엔진 정산 규칙을 따른다(스플릿 25 → 12/13, 결정적). 팟마다 버튼 왼쪽의 첫 승자부터 하나씩 받는다.
- 숏 올인 재오픈 제한: 엔진 규칙 그대로 적용한다(이미 행동한 플레이어는 콜/폴드만 가능).
- 최소 레이즈(2026-11-30부터 표준 NLHE): **최소 레이즈 금액(raise-to) = 현재 최고 베팅액 + 그 스트리트의 마지막 유효(풀) 레이즈 폭**. 폭은 BB보다 작아지지 않는다. 엔진의 `minRaisePolicy: 'double-last-bet'`이다. 예: BB 100에서 250 오픈(폭 150) → 400, 이어서 500(폭 250) → 750, 플랍 첫 베팅 300 → 600. 최소에 못 미치는 숏 올인은 낼 수 있지만 폭을 바꾸지 않는다. 이미 행동한 플레이어의 레이즈는 자기가 마지막으로 행동한 금액에서 풀 레이즈만큼 커졌을 때만 다시 열린다. 숏 올인 여러 개는 합쳐서 센다.
  - 2026-11-23부터 2026-11-30까지 시작한 핸드는 커스텀 규칙(`'double-highest-bet'`, 최고 베팅액 × 2)으로 진행했다. 정책은 핸드의 세션 설정에 저장되므로 배포 때 진행 중이던 핸드는 시작한 규칙으로 끝난다. 그래서 엔진 패치의 `'double-highest-bet'` 분기는 남아 있다. 핸드 기록에는 그 규칙으로 진행한 핸드에만 `minRaise: 'double'`이 붙고(`HandRecord.minRaise` → `hands.event_log`의 `minRaise` → 리플레이 DTO `HandReplayFields.minRaise`), 표시가 없는 기록은 표준 규칙으로 읽는다. DB 마이그레이션은 없다(JSON 필드).
  - `legalOptions`의 `min`이 유일한 기준이고 서버 검증·액션 바(`window_.min`)·봇(`ai/profile.ts`)·기록 해석(`apps/web/src/game/strategy.ts`)이 그것을 따른다. 시험: `test/min-raise.test.ts`, `test/property.test.ts`(공개 액션만으로 규칙을 다시 쓴 `test/oracle.ts`와 무작위 핸드마다 대조), `tests/integration/rabbit.test.ts`(소켓으로 보낸 불법 금액 거절), `apps/web/test/action-bar.test.ts`.
- 빅블라인드가 블라인드보다 적은 칩으로 올인(2026-11-30): 프리플랍의 콜 금액은 그대로 1 BB, 최소 레이즈는 2 BB다(핸드를 시작할 때 첫 베팅 라운드에 `openingBet`을 둔다, 엔진 패치). 칩이 남은 다른 상대가 없으면 올인한 상대가 낸 만큼만 맞춘다(헤즈업 포함). 이전 빌드가 저장한 진행 중 핸드에는 `openingBet`이 없어 시작한 대로 끝난다. 놓인 벳만으로는 이 금액을 알 수 없으므로 `handView()`가 더 클 때만 `betToMatch`를 싣고, 공개 액션을 다시 읽는 곳(`ai/walk.ts`, `HAND_STATS_SQL`, 핸드 리뷰)은 빅블라인드를 함께 본다: 빅블라인드 이하의 프리플랍 올인은 레이즈가 아니다. 시험: `test/short-blinds.test.ts`, `tests/integration/hand-stats.test.ts`.
- 래빗헌팅: `HandEngine.rabbitHunt()`가 정산된 핸드의 덱에서 나머지 커뮤니티 카드를 읽기만 한다(`docs/WEBSOCKET_PROTOCOL.md` '래빗헌팅'). 룸은 다음 핸드를 돌릴 때 떠나는 핸드의 이 답을 한 번 읽어 20초 동안 적어 둔다(`apps/game-worker/src/rabbit.ts`). 엔진은 바꾸지 않았고, 새 섞기·난수도 없으며 다음 핸드의 덱과는 무관하다. 시험: `test/rabbit-hunt.test.ts`, `apps/game-worker/src/rabbit.test.ts`.

## 테스트 (`pnpm --filter @jc/poker-engine test`)

- `test/rules.test.ts` 24건:
  - 족보 10종의 쇼다운 판정(로열 플러시는 표시용으로 파생)
  - 블라인드와 BB 옵션, 헤즈업 순서, 최소 레이즈, 숏 올인 재오픈 금지
  - 3인 올인 사이드팟(900/800/300), 스플릿과 홀수 칩, 폴드 승리 시 카드 비공개, 블라인드 올인
  - 중복·차례 아님·불법 금액 거부, 타임아웃(체크/폴드)
  - 비공개 카드 차단, 직렬화 후 복원과 이어서 진행, 복원 후 중복 intent 거부, 버튼 이동, 핸드 기록
- `test/odd-chip.test.ts` 8건: 폴드한 칩이 여러 단계로 낀 팟의 스플릿(2인·3인, 콜 받지 못한 베팅, 블라인드보다 적은 올인, 진행 중 복원), 진짜 홀수 칩을 받는 사람
- `test/property.test.ts`(fast-check) 2,000 + 2,000 핸드:
  - 2·6·9석, 무작위 좌석·스택(1~3000)·버튼, 무작위 합법 액션과 주기적 타임아웃, 무작위 시점 복원
  - 불변식:
    - 매 액션 후 칩 총량 보존, 음수 스택 없음
    - 핸드가 항상 정산까지 진행됨
    - 복원 상태가 원본과 동일
    - 다른 플레이어의 홀카드 비노출
    - 정산 합계 = 팟, 순손익 합계 = 0
  - 폴드 회피 실행 기준 2,000핸드 전부 쇼다운 도달, 사이드팟 실지급 1,835건, 정체 해소 127건
