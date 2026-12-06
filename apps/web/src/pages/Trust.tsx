import { Logo } from '@jc/ui';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { LangToggle } from '../components/AppShell';
import { OPENSSF_PROJECT_URL } from '../components/TrustBadges';
import type { Locale } from '../lib/i18n';
import { useI18n } from '../lib/i18n';

const REPO = 'https://github.com/fdrn9999/jc-royal/blob/main';

type Section = { id: string; heading: string; items: string[]; links?: { href: string; label: string }[] };
type Doc = { title: string; intro: string; sections: Section[] };

/**
 * What each footer badge (components/TrustBadges.tsx) stands for, and what it does not. Every line here is what the code
 * does: the shuffle is poker-engine deck.ts (its test deck.test.ts), the cards a player is sent are game-worker
 * room-view.ts, the cookies apps/api session.ts, the page's policy public/_headers. Keep them in step.
 */
const TRUST: Record<Locale, Doc> = {
  ko: {
    title: '신뢰와 보안',
    intro: '아래 배지는 JC ROYAL이 실제로 갖추고 있는 것만 표시합니다. 배지마다 무엇을 뜻하는지, 그리고 무엇을 뜻하지 않는지를 함께 적었습니다.',
    sections: [
      {
        id: 'openssf',
        heading: 'OpenSSF Best Practices — 통과(passing)',
        items: [
          'JC ROYAL의 소스 저장소는 OpenSSF Best Practices 배지 프로그램에서 통과(passing) 등급을 받았습니다(프로젝트 17462).',
          '이 배지는 공개 개발, 변경 관리, 버그·취약점 신고 절차, 테스트, 정적 분석 같은 오픈소스 운영 기준을 프로젝트가 스스로 점검해 제출하고 사이트가 일부를 자동으로 확인하는 방식입니다.',
          '외부 기관의 보안 감사나 게임 공정성 인증이 아닙니다.',
        ],
        links: [{ href: OPENSSF_PROJECT_URL, label: 'bestpractices.dev에서 현재 등급 확인' }],
      },
      {
        id: 'rng',
        heading: '암호학적 보안 난수로 섞는 덱',
        items: [
          '테이블의 모든 핸드는 핸드가 시작될 때 게임 서버에서 새로 섞은 덱으로 딜링됩니다.',
          '셔플은 Fisher–Yates 방식이며, 카드 한 장의 자리를 정할 때마다 플랫폼의 암호학적 보안 난수 생성기(CSPRNG)인 crypto.getRandomValues를 씁니다. 나머지 연산 편향(modulo bias)이 생기는 값은 버리고 다시 뽑으므로 특정 카드가 더 자주 나오지 않습니다. Math.random은 쓰지 않습니다.',
          '딜링 전에 52장이 한 장씩 빠짐없이 들어 있는지 확인합니다.',
          '덱 전체는 서버 밖으로 나가지 않습니다. 핸드가 진행되는 동안 브라우저로 오는 카드는 내 홀 카드와 공개된 보드 카드뿐입니다.',
          '다른 플레이어의 홀 카드는 쇼다운에서 공개될 때, 또는 핸드가 끝난 뒤 그 플레이어가 직접 보여 주기로 고른 카드(폴드한 핸드 포함)만 전달됩니다. 아무도 보여 주지 않은 폴드·머크 카드는 보내지 않습니다.',
          '리버 전에 끝난 핸드의 나머지 보드 카드는, 핸드가 끝난 뒤 래빗헌팅을 요청한 그 핸드의 플레이어에게만 보냅니다. 결과와 칩에는 아무 영향이 없습니다.',
          'Provably Fair(플레이어가 직접 셔플을 검증하는 기능)는 아직 제공하지 않습니다. 그래서 그 배지는 표시하지 않습니다.',
        ],
        links: [
          { href: `${REPO}/packages/poker-engine/src/deck.ts`, label: '셔플 소스 코드' },
          { href: `${REPO}/packages/poker-engine/test/deck.test.ts`, label: '셔플 테스트' },
        ],
      },
      {
        id: 'connection',
        heading: '보안 연결',
        items: [
          '사이트와 테이블의 실시간 연결은 HTTPS와 보안 WebSocket(wss)으로 암호화됩니다. 이 배지는 지금 보고 있는 페이지가 HTTPS로 열렸을 때만 표시됩니다.',
          '로그인 세션은 페이지 스크립트가 읽을 수 없는 HttpOnly 쿠키에 담기며, HTTPS에서는 Secure 쿠키로만 전송됩니다.',
          '콘텐츠 보안 정책(CSP)으로 이 사이트의 스크립트만 실행되게 하고, 다른 사이트가 이 페이지를 프레임 안에 넣지 못하게 막습니다.',
        ],
      },
      {
        id: 'play-money',
        heading: '플레이 머니 전용',
        items: [
          '모든 칩은 현금 가치가 없는 플레이 전용 가상 칩입니다.',
          '실제 돈을 거는 기능, 결제 기능, 칩을 사고파는 기능이 없으며, 칩을 현금·상품·다른 서비스의 포인트로 바꾸거나 환전·환불·출금할 수 없습니다.',
        ],
      },
    ],
  },
  en: {
    title: 'Trust & security',
    intro: 'The badges below show only what JC ROYAL actually has. Each one says what it means, and what it does not.',
    sections: [
      {
        id: 'openssf',
        heading: 'OpenSSF Best Practices — passing',
        items: [
          "JC ROYAL's source repository holds the passing level of the OpenSSF Best Practices badge program (project 17462).",
          'The project answers the criteria itself (open development, change control, a way to report bugs and vulnerabilities, tests, static analysis) and the site checks some of them automatically.',
          'It is not a third-party security audit, and it does not certify the fairness of the game.',
        ],
        links: [{ href: OPENSSF_PROJECT_URL, label: 'See the current level on bestpractices.dev' }],
      },
      {
        id: 'rng',
        heading: 'A deck shuffled with a cryptographically secure RNG',
        items: [
          'Every hand at a table is dealt from a deck the game server shuffles when the hand starts.',
          "The shuffle is Fisher–Yates, and every position is drawn with crypto.getRandomValues, the platform's cryptographically secure random number generator (CSPRNG). Values that would cause modulo bias are thrown away and drawn again, so no card comes up more often. Math.random is never used.",
          'Before dealing, the deck is checked to hold each of the 52 cards exactly once.',
          'The whole deck never leaves the server. While a hand is played, your browser receives only your own hole cards and the board cards dealt face up.',
          "Other players' hole cards are sent only when the showdown turns them over, or when, after the hand, their player chooses to show them (a folded hand included). Folded or mucked cards nobody chose to show are never sent.",
          'The board cards a hand that ended before the river would have dealt are sent, after the hand, only to a player of that hand who asks for a rabbit hunt. They change no result and no chips.',
          'Provably Fair (a way for players to verify a shuffle themselves) is not offered yet, so that badge is not shown.',
        ],
        links: [
          { href: `${REPO}/packages/poker-engine/src/deck.ts`, label: 'Shuffle source code' },
          { href: `${REPO}/packages/poker-engine/test/deck.test.ts`, label: 'Shuffle tests' },
        ],
      },
      {
        id: 'connection',
        heading: 'Secure connection',
        items: [
          "The site and the table's live connection are encrypted with HTTPS and secure WebSocket (wss). This badge is shown only when the page you are on was loaded over HTTPS.",
          'Your sign-in session is kept in an HttpOnly cookie that page scripts cannot read, and over HTTPS it is sent as a Secure cookie only.',
          "A Content Security Policy lets only this site's scripts run, and stops other sites from putting this page in a frame.",
        ],
      },
      {
        id: 'play-money',
        heading: 'Play money only',
        items: [
          'All chips are play-only virtual chips with no cash value.',
          "There is no real-money betting, no payment and no way to buy or sell chips, and chips cannot be exchanged for cash, goods or other services' points, refunded or withdrawn.",
        ],
      },
    ],
  },
};

