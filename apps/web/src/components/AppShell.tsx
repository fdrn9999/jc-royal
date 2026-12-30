import { CircleUserIcon, formatChips, GraduationCapIcon, Logo, MailIcon, MessagesSquareIcon, Modal, SettingsIcon, SpadeIcon, Spinner, TrophyIcon, UsersIcon, type LucideIcon } from '@jc/ui';
import { Suspense, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { ShellSignOut, useAuth, useSignOut } from '../lib/auth';
import { useI18n, type MsgKey } from '../lib/i18n';
import { lazyPart } from '../lib/lazyPart';
import { useTopOnNewPage } from '../lib/scroll';
import { useUnread } from '../lib/unread';
import { Loading, LoadFailed } from './Loading';
import { iconButton, NotificationBell } from './NotificationBell';
import { PresenceMenu } from './Presence';
import { ServiceBanner } from './ServiceBanner';
import { TrustBadges } from './TrustBadges';

// The settings dialog and the arrival notices load after the page, not with it: with the dialog, the table's panels and
// the whole sound engine were in every visitor's first download (tests/bundle-check.mjs).
const SettingsModal = lazyPart(() => import('../game/Panels').then((m) => m.SettingsModal), SettingsUnavailable);
const Arrivals = lazyPart(() => import('./Arrivals').then((m) => m.Arrivals));

interface SettingsNoteProps {
  open: boolean;
  onClose: () => void;
}
/** The settings opened before their code is here. */
function SettingsLoading({ open, onClose }: SettingsNoteProps) {
  const { t } = useI18n();
  return (
    <Modal open={open} onClose={onClose} title={t('settings.title')}>
      <Loading />
    </Modal>
  );
}
/** Their code will not load (the connection dropped, or a deploy since the page opened): opening them says so. */
function SettingsUnavailable({ open, onClose }: SettingsNoteProps) {
  const { t } = useI18n();
  return (
    <Modal open={open} onClose={onClose} title={t('settings.title')}>
      <LoadFailed onRetry={() => location.reload()} testId="settings-failed" />
    </Modal>
  );
}

/** Links to /privacy and /terms (public pages), shown in page footers. */
export function LegalLinks({ className = '' }: { className?: string }) {
  const { t } = useI18n();
  return (
    <nav className={`flex items-center justify-center gap-2 text-[11px] text-ink-400 ${className}`} aria-label={`${t('legal.privacy')} / ${t('legal.terms')}`}>
      <Link to="/privacy" className="inline-flex min-h-10 items-center px-1 font-semibold hover:text-ivory">
        {t('legal.privacy')}
      </Link>
      <span aria-hidden>·</span>
      <Link to="/terms" className="inline-flex min-h-10 items-center px-1 hover:text-ivory">
        {t('legal.terms')}
      </Link>
    </nav>
  );
}

// Named in both languages, so someone who cannot read the page's language still finds the way to the other; and not
// "언어" / "Language", the settings dialog's language field, which this switch stays in the page under. Each half takes a
// 40 px tap, the pill drawn no taller.
export function LangToggle() {
  const { locale } = useI18n();
  const { chooseLocale } = useAuth();
  return (
    <div className="flex rounded-full border border-white/10 p-0.5 text-[11px] font-semibold" role="group" aria-label="한국어 / English">
      {(['ko', 'en'] as const).map((l) => (
        <button key={l} onClick={() => chooseLocale(l)} className={`relative min-w-10 rounded-full px-2.5 py-1 transition before:absolute before:inset-x-0 before:inset-y-[min(0px,calc((100%_-_40px)/2))] before:content-[''] ${locale === l ? 'bg-gold-500 text-ink-950' : 'text-ink-300 hover:text-ivory'}`} aria-pressed={locale === l}>
          {l === 'ko' ? '한국어' : 'EN'}
        </button>
      ))}
    </div>
  );
}

export function BalancePill({ amount }: { amount: number }) {
  const text = formatChips(amount);
  // From eleven digits (14 characters) the whole number and the buttons beside it no longer fit a 320 px phone (the
  // header 4 px wider than the screen, measured). Below 375 px the chip in front gives way then, not the number.
  const long = text.length >= 14;
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-line-strong bg-ink-850 px-3 py-1 font-mono text-sm font-semibold text-gold-300 tabular-nums max-[374px]:gap-1 max-[374px]:px-2 max-[374px]:text-[13px]" data-testid="balance">
      <span className={long ? 'jc-chip max-[374px]:hidden' : 'jc-chip'} style={{ ['--chip-size' as string]: '0.9rem', ['--chip-base' as string]: 'var(--color-gold-700)', ['--chip-face' as string]: 'var(--color-gold-500)' }} />
      {text}
    </span>
  );
}

