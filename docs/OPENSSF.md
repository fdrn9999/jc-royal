# OpenSSF Best Practices

JC ROYAL의 OpenSSF Best Practices 배지 현황과 근거, 남은 항목, 사람이 직접 해야 하는 절차를 적는다.

- 프로젝트 페이지: https://www.bestpractices.dev/projects/17462
- 현재 등급: **passing** (passing 기준 100%, silver 기준 15%) — 2026-12-06에 `https://www.bestpractices.dev/projects/17462.json`
  으로 확인.
- 사이트 표시: 페이지 하단 신뢰 배지(`apps/web/src/components/TrustBadges.tsx`)가 "OpenSSF Best Practices 통과"를 표시하고
  위 프로젝트 페이지로 연결한다. 등급이 바뀌거나 배지를 잃으면 그 컴포넌트와 `/trust`(`apps/web/src/pages/Trust.tsx`)의
  문구를 함께 고친다. 실제로 받지 않은 등급(silver, gold)은 표시하지 않는다.

## passing 기준의 근거

| 영역 | 근거 |
| --- | --- |
| 기본 정보·라이선스 | `README.md`(설명, 피드백, 기여, 보안, 라이선스 안내), `LICENSE`(MIT), `THIRD_PARTY_NOTICES.md` |
| 변경 관리 | 공개 GitHub 저장소, 이슈 트래커, PR로만 `main`에 병합 |
| 신고 절차 | `SECURITY.md`(GitHub 비공개 취약점 신고, 14일 안 첫 응답), GitHub Issues |
| 기여·테스트 정책 | `CONTRIBUTING.md`(새 기능에는 자동 테스트, `pnpm typecheck`/`test`/`test:integration`/`test:e2e`) |
| 빌드·테스트 자동화 | `.github/workflows/ci.yml`(push·PR마다 타입 검사, 단위·통합·E2E 테스트) |
| 정적 분석 | `.github/workflows/codeql.yml`(push·PR·주 1회 CodeQL javascript-typescript), TypeScript strict |
| 암호·난수 | 덱 셔플은 `crypto.getRandomValues` 기반 Fisher–Yates와 거부 표본추출(`packages/poker-engine/src/deck.ts`), 테스트 `packages/poker-engine/test/deck.test.ts`. 세션 토큰·비밀번호 처리는 `apps/api/src/lib/crypto.ts`, `session.ts` |
| 전송 보안 | HTTPS·wss만 사용(Cloudflare), HttpOnly·Secure 쿠키, CSP(`apps/web/public/_headers`) |

## 남은 항목

passing 등급에 필요한 항목은 모두 충족했다. 아래는 프로젝트 페이지에 Unmet으로 남은 항목이다.

| 항목 | 등급 | 상태와 할 일 |
| --- | --- | --- |
| `version_semver` | passing (SUGGESTED, 필수 아님) | `main`을 계속 배포하고 릴리스 번호를 붙이지 않는다. 릴리스 단위를 두기로 하면 SemVer 번호를 쓴다. |
| `version_tags` | passing (SUGGESTED, 필수 아님) | 위와 같다. 릴리스를 두면 `vX.Y.Z` 태그를 단다(현재 태그 없음). |
| `achieve_silver` | silver | silver 기준 85%가 "?"(미응답)이다. 아래 참고. |

silver를 목표로 할 때 코드 쪽에서 먼저 메울 만한 것:

- `dependency_monitoring`: Dependabot 등 의존성 취약점 알림이 저장소에 설정돼 있지 않다(`.github/dependabot.yml` 없음).
- `hardened_site`: 응답에 `Strict-Transport-Security`(HSTS) 헤더가 없다. CSP, `frame-ancestors 'none'`은 있다.
- `test_statement_coverage80`: 커버리지 측정이 CI에 없다.
- `code_of_conduct`, `governance`, `roles_responsibilities`, `documentation_roadmap`: 문서가 없다.
- `signed_releases`, `version_tags_signed`: 릴리스·태그가 없다.

## 사람이 직접 하는 절차

배지 답변은 프로젝트 소유자 계정으로만 고칠 수 있다. 자동화하지 않는다.

1. https://www.bestpractices.dev 에 GitHub 계정(저장소 소유자)으로 로그인한다.
2. 프로젝트 17462의 "Edit"에서 바뀐 항목의 상태(Met/Unmet/N/A)와 근거 URL을 고친다. 근거는 위 표의 파일을
   `https://github.com/fdrn9999/jc-royal/blob/main/...` 링크로 적는다.
3. 저장 후 프로젝트 페이지의 등급과 `README.md`의 배지 이미지가 기대한 등급인지 확인한다.
4. 등급이 바뀌었으면 `TrustBadges.tsx`, `pages/Trust.tsx`, 이 문서를 함께 고친다.
