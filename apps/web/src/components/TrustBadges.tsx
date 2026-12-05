import { CoinsIcon, LockIcon, ShieldCheckIcon, ShuffleIcon, type LucideIcon } from '@jc/ui';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../lib/i18n';

/** This project's entry on the OpenSSF Best Practices site, which shows the level it holds now. */
export const OPENSSF_PROJECT_URL = 'https://www.bestpractices.dev/projects/17462';

/**
 * What the page footers can say for the site, each a link to how it is so (/trust, or the OpenSSF entry itself).
 * Only what holds: the OpenSSF level the project was granted ("passing"); the deck shuffled on the CSPRNG
 * (poker-engine deck.ts); a secure connection only when this page did come over HTTPS; chips with no cash value
 * (the terms). No "Provably Fair": nobody at the table can check a shuffle for themselves yet (/trust says why), so
 * it is not claimed.
 */
export function TrustBadges({ className = '' }: { className?: string }) {
  const { t } = useI18n();
  const secure = typeof location !== 'undefined' && location.protocol === 'https:';
  return (
    <nav className={className} aria-label={t('trust.nav')} data-testid="trust-badges">
      <ul className="flex flex-wrap items-center justify-center gap-2">
        <li>
          <a href={OPENSSF_PROJECT_URL} target="_blank" rel="noopener noreferrer" className={PILL} data-testid="trust-openssf">
            <Mark icon={ShieldCheckIcon} />
            <span>
              OpenSSF Best Practices <span className="text-gold-300">{t('trust.passing')}</span>
            </span>
            <span className="sr-only">({t('trust.newTab')})</span>
          </a>
        </li>
        <Badge to="/trust#rng" icon={ShuffleIcon} id="trust-rng">
          {t('trust.rng')}
        </Badge>
        {secure && (
          <Badge to="/trust#connection" icon={LockIcon} id="trust-secure">
            {t('trust.secure')}
          </Badge>
        )}
        <Badge to="/trust#play-money" icon={CoinsIcon} id="trust-play-money">
          {t('trust.playMoney')}
        </Badge>
      </ul>
    </nav>
  );
}

const PILL =
  'inline-flex min-h-10 items-center gap-1.5 rounded-full border border-gold-500/20 bg-ink-900/60 px-3 text-[11px] font-semibold text-ink-200 transition-colors hover:border-gold-400/50 hover:text-ivory focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500/40';

function Mark({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="size-3.5 shrink-0 text-gold-400" strokeWidth={2.2} aria-hidden />;
}

function Badge({ to, icon, id, children }: { to: string; icon: LucideIcon; id: string; children: ReactNode }) {
  return (
    <li>
      <Link to={to} className={PILL} data-testid={id}>
        <Mark icon={icon} />
        {children}
      </Link>
    </li>
  );
}