/** Small red counter on a nav item. */
function CountBadge({ n, testId, className = '' }: { n: number; testId?: string; className?: string }) {
  if (n <= 0) return null;
  return (
    <span className={`grid min-w-4 place-items-center rounded-full bg-danger-strong px-1 text-[10px] font-bold leading-4 text-white ${className}`} data-testid={testId}>
      {n > 99 ? '99+' : n}
    </span>
  );
}

/**
 * The client's sections, in the same order everywhere: the desktop side nav (icon and label), the header strip between
 * the phone layout and a wide window (label), and the phone's bottom tabs (icon over label).
 */
const SECTIONS = [
  { to: '/', end: true, label: 'nav.lobby', tab: 'nav.lobby', Icon: SpadeIcon },
  { to: '/tournaments', label: 'nav.tournaments', tab: 'nav.tournamentsTab', Icon: TrophyIcon, id: 'nav-tournaments', tabId: 'nav-tournaments-mobile' },
  { to: '/academy', label: 'nav.academy', tab: 'nav.academy', Icon: GraduationCapIcon, tabId: 'nav-academy' },
  { to: '/board', label: 'nav.board', tab: 'nav.board', Icon: MessagesSquareIcon },
  { to: '/friends', label: 'nav.friends', tab: 'nav.friends', Icon: UsersIcon, id: 'nav-friends', tabId: 'nav-friends-mobile', social: true },
  { to: '/me', label: 'nav.me', tab: 'nav.me', Icon: CircleUserIcon },
] as const satisfies readonly { to: string; end?: boolean; label: MsgKey; tab: MsgKey; Icon: LucideIcon; id?: string; tabId?: string; social?: boolean }[];

/** The pages the header's own links lead to: no section of their own, but a name in a wide window's bar. */
const MAIL = [
  { to: '/messages', label: 'nav.messages' },
  { to: '/notifications', label: 'inbox.title' },
] as const satisfies readonly { to: string; label: MsgKey }[];

/** A wide window (Tailwind's xl, 1280px): the sections move from the header strip into the side nav. */
const WIDE = '(min-width: 80rem)';
const onWide = (cb: () => void) => {
  const m = window.matchMedia?.(WIDE);
  m?.addEventListener('change', cb);
  return () => m?.removeEventListener('change', cb);
};
const readWide = () => window.matchMedia?.(WIDE).matches === true;