/** Public /trust: what the footer badges stand for, readable signed in or out. */
export function TrustPage() {
  const { t, locale } = useI18n();
  const doc = TRUST[locale];
  const { hash } = useLocation();
  // A badge links to its own section: the page loads on demand, so the browser's own jump to it has already passed.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);
  const link = 'font-semibold text-gold-300 underline-offset-2 hover:underline';
  return (
    <div className="min-h-dvh" style={{ background: 'var(--t-bg)' }}>
      <header className="border-b border-gold-500/10 bg-ink-950/80">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-2 px-4">
          <Link to="/" className="shrink-0" aria-label={t('legal.home')}>
            <Logo size={32} withWordmark className="[&>span]:hidden sm:[&>span]:inline" />
          </Link>
          <span className="ml-auto" />
          <LangToggle />
        </div>
      </header>
      <main className="mx-auto max-w-3xl break-keep px-4 pb-16 pt-8" data-testid="trust-page">
        <h1 className="font-display text-2xl font-bold text-ivory">{doc.title}</h1>
        <p className="mt-5 text-sm leading-relaxed text-ink-200">{doc.intro}</p>
        {doc.sections.map((s) => (
          <section key={s.id} id={s.id} className="mt-8 scroll-mt-6">
            <h2 className="text-base font-semibold text-ink-100">{s.heading}</h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-300">
              {s.items.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
            {s.links && (
              <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {s.links.map((l) => (
                  <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" className={link}>
                    {l.label}
                    <span className="sr-only"> ({t('trust.newTab')})</span>
                  </a>
                ))}
              </p>
            )}
          </section>
        ))}
        <nav className="mt-10 flex flex-wrap gap-x-3 text-xs text-ink-400" aria-label={`${t('legal.privacy')} / ${t('legal.terms')}`}>
          <Link to="/privacy" className="hover:text-ivory">
            {t('legal.privacy')}
          </Link>
          <Link to="/terms" className="hover:text-ivory">
            {t('legal.terms')}
          </Link>
        </nav>
      </main>
    </div>
  );
}
