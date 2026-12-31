# 인수인계 (다음 세션용)

> 새 기기 또는 새 Claude 세션은 이 파일부터 읽는다. 마지막 갱신: 2026-12-31 (V4 플랫폼 감사·개선, PR #78부터). 그 전: 2026-11-03 (플랫폼 신뢰성·신규 기능 브랜치 `feat/platform-reliability`). 그 전: 2026-10-26 (회원가입 인앱 브라우저 호환·봇 계정별 난이도/스타일 브랜치 `feat/signup-webview-bot-profiles`), 2026-10-23 (안정된 테이블 무대·UI 아이콘 브랜치 `feat/stable-table`), 2026-10-22 (병합 뒤 E2E 타이밍 수정 브랜치 `fix/e2e-settle`), 2026-10-22 (폴드 후 바로 일어서기·지갑/반응 겹침 브랜치 `feat/fold-leave`), 2026-10-21 (베팅 라인 이미지·마지막 접속·자동 리바이/스택 보충 브랜치 `feat/betline-rebuy`), 2026-10-19 (접속 상태·웹 푸시·알림 설정·색각 보조 브랜치 `feat/presence-push-a11y`), 2026-10-19 (최종 품질 고도화·릴리스 안정화 브랜치 `feat/release-polish`), 2026-10-18 (종합 완성도 고도화 브랜치 `feat/polish`), 2026-10-17 (플랫폼 고도화 브랜치), 2026-10-15 (운영 도메인 jc-royal.site, 메일 발신 주소)

## 현재 상태

- `docs/DIRECTIVE.md` Phase 1~9와 포커 아카데미를 구현했다.
- 검증 결과는 `docs/TEST_REPORT.md`와 `docs/STATUS.md`에 있다.
- **운영 배포 완료**(2026-10-14, Workers Paid. 첫 배포는 로컬 wrangler, 이후 GitHub Actions):
  - 사용자 사이트: https://jc-royal.site
  - 관리자 콘솔: https://admin.jc-royal.site
  - 두 도메인은 대시보드에서 커스텀 도메인으로 붙였다. workers.dev 주소(https://play.jcroyal.workers.dev, https://admin.jcroyal.workers.dev)는 개발·미리보기용으로 남겼고, 관리자 로그인은 새 도메인에서만 된다(`docs/DEPLOYMENT.md` 운영 주소, 4절).
  - Worker: `jc-royal-game-prod` → `play` → `admin`
  - D1: `jc-royal-db-prod`(APAC), 마이그레이션은 배포할 때마다 `deploy.yml`이 남은 것을 모두 적용한다(2026-12-30 기준 `0000`~`0049` 적용. `0048`은 `0049`보다 뒤에 적용되었다)
  - 시크릿: 두 Worker에 `INTERNAL_SECRET`, `play`에 `RESEND_API_KEY`와 웹 푸시용 `VAPID_PUBLIC_KEY`·`VAPID_PRIVATE_KEY`
- 최초 슈퍼관리자: 부트스트랩 완료(`ADMIN_BOOTSTRAP_TOKEN` 삭제함). 다른 관리자는 이 계정이 콘솔에서 권한을 준다.
- **배포 자동화**: `main`에 push하고 CI가 통과하면 GitHub Actions가 운영에 배포한다(`docs/DEPLOYMENT.md` 3절). 저장소 시크릿 `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`가 있어야 동작한다.
- **가입·회원 정보 개편**(운영 반영됨): 이메일 인증번호(운영에서 켜짐), 생년월일(만 14세), 필수 동의, 비밀번호 규칙(8자 이상, 영문·숫자·특수문자), 이메일 도메인 직접 선택, 계정 언어, 관리자 CSV 내보내기.
- **플랫폼 고도화 브랜치 `feat/platform-upgrade`(main에 병합: PR #6, 뒤이은 CI 수정 PR #7)**:
  - origin/main(753e3a3)에서 갈라졌다.
  - 더한 기능: 링크 미리보기·공유, 폴드한 패 보이기, 운영진 표시, BB 단위, 빠른 반응, 무료 칩 보충, 서버 봇, 추천 보상, 리플레이 가림 수정·타임라인, 핸드 복기, PWA 설치 안내, 계정 설정 동기화, 시간 은행, 무료 6인 토너먼트, 관리자별 기능 스위치, 소셜 정책·브랜드 상태.
  - 마이그레이션 `0020`~`0028`을 더한다. 배포 순서는 `docs/DEPLOYMENT.md` 3절에 있다.
  - 로컬 검증 결과는 `docs/TEST_REPORT.md`의 '전체 검증(P12)'과 'Codex 브랜치 리뷰(G014)'에, 기능별 범위와 한계는 `docs/STATUS.md` 21–39번에 있다.
  - 마지막으로 브랜치 전체를 Codex로 검토해 받은 지적 5건(자동 머크 순서, 추천 동시 가입, 테이블 설정 동시 수정, 여러 테이블 보충 합계, 대회 시작 자격)을 고쳤다(`docs/STATUS.md` 39번).
  - 운영 환경과 실기기에서는 확인하지 않았다. 정책의 운영 값(무료 칩·봇·추천·시간 은행·토너먼트 기본값)도 정하지 않았다.
- **종합 완성도 고도화 브랜치 `feat/polish`(main에 병합: PR #8)**:
  - main(`66c7146`)에서 갈라졌다. 새 기능, 서버·엔진·스키마·API 변경, 마이그레이션은 없다.
  - 칩·팟·카드·쇼다운 연출을 서버 cue의 금액대로 순서 있게 보인다(`apps/web/src/game/staging.ts`). 끝값이 서버 상태와 다르면 연출을 버린다.
  - 사운드 겹침·동시 재생 제한(`packages/audio/src/mixer.ts`), 액션 처리 중 표시, 로비·핸드 목록·아카데미 사이의 돌아가기, 불러오기 실패의 다시 시도를 다듬었다.
  - Codex 리뷰(읽기 전용) 지적 5건과 직접 찾은 반올림 문제를 두 번째 커밋에서 고쳤다. 계획은 칩을 옮기는 좌석의 사람(`Plan.who`)이 바뀌면 끝나고, 끝난 핸드는 지급 cue가 있고 끝 팟이 0일 때만 연출한다. 믹서는 꽉 차면 가장 먼저 끝날 배경 소리를 멈춘다.
  - Codex 재리뷰 지적도 같은 커밋에 반영했다. 계획은 칩을 옮기는 좌석의 사람을 앞뒤 상태에서 비교한다. 소리를 멈출 때(`packages/audio`의 `silence`)는 지금 게인을 고정한 뒤 줄이고, 아직 시작하지 않은 부분은 바로 멈춘다. 실제 Chrome 측정은 `docs/test-logs/polish-audio-fade.json`.
  - 검증과 한계는 `docs/TEST_REPORT.md` '종합 완성도 고도화'와 `docs/STATUS.md` 40번에 있다. 실기기와 운영 환경에서는 확인하지 않았다.
- **그 뒤 병합된 PR과 main 배포**(GitHub Actions 기록으로 확인, 운영 화면·D1·로그는 보지 않음):
  - PR #8(`20e33b4`): main CI의 E2E가 실패해 배포 잡이 돌지 않았다. PR #9(`fix/lobby-url-race`, `cd3ed59`)가 고쳤다(`docs/STATUS.md` 41번).
  - PR #9: 배포 단계(마이그레이션, game·play·admin)는 끝났고, 마지막 확인 단계가 커스텀 도메인 health의 403으로 실패했다.
  - PR #10(`feat/followups`, `eb3435c`): main CI의 통합이 실패해 배포 잡이 돌지 않았다(`docs/STATUS.md` 42번).
  - PR #11(`fix/ci-followups`, `7eeff6d`): PR #9와 같이 배포 단계는 끝났고 확인 단계가 403으로 실패했다(`docs/STATUS.md` 43번).
  - 2026-10-19에 이 PC에서 공개 주소(커스텀 도메인 두 화면과 health, workers.dev 두 주소)를 GET으로만 열었고 모두 200이었다. 그 밖의 운영 확인은 하지 않았다.
- **최종 품질 고도화·릴리스 안정화 브랜치 `feat/release-polish`(main에 병합: PR #12, `810eb14`. 그 main CI 39178998245가 성공해 운영에 자동 배포됨, GitHub Actions 기록으로만 확인)**:
  - main(`7eeff6d`)에서 갈라졌다. 새 기능, 서버·엔진·원장·스키마·API·관리자 코드 변경, 마이그레이션은 없다.
  - 배포 확인 단계(`deploy.yml`)가 workers.dev 주소를 먼저 보고, 커스텀 도메인의 챌린지 403만 경고로 둔다. 테이블 페이지를 필요할 때 받아 첫 화면 JS가 580KB다(한도 650KB 그대로). 가로 휴대폰은 조작을 오른쪽 열로 옮겼다. 844×390에서는 9인도 계산상 겹침이 0이지만, 더 짧은 가로 화면(812×375 BB, 800×360 BB, 667×375)에서는 겹침이 조금 남는다. 레이즈 패널 대상은 40px 이상이다.
  - 검증과 한계는 `docs/TEST_REPORT.md` '최종 품질 고도화·릴리스 안정화'와 `docs/STATUS.md` 44번에 있다. 로컬 E2E는 일부만 돌렸고(나머지는 PR CI), 실기기와 운영 환경에서는 확인하지 않았다.
- **접속 상태·웹 푸시·알림 설정·색각 보조 브랜치 `feat/presence-push-a11y`(main에 병합: PR #13, `d817311`. 그 main CI는 실패했고, 뒤이은 PR #14 `fix/settings-e2e-pref-count`(`cf76b7f`)의 main CI 39222736280이 성공해 운영에 배포됨, GitHub Actions 기록으로만 확인)**:
  - main(`810eb14`)에서 갈라졌다. 마이그레이션 `0029_presence_push`·`0030_push_sent_idx`(인덱스 하나)와 game-worker의 DO 마이그레이션 `v2`(`PresenceHub`, 메모리만)를 더한다. 배포 순서는 마이그레이션 → game-worker → api(web 포함) → admin(`docs/DEPLOYMENT.md` 3절).
  - 친구에게만 보이는 온라인·자리 비움·오프라인, 계정의 표시 모드, DM·초대·친구 요청·수락·대회 시작·취소·결과의 웹 푸시(계정 동의·야간 동의·기기 권한 분리, 야간 21:00–08:00 KST 서버 판단), 발송 큐, 색각 모드 다섯 가지. 테이블 채팅 푸시는 만들지 않았다. 설계와 결정은 `docs/PRESENCE.md`.
  - **운영 VAPID 키는 2026-10-21에 오너의 요청으로 넣었다**(`node tools/vapid-keys.mjs`로 한 쌍을 만들어 운영 API Worker `play`의 시크릿 `VAPID_PUBLIC_KEY`·`VAPID_PRIVATE_KEY`에 등록, `wrangler secret list`로 확인. 개인 키는 파일·로그에 남기지 않았다). 그 전까지 운영에서 푸시는 꺼져 있었다. 실기기에서 받기·누르기·배지는 아직 확인하지 않았다. 키를 바꾸는 절차와 영향은 `docs/DEPLOYMENT.md` 2절.
  - 검증과 한계는 `docs/TEST_REPORT.md` '접속 상태·웹 푸시·알림 설정·색각 보조'와 `docs/STATUS.md` 45번에 있다. 실기기(푸시 수신·클릭·배지), 실제 색각 이상 사용자, 운영 환경에서는 확인하지 않았다. 야간 기준과 동의 문구는 법무 검토 전이다.
- **그 뒤 병합된 PR과 main 배포**(GitHub Actions 기록으로만 확인, 운영 화면·D1·로그는 보지 않음):
  - PR #15 `feat/game-ux-vip-gto`(`aaa59ab`): main CI가 실패했고, PR #16 `fix/e2e-after-pr15`(`b0f5d15`)의 main CI 39277263962가 성공해 배포됐다(`docs/STATUS.md` 46번).
  - PR #17 `feat/bot-ai-2`(`3c4ef90`): main CI 39350714707이 성공해 배포됐다(`docs/STATUS.md` 47번).
  - PR #18 `feat/quality-replay`(`677a487`): main CI의 E2E가 실패했고, PR #19 `fix/e2e-after-pr18`(`ee379c0`)의 main CI 39462692675가 성공해 배포됐다(`docs/STATUS.md` 48번).
- **베팅 라인 이미지·마지막 접속·자동 리바이/스택 보충 브랜치 `feat/betline-rebuy`(main에 병합: PR #20, `f5ee1ec`. 그 main CI와 PR #21 `fix/e2e-after-pr20`(`bb16adf`)의 main CI는 실패했고, PR #22 `fix/bots-test-bust`(`e985f1e`)의 main CI 39532997483이 성공해 마이그레이션 0033과 함께 배포됨, GitHub Actions 기록으로만 확인)**:
  - main(`677a487`)에서 갈라졌고 `ee379c0`를 병합했다. 마이그레이션 `0033_presence_last_online`(`users.last_online_at` 열 하나)을 더한다. 배포 순서는 마이그레이션 → game-worker → api(web 포함) → admin(`docs/DEPLOYMENT.md` 3절, 이전 버전과 섞인 동안의 동작도 거기에).
  - 공유 이미지의 기본 템플릿이 베팅 라인(스트리트별 액션·금액·보드, 결과는 보조)이 됐다. 친구가 오프라인일 때 마지막 접속 시각('N분 전 접속')을 보인다(`docs/PRESENCE.md` '마지막 접속 시각'). 첫 바이인 창에서 자동 칩 정책(사용 안 함·자동 리바이·자동 스택 보충) 하나를 고른다. 기존 수동 칩 추가의 원장 경로와 멱등 키 방식을 그대로 쓴다.
  - 검증과 한계는 `docs/TEST_REPORT.md` '베팅 라인 이미지·마지막 접속·자동 리바이/스택 보충'과 `docs/STATUS.md` 49번에 있다. 휴대폰은 에뮬레이션에서만, 운영 환경과 실기기에서는 확인하지 않았다. 개인정보 처리방침 버전(`PRIVACY_NOTICE_VERSION`)을 올릴지는 운영 전에 정해야 한다.
- **그 뒤 병합된 PR과 main 배포**(GitHub Actions 기록으로만 확인, 운영 화면·D1·로그는 보지 않음):
  - PR #23 `feat/perf-reveal`(`7f47deb`, `docs/STATUS.md` 51번): main CI가 E2E(언어 선택의 이름이 둘)로 실패했고, PR #24 `fix/lang-toggle-label`(`105b735`)의 main CI는 리플레이 E2E 하나로 실패했다. PR #25 `fix/replay-capture-settle`(`bd98776`)의 main CI 39590814896이 성공해 배포됐다.
- **폴드 후 바로 일어서기·지갑/반응 겹침 브랜치 `feat/fold-leave`(main에 병합: PR #26, `543e7f6`. PR #28 `fix/e2e-settle`(`2257486`)의 main CI 39711134380이 성공해 PR #26·#27과 함께 운영에 배포됨, GitHub Actions 기록으로만 확인)**:
  - PR #26과 PR #27 `fix/ci-e2e-job`(`388f5d1`, E2E를 별도 CI 작업으로 나눔)의 main CI는 E2E 테스트 타이밍으로 실패해 배포 잡이 돌지 않았다. PR #28이 테스트를 고쳤다(`docs/STATUS.md` 53번). 운영은 `2257486`이다.
  - main(`7f47deb`)에서 갈라졌고 `bd98776`을 병합한다. 마이그레이션은 없다. game-worker·api(web 포함)·admin을 모두 바꾸므로 배포 순서는 기존과 같다(`docs/DEPLOYMENT.md` 3절). 이전 버전의 화면은 `held` 좌석을 모르고 빈 자리로 보인다(앉기는 서버가 `seat_taken`으로 막는다).
  - 폴드한 회원은 핸드 중이라도 바로 일어나 남은 스택을 지갑으로 받는다. 차례가 아니면 차례가 올 때 룸이 폴드하고 그 직후 일어나며, 올인은 정산 뒤 일어난다. 반응 버튼은 내 좌석 판에서 테이블 아래 상태 줄로 옮겼다. 보드를 펠트 가운데에 맞췄고, 브라우저 글자 125%에서 좌석이 커지던 것을 고쳤다.
  - 검증과 한계는 `docs/TEST_REPORT.md` '폴드 후 바로 일어서기·지갑/반응 겹침'과 `docs/STATUS.md` 52번에 있다. 휴대폰은 Chrome 에뮬레이션에서만 쟀고 실기기·운영에서는 확인하지 않았다.
- **안정된 테이블 무대·UI 아이콘 브랜치 `feat/stable-table`(main에 병합: PR #29, `21dd62b`. 그 main CI는 E2E로 실패했고, PR #30 `fix/fold-bets`(`5ba4b21`)의 main CI 39908142154가 성공해 배포됨, GitHub Actions 기록으로만 확인)**:
  - main(`2257486`)에서 갈라졌다. 엔진·원장·스키마·API 변경과 마이그레이션은 없다. 웹·관리자 화면을 바꾸고, game-worker는 테이블 화면의 좌석 상태 한 줄만 고친다(풀린 자리에 앉은 사람이 지난 핸드의 '폴드'로 보이던 것, 보이는 상태만). 이전 버전의 화면과도 맞으므로 배포 순서는 기존과 같다(`docs/DEPLOYMENT.md` 3절).
  - 실시간 테이블은 사용자의 상태(착석, 차례, 레이즈 패널, 반응 트레이, 폴드, 일어나기)가 바뀌어도 크기와 위치가 그대로다. 조작은 테이블 아래 한 높이의 띠(독)에 겹쳐 놓인다(`docs/STATUS.md` 54번).
  - 이모지·유니코드 문자로 된 조작 버튼(테이블 헤더, 리플레이 조작, 닫기·화살표·펼침 등)은 `lucide-react`(ISC, `@jc/ui`에 정확한 버전으로 고정) SVG 아이콘으로 바꿨다. 아이콘은 `@jc/ui`의 `icons.tsx`에서만 가져온다. 반응·채팅 이모지와 카드 무늬는 그대로다(`docs/STATUS.md` 55번).
  - Codex 적대적 리뷰의 3건(작은 휴대폰의 초보·코칭 띠, 휴대폰에서 사라지던 시간 은행, 코칭이 끝날 때 바뀌던 띠)을 고쳤다. 확인 E2E에서 찾은 두 가지(폴드·핸드 사이 좌석이 카드 반 장만큼 올라가던 것, 위의 서버 화면 문제)도 고쳤다(`docs/STATUS.md` 56번).
  - 검증과 한계는 `docs/TEST_REPORT.md` '안정된 테이블 무대'·'UI 아이콘 체계'·'Codex 검토와 반영 (스펙 8·9)'과 `docs/STATUS.md` 54–56번에 있다. 휴대폰은 Chrome 에뮬레이션에서만 쟀고 실기기·운영에서는 확인하지 않았다.
- **그 뒤 병합된 PR과 main 배포**(GitHub Actions 기록으로만 확인, 운영 화면·D1·로그는 보지 않음):
  - PR #31 `feat/dock-toggle`(`b4c5346`, `docs/STATUS.md` 58번)과 PR #32 `fix/bet-fit`(`1aa5b7c`)의 main CI는 E2E로 실패해 배포 잡이 돌지 않았다.
  - PR #33 `fix/share-ready`(`4920e1b`)의 main CI 39986393665가 성공해 #31–#33이 함께 운영에 배포됐다. 운영은 `4920e1b`다.
- **회원가입 인앱 브라우저 호환·봇 계정별 난이도/스타일 브랜치 `feat/signup-webview-bot-profiles`(main에 병합: PR #34, `03c023f`, 2026-10-26)**:
  - main(`4920e1b`)에서 갈라졌다. 마이그레이션 `0034_bot_profiles`(새 표 `bot_profiles`, `tables.bot_style` 열 기본 `'auto'`)를 더한다. 기존 행은 바꾸지 않는다. 배포 순서는 마이그레이션 → game-worker → api(web 포함) → admin으로 기존과 같다(`docs/DEPLOYMENT.md` 3절).
  - 가입: Instagram·KakaoTalk 인앱 브라우저(WebView)에서 값이 다 맞는데도 가입 버튼이 켜지지 않던 것을 고쳤다. 입력칸은 React 상태 대신 DOM 값을 여러 이벤트와 0.7초 확인으로 읽고, 버튼 조건은 `apps/web/src/lib/signup.ts`의 `signupValidation` 하나에서 나온다. 버튼이 꺼져 있으면 첫 이유를 버튼 위에 보인다. 이메일 인증·서버 검증은 그대로이고, 인앱 안내(외부 브라우저로 열기·주소 복사)는 강제하지 않는다(`docs/STATUS.md` 59번).
  - 봇: 난이도와 스타일을 따로 정한다. 관리자 → 봇 → '봇 계정'에서 계정마다 정하면(`bot_profiles`) 테이블·재접속·룸 재시작과 상관없이 따라간다. 없으면 테이블 값, 테이블 스타일 기본은 예전 해시 규칙(`auto`)이다. 다음 핸드부터 적용되고 액션마다 D1을 읽지 않는다(`docs/BOT_AI.md` 9·10절).
  - 밸런싱: 쉬움의 블러프·밸류를 올리고 전문가의 오버벳을 줄였으며 스타일 계수를 넓혔다. 전문가가 지나치게 강한지 시뮬레이션으로 쟀다(`docs/BOT_AI.md` 11절 '난이도·스타일 밸런싱').
  - 검증과 한계는 `docs/TEST_REPORT.md` '회원가입 WebView 호환·봇 계정별 난이도/스타일'과 `docs/STATUS.md` 59번에 있다. **실제 Instagram·KakaoTalk 앱과 실기기에서는 확인하지 않았다**(Chrome·WebKit에 인앱 User-Agent를 준 에뮬레이션만).
- **플랫폼 신뢰성·신규 기능 브랜치 `feat/platform-reliability`(main에 병합: PR #48, `10e8359`, 2026-11-03. 그 main CI 41482825055는 E2E 1건(`bots-icon.spec.ts`, 아래 테이블 항목의 시험 경합)으로 실패해 배포 잡이 돌지 않았고, 운영은 `0052e85` 그대로다. 시험 수정은 PR #49 `fix/e2e-bot-ink-after-pr48`(main에 병합: `5dfd551`, 2026-11-03). GitHub Actions 기록으로만 확인)**:
  - main(`0052e85`)에서 갈라졌다. 마이그레이션 `0038`(실시간 아웃박스)~`0042`(공개 설정 열·업적 채우기)를 더한다. 모두 새 표·NULL 허용 열·기본값 있는 열·`INSERT OR IGNORE`라 기존 행을 바꾸지 않는다. 배포 순서는 마이그레이션 → game-worker → api(web 포함) → admin이고, 0039·0040·0042는 코드보다 먼저 들어가지 않으면 요청이 실패한다(`docs/DEPLOYMENT.md` 3절의 각 항목).
  - 실시간: 칩 지급·VIP·계정 상태·친구·1:1·쪽지·토너먼트·공지·점검 이벤트를 변경과 같은 D1 batch의 아웃박스에 쓰고, 커밋 뒤 보내고, 매분 크론이 다시 보낸다(최소 한 번, 받는 쪽은 id로 중복 무시). 클라이언트는 영역별 버전으로 늦게 온 응답을 버리고, 로그아웃·정지 뒤의 이벤트와 오래 잠든 소켓을 정리한다(`docs/REALTIME.md` 7절).
  - 테이블: 재접속 복구 단계(연결 끊김 → 재연결 → 동기화 → 핸드 복구 → 복귀/실패)를 보이고 확인 전에는 액션을 잠근다. 룸 복구를 테스트 환경 전용 장애 주입으로 시험한다. 복귀 완료 배너(2.5초)가 표 위 일반 흐름에 있어, 사라질 때 테이블이 한 번 위로 올라간다(액션 독은 그대로). 화면 위치를 재는 시험은 배너가 없어진 뒤에 재야 한다(`docs/TEST_REPORT.md` '플랫폼 신뢰성·신규 기능'의 실패 11번).
  - 알림함: 영속 알림(`notifications`)과 헤더 벨. 기존 쪽지 아이콘·배지는 그대로다.
  - 통계: 3벳·3벳에 폴드·C벳·C벳에 폴드·AF·BB/100을 표본 수와 함께(기회가 없으면 0이 아니라 —), 리플레이 액션 분석(콜 가격·팟 오즈·SPR·그 스트리트의 앞선 액션).
  - 관제: 매분 서버가 남기는 지속 운영 경고(`ops_alerts`)·운영 기록(`ops_events`), 테이블 헬스(관측 못 한 값은 UNKNOWN), 경고 하나의 사고 대응 화면(`docs/CONTROL_CENTER.md`). 자동 조치는 없다.
  - 봇: 난이도·스타일별 대량 시뮬레이션 지표와 관리자 화면의 '실제 대 목표 성향' 비교(`docs/BOT_AI.md` 11·12절). 난이도·스타일 상속 규칙은 바꾸지 않았다.
  - 소셜: 프로필 카드(본인이 고른 것만 공개, 통계는 기본 비공개), 친구 테이블 알림(공개 테이블만, 차단·설정 존중), 서버가 주는 업적 8종(지금은 9종, 칩 보상 없음), 월 시즌 토너먼트 리더보드(`docs/SOCIAL.md`). 토너먼트는 한 테이블 최대 9명(7명부터 9석)이 됐고, 친구를 대회에 초대하면 친구의 알림함에 가며(`docs/TOURNAMENT.md` "친구 초대"), MTT는 그때 설계만 있었다(지금은 구현돼 있고 `MTT_ENABLED` 뒤에 꺼져 있다, `docs/TOURNAMENT_MTT.md`).
  - 부하: 같은 PC에서 시작점과 번갈아 7번 돌려 가입 p50 510–541 → 575–722 ms, 착석 p50 135–142 → 156–184 ms, 칩 지급 전달 p95 71–76 → 87–119 ms가 늘었고, 메시지 수·관제·좌석 전달은 같았다. 시작점의 액션·로비 p95가 높았던 것(플레이 마지막 약 5초에 몰림)은 원인을 찾지 못해 개선으로 보지 않는다. 부하 시나리오의 D1 확인 읽기는 공용 도우미로 잠금과 겹치면 다시 읽는다(`3d70220`).
  - 검증과 한계는 `docs/TEST_REPORT.md` '플랫폼 신뢰성·신규 기능'과 `docs/STATUS.md` 67번에 있다. 휴대폰은 Chrome 에뮬레이션에서만 쟀고 실기기·운영에서는 확인하지 않았다.
- **그 뒤 2026-12-09까지(PR #49–#77)**: V3 통합 고도화 1–8단계(PR #57), 래빗헌팅 신뢰성과 HUD 막대(PR #59), V4 감사(PR #60)와 대회 핸드 기록(PR #61, 기본 꺼짐), 쇼다운 연출과 배경음악(PR #62–#64), 안정화 감사(PR #66), 효과음(PR #67, #72), 신뢰 배지(PR #73), JC-ROYAL 2.0·3.0 화면(PR #74, #76), 봇 기금 한도(PR #77). PR #57·#59·#77은 `docs/STATUS.md` 68–76번, 화면은 `docs/design/`, 나머지는 각 PR의 본문에 있다.
- **V4 플랫폼 감사·개선(PR #78부터, 2026-12-29–31)**: 저장소를 다시 감사하고 작은 PR로 나누어 고쳤다. PR마다 Codex의 독립 리뷰와 CI를 통과한 뒤 병합했다.
  - 새 기능: 핸드 기록 내보내기(PR #109), 통계의 게임 종류·블라인드 필터(PR #110), 내 핸드로 연습(PR #115), 원장 정합성 모니터(PR #116), 세션 리포트(PR #119), 다른 플레이어에게 남기는 비공개 메모(PR #130)
  - 고친 것: 칩과 핸드 기록의 정확성, 테이블 연결과 액션, 봇의 판단, 대회 복구, 첫 화면 JS(662 KB → 505 KB, 한도 506 KB), 통계 쿼리, 키보드와 화면 낭독, 관리 콘솔, 시험의 경합.
  - 운영은 `faeba20`이다(2026-12-31 09:31, 34번째 배포). #78–#143이 들어 있다. 그 뒤에 병합된 것과 배포 기록은 릴리스 보고서에 있다.
  - 어디를 볼까: 전체 결과와 남은 일 `docs/V4_RELEASE_REPORT.md`, 기능별 상태 `docs/V4_FEATURE_MATRIX.md`, 시험 `docs/V4_TEST_REPORT.md`, Codex 리뷰 `docs/V4_CODEX_REVIEW.md`, 성능 `docs/V4_PERFORMANCE_REPORT.md`, 다음 작업 `docs/V4_ROADMAP.md`.

## 꼭 알아야 할 결정 사항

- **기준 문서**: `docs/DIRECTIVE.md`가 유일한 기준이다. 예전 `PLAN.md`는 폐기했다.
- **로고**: `assets/branding/logo.png`만 쓴다.
- **관리자 인증**: 비밀번호만 쓴다. WebAuthn/FIDO는 오너가 제외했다(FIDO 장치 없음). 다시 넣지 말 것(DIRECTIVE §12).
- **엔진**: `poker-engine-ts@0.1.3`과 `patches/` 패치 1건, 어댑터 보정이 들어 있다(`docs/ENGINE_NOTES.md`). 테이블은 최대 9석이다.
- **Ai-Poker**: 코드를 쓰지 않았다(라이선스 불명확).
- **가입 버튼**: 조건은 `signupValidation` 하나에서만 계산한다. User-Agent로 가입 로직을 나누지 말 것(인앱 안내 표시에만 쓴다). 가입 옵션을 읽지 못하면 이메일 인증을 끄지 말고 다시 시도로 둔다.
- **봇 난이도·스타일**: 계정 값 > 테이블 값 > 시스템 기본(보통, `auto`), 둘은 따로 상속된다. `styleFor` 해시는 바꾸지 말 것(설정 없는 기존 봇의 스타일이 모두 바뀐다). 숨은 카드(남의 카드·덱·나올 보드)는 난이도와 상관없이 보지 않는다.
- **꺼 둔 기능**: `MTT_ENABLED`(여러 테이블 대회)와 `TOURNAMENT_HANDS_ENABLED`(대회 핸드 기록)는 운영에서 꺼져 있다. 오너가 승인해야 켠다.
- **배포**: main에 병합하면 CI가 통과한 뒤 자동으로 배포된다. `wrangler deploy`를 따로 하지 않는다. D1이나 DO의 상태를 되돌리는 복구는 자동으로 하지 않는다.
- **첫 화면 JS 한도 506 KB**(`tests/bundle-check.mjs`): 늘리지 않는다. 남은 여유가 약 1 KB뿐이다. 새 화면의 문구는 그 화면의 사전(`createTranslator`)에 두고, 첫 화면 코드에서 `packages/types`의 zod 스키마를 값으로 가져오지 않는다.

## 남은 일 (오너가 새 세션에서 진행 예정)

1. **메일이 실제로 오는지 확인(가입 이메일 인증 + 재설정 메일)**: 메일은 켜져 있다. `MAIL_FROM`과 `APP_ORIGIN`은 운영 설정에 있고 배포됐으며, 2026-12-30에 운영의 `/api/auth/signup-options`가 `emailVerification: true`로 답했다.
   - 가입에는 이메일 인증번호가 필요하고, 비밀번호 재설정 링크도 메일로 간다. 메일을 쓸 수 없을 때만 관리자가 링크를 발급한다.
   - 인증번호 메일과 재설정 메일이 실제 메일함에 오는지, 재설정 링크가 https://jc-royal.site/reset 으로 열리는지는 V4 작업에서 확인하지 않았다(운영 시험 계정이 없었다).
   - 관련 코드: `apps/api/src/lib/mail.ts`, `apps/api/src/routes/auth.ts`의 `/email-verification/*`, `/password-reset/request`
2. **봇**(빈 테이블용): `feat/platform-upgrade`에 서버 봇으로 구현했다. 공식 테이블에 앉고, 원장이 있는 봇 계정과 봇 기금으로 바이인·정산하며, 관리자가 정책·긴급 중지·기금을 관리한다. 운영에서 이미 켜서 썼다(2026-12-09 확인, `docs/STATUS.md` 76번). 남은 일은 기금 반환(0047) 뒤 운영에서 봇이 다시 앉는지 보는 것이다(`docs/STATUS.md` 27번, 관련 코드 `apps/game-worker/src/bots.ts`).
3. **커스텀 도메인**: `jc-royal.site`, `admin.jc-royal.site`를 붙였고 운영 설정도 옮겼다(2026-10-15). 대시보드에서 관리하며, wrangler 설정으로 옮길 때의 주의점은 `docs/DEPLOYMENT.md` 4절에 있다.
4. **인앱 브라우저 실기기 확인**(`feat/signup-webview-bot-profiles`): 실제 Android·iPhone의 Instagram·KakaoTalk 앱에서 가입 링크를 열어, 인증번호 받기 → 입력 → 닉네임·생년월일(날짜 선택기)·비밀번호(자동 완성 포함)·동의 → 가입 버튼이 켜지는지, 조건이 빠지면 버튼 위에 이유가 보이는지, 인증번호를 보낸 뒤 앱을 나갔다 오거나 새로고침해도 인증 단계가 남는지 확인한다. 에뮬레이션으로만 확인했다(`docs/TEST_REPORT.md`).
5. **봇 계정 설정의 운영 확인**: 마이그레이션 0034 적용 뒤 관리자 → 봇 → '봇 계정'에 기존 봇이 테이블 값·자동 스타일로 보이는지, 한 봇의 값을 바꾸면 다음 핸드부터 그 봇만 바뀌는지 본다. 실제 회원과의 체감 난이도는 운영에서 재지 않았다(관리자 → 봇 → '난이도별 플레이 성향'으로 관찰).
6. **V4에서 남긴 것**: 오너가 정할 것은 `docs/V4_PLATFORM_AUDIT.md` 9절, 다음 작업은 `docs/V4_ROADMAP.md`에 있다.

## 새 기기에서 시작하기

```bash
git clone https://github.com/fdrn9999/jc-royal.git && cd jc-royal
npm i -g pnpm@10 && pnpm install
cp apps/api/.dev.vars.example apps/api/.dev.vars
cp apps/game-worker/.dev.vars.example apps/game-worker/.dev.vars
pnpm db:migrate:local && pnpm db:seed:local
pnpm dev:workers   # 8787   |   pnpm dev:web  # 5173   |   pnpm dev:admin  # 5174
pnpm typecheck && pnpm test && pnpm test:integration   # 동작 확인
```

E2E는 `pnpm exec playwright install chromium` 후 `pnpm test:e2e`. Chromium 다운로드가 안 되면 `PW_CHANNEL=chrome pnpm test:e2e`. 자세한 내용은 `docs/DEVELOPMENT.md`.