export function AppShell({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const { t } = useI18n();
  const out = useSignOut();
  const { unread, dmUnread, friendRequests, notifications = 0 } = useUnread(me?.id ?? '');
  const [settings, setSettings] = useState(false);
  const social = dmUnread + friendRequests;
  // One place for the sections at a time, so each link (and its test id) exists once: the side nav in a wide window, the
  // header strip below it.
  const wide = useSyncExternalStore(onWide, readWide, () => false);
  useTopOnNewPage();
  // The current page's link, should the strip cut it (a phone on its side has no scrollbar to say there is more), is
  // brought whole into it: on a new page, and whenever the strip changes size (it shows from 640px, as a phone turns).
  const strip = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    const s = strip.current;
    if (!s) return;
    const fit = () => {
      const a = s.querySelector('[aria-current=page]');
      if (!a) return;
      const box = s.getBoundingClientRect();
      const b = a.getBoundingClientRect();
      if (b.right > box.right) s.scrollLeft += b.right - box.right + 4;
      else if (b.left < box.left) s.scrollLeft -= box.left - b.left + 4;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(s);
    return () => watch.disconnect();
  }, [pathname, wide]);
  // Six tabs share the row as evenly as their labels allow: a label never wraps or clips (a longer one takes the room
  // it needs from the shorter ones), and below 360px the labels shrink with the width, to 11px at 304px, while the tabs
  // stay 44px tall or more. The English labels leave 12–15% of the row spare from 304 to 360px: Linux draws the same font
  // up to 8% wider than Windows does. Should they still not fit (a wide phone font, enlarged text), the row scrolls
  // sideways instead of cutting off the last tab. Each tab's icon stands over its label (the label stays the link's first
  // node, drawn under the icon by the reversed column). The current tab says so by more than its colour: a bar along its
  // top edge.
  const tab = ({ isActive }: { isActive: boolean }) =>
    `relative flex flex-1 flex-col-reverse items-center gap-0.5 whitespace-nowrap px-[3px] pb-1.5 pt-2 text-center text-[length:clamp(11px,3.62vw,13px)] leading-4 font-semibold ${isActive ? "text-gold-300 after:absolute after:inset-x-[18%] after:top-0 after:h-0.5 after:rounded-full after:bg-gold-400 after:content-['']" : 'text-ink-300'}`;
  const link = ({ isActive }: { isActive: boolean }) =>
    `relative shrink-0 whitespace-nowrap px-2 py-2.5 text-sm font-semibold transition-colors lg:px-3 ${isActive ? "text-ivory after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-gold-400 after:content-[''] lg:after:inset-x-3" : 'text-ink-300 hover:text-ivory'}`;
  // The side nav's rows: the current one on the raised surface with a gold bar at its left edge and a gold icon.
  const side = ({ isActive }: { isActive: boolean }) =>
    `relative flex h-11 items-center gap-3 rounded-lg px-3 text-sm font-semibold whitespace-nowrap transition-colors ${isActive ? "bg-ink-800 text-ivory before:absolute before:inset-y-2.5 before:left-0 before:w-[3px] before:rounded-full before:bg-gold-400 before:content-[''] [&>svg]:text-gold-300" : 'text-ink-300 hover:bg-white/[0.04] hover:text-ivory'}`;
  const here = [...SECTIONS, ...MAIL].find((s) => pathname === s.to || (!('end' in s) && pathname.startsWith(`${s.to}/`)));
  return (
    <div className="min-h-dvh xl:grid xl:grid-cols-[14rem_minmax(0,1fr)]" style={{ background: 'var(--t-bg)' }}>
      {/* Wide: the client's frame on the left, the same on every page. Sticky, not fixed (only the phone's tabs are). */}
      {wide && (
        <aside className="sticky top-0 flex h-dvh flex-col border-r border-line bg-ink-950" data-testid="side-nav-rail">
          <Link to="/" className="flex h-14 shrink-0 items-center border-b border-line px-4" aria-label="JC ROYAL">
            <Logo size={32} withWordmark />
          </Link>
          <nav className="flex flex-col gap-0.5 p-2 pt-3" data-testid="side-nav">
            {SECTIONS.map((s) => (
              <NavLink key={s.to} to={s.to} end={'end' in s} className={side} data-testid={'id' in s ? s.id : undefined}>
                <s.Icon className="size-[18px] shrink-0" />
                {t(s.label)}
                {'social' in s && <CountBadge n={social} testId="friends-badge" className="ml-auto" />}
              </NavLink>
            ))}
          </nav>
        </aside>
      )}
      <div className="flex min-h-dvh min-w-0 flex-col">
        {/* Solid, no blur: a slim bar that reads as the client's frame, not a pane of glass. Wide, it is the status bar:
            where I am, then my wallet, inbox, notifications, presence, language, settings and logout. */}
        <header className="sticky top-0 z-40 border-b border-line bg-ink-950">
          <div className="relative mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 max-[374px]:gap-1.5 max-[374px]:px-2 xl:max-w-none xl:px-6">
            {wide ? (
              <span className="min-w-0 truncate text-sm font-semibold text-ivory" data-testid="header-section">
                {here ? t(here.label) : ''}
              </span>
            ) : (
              <>
                <Link to="/" className="-mx-1 shrink-0 px-1" aria-label="JC ROYAL">
                  <Logo size={38} withWordmark className="[&>span]:hidden lg:[&>span]:inline" />
                </Link>
                {/* Between the phone layout and a wide window the wordmark, language switch and logout (both also in the
                    settings) step aside for the six links; a window narrower still scrolls the links (a thin scrollbar
                    for a mouse) rather than wrapping them. The padding keeps a focused link's outline inside the
                    scrolling strip, and a link reached by Tab is brought fully into it (the browser leaves a half-hidden
                    one as it is). */}
                <nav
                  ref={strip}
                  className="hidden min-w-0 scroll-px-1 items-center overflow-x-auto p-1 [scrollbar-width:thin] sm:flex lg:ml-2"
                  onFocus={(e) => e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
                  data-testid="header-nav"
                >
                  {SECTIONS.map((s) => (
                    <NavLink key={s.to} to={s.to} end={'end' in s} className={'social' in s ? (a) => `${link(a)} inline-flex items-center gap-1` : link} data-testid={'id' in s ? s.id : undefined}>
                      {t(s.label)}
                      {'social' in s && <CountBadge n={social} testId="friends-badge" />}
                    </NavLink>
                  ))}
                </nav>
              </>
            )}
            {/* Below 375 px a ten-digit wallet, the mail, the bell and the settings fit only with the header's sides,
                the gap after the logo and the wallet's padding a little narrower and the buttons laid out narrower (the
                wallet stays whole at 13 px; each button is still a 40 px target). At 320 px the settings target then
                ends about 4 px inside the screen with the widest monospace digits measured (a wider row widens the
                phone's layout viewport, and the bottom tabs with it). */}
            <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
              {me && <BalancePill amount={me.balance} />}
              {me && (
                <Link to="/messages" className={`${iconButton} relative`} aria-label={`${t('nav.messages')}${unread ? ` (${unread})` : ''}`} data-testid="inbox-link">
                  <MailIcon className="size-5" />
                  <CountBadge n={unread} testId="unread-badge" className="absolute right-0 top-0" />
                </Link>
              )}
              {me && <NotificationBell count={notifications} badge={<CountBadge n={notifications} testId="bell-badge" className="absolute right-0 top-0" />} />}
              {me && (
                <span className="hidden lg:inline">
                  <PresenceMenu />
                </span>
              )}
              <span className="hidden xl:inline"><LangToggle /></span>
              <button type="button" className={iconButton} onClick={() => setSettings(true)} aria-label={t('settings.title')} data-testid="settings-open">
                <SettingsIcon className="size-5" />
              </button>
              {me && (
                <button className="hidden min-h-10 items-center whitespace-nowrap text-sm text-ink-300 hover:text-ivory disabled:text-ink-400 lg:inline-flex" onClick={() => void out.signOut()} disabled={out.busy}>
                  {out.busy && <Spinner className="mr-1.5 size-4" />}
                  {t('nav.logout')}
                </button>
              )}
            </div>
          </div>
          {out.failed && (
            <p role="alert" className="border-t border-danger/40 bg-danger/10 px-4 py-2 text-sm text-[#f3b0b2] xl:px-6" data-testid="logout-failed">
              {t('nav.logoutFailed')}
            </p>
          )}
        </header>
        <ServiceBanner />
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 pb-6 pt-6 xl:px-6">
          <ShellSignOut.Provider value={out}>{children}</ShellSignOut.Provider>
        </main>
        <footer className="mx-auto w-full max-w-7xl px-4 pb-24 sm:pb-8">
          <TrustBadges className="mb-1" />
          <LegalLinks />
        </footer>
      </div>
      <Suspense fallback={<SettingsLoading open={settings} onClose={() => setSettings(false)} />}>
        <SettingsModal open={settings} onClose={() => setSettings(false)} onLogout={me ? () => void out.signOut().then(() => setSettings(false)) : undefined} loggingOut={out.busy} />
      </Suspense>
      {me && (
        <Suspense fallback={null}>
          <Arrivals />
        </Suspense>
      )}
      {/* Mobile bottom navigation */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex overflow-x-auto border-t border-line bg-ink-950 pb-[env(safe-area-inset-bottom)] sm:hidden">
        {SECTIONS.map((s) => (
          <NavLink key={s.to} to={s.to} end={'end' in s} className={tab} data-testid={'tabId' in s ? s.tabId : undefined}>
            {t(s.tab)}
            <s.Icon aria-hidden className="size-5" />
            {'social' in s && <CountBadge n={social} className="absolute right-[calc(50%-1.6rem)] top-1" />}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

export function AuthLayout({ children, title }: { children: ReactNode; title: string }) {
  const { t } = useI18n();
  return (
    <div className="relative flex min-h-dvh items-center justify-center px-4 py-10" style={{ background: 'var(--t-bg)' }}>
      <div className="absolute right-4 top-4">
        <LangToggle />
      </div>
      <div className="w-full max-w-sm animate-rise">
        <div className="mb-6 overflow-hidden rounded-xl empty:hidden">
          <ServiceBanner boardLinks={false} />
        </div>
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <Logo size={112} />
          <div className="font-display text-2xl font-bold tracking-[0.3em] jc-gold-text">JC ROYAL</div>
          <div className="text-xs tracking-[0.12em] text-ink-300">{t('app.tagline')}</div>
        </div>
        <div className="jc-panel p-6">
          <h1 className="mb-5 text-lg font-bold">{title}</h1>
          {children}
        </div>
        <p className="mt-6 text-center text-[11px] text-ink-400">{t('app.virtual')}</p>
        <TrustBadges className="mt-3" />
        <LegalLinks className="mt-1" />
      </div>
    </div>
  );
}
