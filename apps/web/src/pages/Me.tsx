import { handLabelKey, NICKNAME_RE, passwordOk, type HandDetailDto, type HandSummaryDto, type LedgerEntryDto, type MeDto, type MyCommentDto, type PostListItemDto, type StatsDto } from '@jc/types';
import { Badge, Button, buttonClass, Empty, Field, Figure, formatChips, formatDate, inHoleOrder, Input, MedalIcon, Modal, Panel, PencilIcon, PlayingCard, Stat, Tabs, UserIcon, type ThemeId } from '@jc/ui';
import { useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { BadgeShelf } from '../academy/Badges';
import { l, useTr } from '../academy/content';
import { lessonLinksFor } from '../academy/handLinks';
import { useBadges } from '../academy/sync';
import { ChallengesCard } from '../components/Challenges';
import { AvatarPicture } from '../components/AvatarPicture';
import { HandNotePanel, HandRow } from '../components/HandNotes';
import { MemberName } from '../components/MemberName';
import { PasswordInput, PasswordMatch, PasswordRules } from '../components/PasswordFields';
import { EVERY_HAND, MoreStats, PositionBb100, PositionTable, RatioStat, StatDefinitions, StatsFilter, StatsTrend, usePeriodStats, type StatsView } from '../components/PlayStats';
import { NotificationSettings } from '../components/NotificationSettings';
import { PresenceLabel, PresenceModePicker } from '../components/Presence';
import { ReferralCard } from '../components/Referral';
import { RefillCard } from '../components/Refill';
import { ReportModal, ResultLine, type ReportSubject, type Result } from '../components/Social';
import { HandReplay } from '../game/HandReplay';
import { oddsRatio, potOddsFor } from '../game/potOdds';
import { spokenAmounts } from '../game/replay';
import { api, ApiError } from '../lib/api';
import { ShellSignOut, useAuth } from '../lib/auth';
import { useAmounts } from '../lib/amount';
import { useI18n, type MsgKey } from '../lib/i18n';
import { useMyPresence } from '../lib/presence';
import { coalesced, onRealtimeResync, useRealtime } from '../lib/realtime';
import { isGone, Loading, LoadFailed } from '../components/Loading';
import { useBack } from '../lib/back';
import { useKeptScroll } from '../lib/scroll';

type Card = Parameters<typeof PlayingCard>[0]['card'];

function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState(false);
  // Refused for good (not found, not mine), as opposed to a load that may work if tried again.
  const [gone, setGone] = useState(false);
  const reload = useCallback(async () => {
    setError(false);
    try {
      setData(await api<T>(path));
    } catch (e) {
      setGone(isGone(e));
      setError(true);
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, gone, reload, set: setData };
}

/** In place of a list that is not there yet: that it is being read, or that it could not be, with a retry. */
function Waiting({ x }: { x: { data: unknown; error: boolean; reload: () => Promise<void> } }) {
  if (x.data !== null) return null;
  return x.error ? <LoadFailed className="py-6" onRetry={() => void x.reload()} /> : <Loading className="py-6" />;
}

function signed(n: number) {
  return `${n > 0 ? '+' : ''}${formatChips(n)}`;
}

/** A top-up the room made on its own (room.ts autoDebit): its memo, written by the room and never by a player, says which. */
const AUTO_TOP_UP: Record<string, MsgKey> = { 'auto rebuy': 'ledger.autoRebuy', 'auto top-up': 'ledger.autoTopUp' };

function ledgerLabel(l: LedgerEntryDto): MsgKey {
  return (l.type === 'top_up' && l.memo && AUTO_TOP_UP[l.memo]) || (`ledger.${l.type}` as MsgKey);
}

/** A panel's link beside its title: a 40 px target for a finger, laid out no taller than the title. */
const panelLink = 'jc-tap -my-3 inline-flex min-h-10 min-w-10 items-center justify-center text-xs text-gold-300 hover:underline';
/** A link of a header that has several: the row holds the margin, so links on two lines do not lie over each other. */
const rowLink = 'jc-tap inline-flex min-h-11 min-w-11 items-center justify-center text-xs text-gold-300 hover:underline';

const ME_TABS = ['dashboard', 'history', 'activity', 'account'] as const;
type MeTab = (typeof ME_TABS)[number];

/** One tab of My Page. Another tab hides it rather than removing it: what it loaded, and what is typed in it, stays. */
function TabPanel({ tab, k, children }: { tab: MeTab; k: MeTab; children: ReactNode }) {
  return (
    <div role="tabpanel" id={`me-panel-${k}`} aria-labelledby={`me-tab-${k}`} hidden={tab !== k} className="flex flex-col gap-6" data-testid={`me-panel-${k}`}>
      {children}
    </div>
  );
}

/**
 * The history's statistics over one view: every figure from the same route, counted the same way. A tournament's hands
 * show no chip amounts: tournament chips never touch the wallet.
 */
function PeriodStats({ ps, view }: { ps: StatsDto; view: StatsView }) {
  const { t } = useI18n();
  const chips = view.scope === 'cash';
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3" data-testid="stats" data-days={ps.days ?? 'all'} data-scope={view.scope} data-blind={view.blind ?? 'all'}>
      <Stat label={t('me.handsPlayed')} value={formatChips(ps.handsPlayed)} />
      <Stat label={t('me.handsWon')} value={formatChips(ps.handsWon)} sub={`${t('me.winRate')} ${ps.winRate === null ? '—' : `${ps.winRate}%`}`} />
      {chips && (
        <>
          <Stat label={t('me.totalWon')} value={formatChips(ps.totalWon)} sub={t('me.totalWonHint')} />
          <Stat label={t('me.net')} value={<span className={ps.netChips >= 0 ? 'text-[#9fd8b6]' : 'text-[#f0a0a2]'}><Figure>{signed(ps.netChips)}</Figure></span>} />
          <Stat label={t('me.largestPot')} value={formatChips(ps.largestPot)} sub={t('me.largestPotHint')} />
          <Stat label={t('me.avgPot')} value={ps.avgPot === null ? '—' : formatChips(ps.avgPot)} sub={t('me.avgPotHint')} />
          <Stat label={t('me.biggestWin')} value={formatChips(ps.biggestWin)} sub={t('me.biggestWinHint')} />
        </>
      )}
      <RatioStat label="VPIP" ratio={ps.vpip} hint={t('me.vpipHint')} testid="stats-vpip" />
      <RatioStat label="PFR" ratio={ps.pfr} hint={t('me.pfrHint')} testid="stats-pfr" />
      <RatioStat label={t('me.raiseShare')} ratio={ps.raiseShare} hint={t('me.raiseShareHint')} testid="stats-raise-share" />
      <RatioStat label={t('me.wtsd')} ratio={ps.wtsd} hint={t('me.wtsdHint')} testid="stats-wtsd" />
      <RatioStat label={t('me.wsd')} ratio={ps.wsd} hint={t('me.wsdHint')} testid="stats-wsd" />
      <MoreStats st={ps} />
      <div className="col-span-2 border-t border-line pt-3 md:col-span-3">
        <div className="text-xs font-medium text-ink-300">{t('me.bestHand')}</div>
        {ps.bestHand ? (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <span className="font-semibold text-gold-300">{t(`hand.${handLabelKey(ps.bestHand.rankClass, ps.bestHand.cards)}` as MsgKey)}</span>
            <span className="flex gap-1">
              {ps.bestHand.cards.map((c) => (
                <PlayingCard key={c} card={c as Card} size="2rem" />
              ))}
            </span>
          </div>
        ) : (
          <div className="mt-1 text-sm text-ink-400">{t('me.none')}</div>
        )}
      </div>
      <div className="col-span-2 md:col-span-3">
        <PositionTable positions={ps.positions} chips={chips} />
      </div>
      <div className="col-span-2 md:col-span-3">
        <PositionBb100 positions={ps.positions} />
      </div>
    </div>
  );
}

export function MePage() {
  const { t, locale, err } = useI18n();
  const { me, setMe, logout } = useAuth();
  const nav = useNavigate();
  const stats = useLoad<StatsDto>('/api/me/stats');
  // The history's statistics, over the hands chosen there (the figures above the tabs stay those of every cash hand).
  const [view, setView] = useState<StatsView>(EVERY_HAND);
  const period = usePeriodStats(stats.data, view);
  const badgeCount = useBadges().length;
  const mine = useMyPresence();
  const hands = useLoad<HandSummaryDto[]>('/api/me/hands?limit=15');
  const ledger = useLoad<LedgerEntryDto[]>('/api/me/ledger?limit=20');
  // Chips that moved elsewhere (an administrator's grant, a table, another device): the history's first page is read
  // again, once for a burst of events, and once more after the socket was down (events may have been missed).
  const reloadLedger = useMemo(() => coalesced(ledger.reload), [ledger.reload]);
  useRealtime('wallet.changed', () => void reloadLedger());
  useEffect(() => onRealtimeResync(() => void reloadLedger()), [reloadLedger]);
  const myPosts = useLoad<PostListItemDto[]>('/api/me/posts');
  const myComments = useLoad<MyCommentDto[]>('/api/me/comments');
  const sessions = useLoad<{ id: string; createdAt: number; lastSeenAt: number; userAgent: string | null; current: boolean }[]>('/api/auth/me/sessions');
  const [nickname, setNickname] = useState(me?.nickname ?? '');
  const [avatarUrl, setAvatarUrl] = useState(me?.avatarUrl ?? '');
  // The picture (its path) that could not be shown above.
  const [unshown, setUnshown] = useState<string | null>(null);
  const [saves, setSaves] = useState(0);
  const [profileMsg, setProfileMsg] = useState<Result | null>(null);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [pwMsg, setPwMsg] = useState<Result | null>(null);
  const [revokeErr, setRevokeErr] = useState<string | null>(null);
  const out = useContext(ShellSignOut)!;
  const [deleting, setDeleting] = useState(false);
  const [delPw, setDelPw] = useState('');
  const [delErr, setDelErr] = useState<string | null>(null);
  // Back from a hand opened here: the same place, once what sits above it has loaded.
  useKeptScroll([stats, hands, ledger, myPosts, myComments, sessions].every((x) => x.data !== null || x.error));
  // The tab is in the address (`?tab=`; none for the dashboard), so a link, a reload and the back button open the same one.
  const [params, setParams] = useSearchParams();
  const tab = ME_TABS.find((k) => k === params.get('tab')) ?? 'dashboard';
  const { pathname, search } = useLocation();
  const here = { from: pathname + search };
  const choose = (k: MeTab) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (k === 'dashboard') n.delete('tab');
        else n.set('tab', k);
        return n;
      },
      { replace: true, flushSync: true },
    );

  if (!me) return null;

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setProfileMsg(null);
    try {
      const body: Record<string, unknown> = {};
      if (nickname !== me!.nickname) body.nickname = nickname;
      if ((avatarUrl || null) !== me!.avatarUrl) body.avatarUrl = avatarUrl || null;
      const updated = await api<MeDto>('/api/auth/me', { method: 'PATCH', body, member: me!.id });
      setMe(updated);
      setSaves((n) => n + 1);
      setProfileMsg({ ok: true, text: t('me.saved') });
    } catch (x) {
      setProfileMsg({ ok: false, text: err(x instanceof ApiError ? x.code : null) });
    }
  }
  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setPwMsg(null);
    try {
      await api('/api/auth/me/password', { body: { currentPassword: pw.current, newPassword: pw.next } });
      setPw({ current: '', next: '', confirm: '' });
      setPwMsg({ ok: true, text: t('me.saved') });
      void sessions.reload();
    } catch (x) {
      setPwMsg({ ok: false, text: err(x instanceof ApiError ? x.code : null) });
    }
  }
  async function revoke(id: string) {
    setRevokeErr(null);
    try {
      await api(`/api/auth/me/sessions/${id}`, { method: 'DELETE' });
      sessions.set((l) => l && l.filter((x) => x.id !== id));
    } catch (x) {
      setRevokeErr(t('me.revokeFailed', { reason: err(x instanceof ApiError ? x.code : null) }));
    }
    void sessions.reload();
  }
  async function deleteAccount() {
    setDelErr(null);
    try {
      await api('/api/auth/me/delete', { body: { password: delPw } });
      // Whatever the sign-out answers: the account is gone, and this page with it.
      await logout().catch(() => flushSync(() => setMe(null)));
      nav('/login', { replace: true });
    } catch (x) {
      setDelErr(err(x instanceof ApiError ? x.code : null));
    }
  }
  // The password typed to confirm goes with the prompt: it opens again empty.
  function closeDelete() {
    setDeleting(false);
    setDelPw('');
    setDelErr(null);
  }

  // The tabs show and hide what is already on the page: each list was read once, above, and every tab stays mounted, so
  // changing tabs reads nothing again. The lists follow the same events as before.
  function editProfile() {
    choose('account');
    document.getElementById('profile')?.querySelector('input')?.focus();
  }

  const st = stats.data;
  // A summary figure: a dash once its stats failed to load, an ellipsis while they load.
  const kpi = (f: (s: StatsDto) => ReactNode) => (st ? f(st) : stats.error ? '—' : '…');
  return (
    <div className="flex flex-col gap-6">
      <div className="jc-panel flex flex-col items-center gap-4 p-5 text-center sm:flex-row sm:text-left" data-testid="me-header">
        <div className="grid size-20 shrink-0 place-items-center overflow-hidden rounded-full border-2 border-gold-500/50 bg-ink-700 text-2xl font-bold text-gold-300">
          <AvatarPicture key={saves} src={me.avatarSrc} onResult={(shown) => setUnshown(shown ? null : me.avatarSrc!)}>
            {me.nickname.slice(0, 2)}
          </AvatarPicture>
        </div>
        <div className="flex min-w-0 max-w-full flex-col items-center gap-1 sm:flex-1 sm:items-start">
          <h1 className="flex min-w-0 max-w-full text-2xl font-bold">
            <MemberName name={me.nickname} vip={me.role === 'user' ? me.vip : undefined} badge />
          </h1>
          {me.role === 'user' && me.vip && (
            <div className="text-xs" data-testid="me-vip" data-vip={me.vip}>
              <span className="font-semibold text-ink-100">{t('vip.me', { color: t(`vip.color.${me.vip}`) })}</span>
              <span className="block text-ink-400">{t('vip.meHint')}</span>
            </div>
          )}
          <div className="max-w-full break-all text-sm text-ink-300">{me.email}</div>
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-ink-400 sm:justify-start">
            <span>{t('me.memberSince', { date: formatDate(me.createdAt, locale) })}</span>
            {mine && <PresenceLabel state={mine.state} />}
            {badgeCount > 0 && (
              <span data-testid="me-badge-count">
                <Badge>
                  <MedalIcon className="size-3" aria-hidden />
                  {t('me.badgeCount', { n: badgeCount })}
                </Badge>
              </span>
            )}
          </div>
        </div>
        {/* A phone puts the two under what they act on, side by side and as wide as the card; a wider screen at its end. */}
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:shrink-0">
          <Link to={`/players/${me.id}`} state={here} className={buttonClass('subtle', 'md', 'min-h-11')} data-testid="me-card">
            <UserIcon className="size-4" aria-hidden />
            {t('me.viewProfile')}
          </Link>
          <Button variant="subtle" className="min-h-11" onClick={editProfile} data-testid="me-edit-profile">
            <PencilIcon className="size-4" aria-hidden />
            {t('me.editProfile')}
          </Button>
        </div>
      </div>

      <div className="jc-panel grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-4" data-testid="me-kpis">
        <Stat
          label={t('common.balance')}
          value={
            <span className="text-gold-300" data-testid="me-balance">
              <Figure>{formatChips(me.balance)}</Figure>
            </span>
          }
        />
        <div className="grid" data-testid="me-kpi-hands">
          <Stat label={t('me.handsPlayed')} value={kpi((s) => <Figure>{formatChips(s.handsPlayed)}</Figure>)} />
        </div>
        {/* No hands, no rate: a dash, not 0%. */}
        <div className="grid" data-testid="me-kpi-winrate">
          <Stat
            label={t('me.winRate')}
            value={kpi((s) => (s.winRate === null ? '—' : `${s.winRate}%`))}
            sub={st && st.handsPlayed > 0 ? t('me.ratioOf', { n: formatChips(st.handsWon), of: formatChips(st.handsPlayed) }) : undefined}
          />
        </div>
        <div className="grid" data-testid="me-kpi-bb100">
          <Stat
            label="BB/100"
            value={kpi((s) => (s.bb100 === null ? '—' : <span className={s.bb100 >= 0 ? 'text-[#9fd8b6]' : 'text-[#f0a0a2]'}>{`${s.bb100 > 0 ? '+' : ''}${s.bb100.toFixed(2)}`}</span>))}
            sub={st ? t('me.kpiSample', { n: formatChips(st.counted) }) : undefined}
          />
        </div>
      </div>

      {/* Inside the page's margins (not edge to edge as the lobby's): every box here keeps its content within it. */}
      <Tabs
        label={t('me.tabs')}
        value={tab}
        onChange={choose}
        items={ME_TABS.map((k) => ({ key: k, id: `me-tab-${k}`, controls: `me-panel-${k}`, testid: `me-tab-${k}`, label: t(`me.tab.${k}`) }))}
      />

      <TabPanel tab={tab} k="dashboard">
        <RefillCard onClaimed={() => void ledger.reload()} />
        <ReferralCard onPaid={ledger.reload} />
        <ChallengesCard />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Panel title={t('me.ledger')}>
            {ledger.data && ledger.data.length === 0 && <Empty>{t('me.none')}</Empty>}
            <Waiting x={ledger} />
            <ul className="divide-y divide-white/5" data-testid="ledger">
              {ledger.data?.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <div>
                    <Badge tone={l.amount >= 0 ? 'green' : 'neutral'}>{t(ledgerLabel(l))}</Badge>
                    <div className="mt-1 text-xs text-ink-400">{formatDate(l.createdAt, locale)}</div>
                  </div>
                  <div className="text-right">
                    <div className={`font-mono font-semibold tabular-nums ${l.amount >= 0 ? 'text-[#9fd8b6]' : 'text-ink-100'}`}>{signed(l.amount)}</div>
                    <div className="font-mono text-xs text-ink-400">{formatChips(l.balanceAfter)}</div>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title={t('me.badges')} actions={<Link to="/academy" className={panelLink}>{t('nav.academy')} →</Link>}>
            {badgeCount > 0 ? <BadgeShelf showLocked={false} /> : <p className="text-sm text-ink-400">{t('me.noBadges')}</p>}
          </Panel>
        </div>
      </TabPanel>

      <TabPanel tab={tab} k="history">
        <Panel title={t('me.stats')}>
          {st ? (
            <div className="flex flex-col gap-3">
              <StatsFilter all={st} shown={period.data} value={view} onChange={setView} />
              {period.data ? (
                <PeriodStats ps={period.data} view={view} />
              ) : period.failed ? (
                <LoadFailed className="py-6" text={period.failed} onRetry={period.retry} testId="stats-failed" />
              ) : (
                <div className="h-40 animate-pulse rounded-xl bg-ink-850/80" data-testid="stats-loading" />
              )}
              <StatsTrend view={view} />
              <StatDefinitions />
            </div>
          ) : (
            <Waiting x={stats} />
          )}
        </Panel>

        <Panel title={t('me.recent')} className="[&>header]:flex-wrap" actions={(
          <div className="-my-3 flex flex-wrap gap-x-4">
            <Link to="/me/players" className={rowLink} data-testid="me-player-notes">{t('me.playerNotes')} →</Link>
            <Link to="/me/sessions" className={rowLink} data-testid="me-play-sessions">{t('me.playSessions')} →</Link>
            <Link to="/me/hands" className={rowLink} data-testid="me-all-hands">{t('me.allHands')} →</Link>
          </div>
        )}>
          {hands.data && hands.data.length === 0 && <Empty>{t('me.none')}</Empty>}
          <Waiting x={hands} />
          <ul className="divide-y divide-white/5">
            {hands.data?.map((h) => (
              <HandRow key={h.id} hand={h} onChange={(n) => hands.set(hands.data!.map((x) => (x.id === n.id ? n : x)))} />
            ))}
          </ul>
        </Panel>
      </TabPanel>

      <TabPanel tab={tab} k="activity">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Panel title={t('me.myPosts')} actions={<Link to="/board/write" state={here} className={panelLink}>{t('board.write')}</Link>}>
            {myPosts.data && myPosts.data.length === 0 && <Empty>{t('me.none')}</Empty>}
            <Waiting x={myPosts} />
            <ul className="divide-y divide-white/5" data-testid="my-posts">
              {myPosts.data?.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-2.5 text-sm">
                  <Link to={`/board/${p.id}`} className="min-w-0 flex-1 truncate hover:text-gold-300">{p.title}</Link>
                  {p.commentCount > 0 && <span className="text-xs text-gold-400">[{p.commentCount}]</span>}
                  <span className="shrink-0 text-xs text-ink-400">{formatDate(p.createdAt, locale)}</span>
                  <Link to={`/board/${p.id}/edit`} state={here} className="jc-tap -my-2.5 inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center text-xs text-gold-300">{t('board.edit')}</Link>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title={t('me.myComments')}>
            {myComments.data && myComments.data.length === 0 && <Empty>{t('me.none')}</Empty>}
            <Waiting x={myComments} />
            <ul className="divide-y divide-white/5" data-testid="my-comments">
              {myComments.data?.map((c) => (
                <li key={c.id} className="py-2.5 text-sm">
                  <Link to={`/board/${c.postId}`} className="block truncate text-ink-100 hover:text-gold-300">{c.body}</Link>
                  <div className="mt-0.5 truncate text-xs text-ink-400">{c.postTitle} · {formatDate(c.createdAt, locale)}</div>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </TabPanel>

      <TabPanel tab={tab} k="account">
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
          <Panel title={t('me.profile')} id="profile">
            <form className="flex flex-col gap-4" onSubmit={saveProfile}>
              <Field label={t('auth.nickname')} hint={t('auth.nicknameHint')}>
                {(id) => <Input id={id} value={nickname} maxLength={16} onChange={(e) => setNickname(e.target.value.trim())} />}
              </Field>
              <Field label={t('me.avatarUrl')} hint={unshown && unshown === me.avatarSrc && <span className="text-ink-200" data-testid="avatar-failed">{t('me.avatarFailed')}</span>}>
                {(id) => <Input id={id} value={avatarUrl} placeholder="https://" onChange={(e) => setAvatarUrl(e.target.value.trim())} />}
              </Field>
              <ResultLine result={profileMsg} />
              <Button type="submit" disabled={!NICKNAME_RE.test(nickname)}>
                {t('common.save')}
              </Button>
            </form>
          </Panel>

          <Panel title={t('me.account')}>
            <form className="flex flex-col gap-3" onSubmit={changePassword}>
              <h3 className="text-sm font-semibold">{t('me.changePassword')}</h3>
              <PasswordInput placeholder={t('me.currentPassword')} aria-label={t('me.currentPassword')} autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
              <PasswordInput id="me-new-password" placeholder={t('auth.newPassword')} aria-label={t('auth.newPassword')} autoComplete="new-password" maxLength={128} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} aria-describedby="me-new-password-rules" />
              <PasswordRules id="me-new-password-rules" value={pw.next} />
              <PasswordInput id="me-confirm-password" placeholder={t('auth.passwordConfirm')} aria-label={t('auth.passwordConfirm')} autoComplete="new-password" maxLength={128} value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} aria-describedby="me-confirm-password-match" />
              <PasswordMatch id="me-confirm-password-match" password={pw.next} confirm={pw.confirm} />
              <ResultLine result={pwMsg} />
              <Button type="submit" variant="outline" disabled={!pw.current || !passwordOk(pw.next) || pw.confirm !== pw.next}>
                {t('me.changePassword')}
              </Button>
            </form>
            <div className="jc-divider my-5" />
            <h3 className="mb-2 text-sm font-semibold">{t('me.sessions')}</h3>
            <Waiting x={sessions} />
            {/* Ruled rows inside the panel, not a box per device. */}
            <ul className="flex flex-col divide-y divide-line">
              {sessions.data?.map((ss) => (
                <li key={ss.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                  {/* The browser may be cut short to the row; when it was last seen never is. */}
                  <div className="min-w-0">
                    <div className="truncate text-ink-300">
                      {ss.current && <Badge tone="gold" className="mr-2">{t('me.thisDevice')}</Badge>}
                      {ss.userAgent?.slice(0, 60) ?? '—'}
                    </div>
                    <div className="mt-0.5 text-ink-400">{formatDate(ss.lastSeenAt, locale)}</div>
                  </div>
                  {!ss.current && (
                    <button className="jc-tap -my-2 inline-flex min-h-10 shrink-0 items-center px-1 text-gold-300 hover:underline" onClick={() => void revoke(ss.id)}>
                      {t('me.revoke')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {revokeErr && <p className="mt-2 text-sm text-danger" role="alert">{revokeErr}</p>}
            <div className="jc-divider my-5" />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" className="min-h-10" onClick={() => void out.signOut()} loading={out.busy} data-testid="me-logout">
                {t('nav.logout')}
              </Button>
              <Button variant="danger" size="sm" className="min-h-10" onClick={() => setDeleting(true)}>
                {t('me.delete')}
              </Button>
            </div>
          </Panel>
        </div>

        <Panel title={t('presence.title')} id="presence">
          <PresenceModePicker className="max-w-xl" />
        </Panel>

        <Panel title={t('notify.title')} id="notifications">
          <NotificationSettings />
        </Panel>
      </TabPanel>

      <Modal
        open={deleting}
        onClose={closeDelete}
        title={t('me.delete')}
        footer={
          <>
            <Button variant="ghost" onClick={closeDelete}>{t('common.cancel')}</Button>
            <Button variant="danger" disabled={!delPw} onClick={deleteAccount}>{t('me.delete')}</Button>
          </>
        }
      >
        <p className="mb-3 text-sm text-ink-200">{t('me.deleteConfirm')}</p>
        <PasswordInput value={delPw} onChange={(e) => setDelPw(e.target.value)} autoComplete="current-password" aria-label={t('auth.password')} />
        {delErr && <p className="mt-2 text-sm text-danger" role="alert">{delErr}</p>}
      </Modal>
    </div>
  );
}

// Another hand opened in place starts the page anew: nothing of the hand before is shown as it.
export function HandDetailPage() {
  const { id = '' } = useParams();
  return <HandDetail key={id} id={id} />;
}

function HandDetail({ id }: { id: string }) {
  const { t, locale } = useI18n();
  // Back to the list it was opened from (with its filters), the session report, or My Page's play history; a lesson opened from here comes back here.
  const back = useBack(/^\/me(\/hands|\/sessions\/[^/?]+)?(\?|$)/, '/me?tab=history');
  const here = useLocation().pathname;
  const { data, error, gone, reload } = useLoad<HandDetailDto>(`/api/me/hands/${encodeURIComponent(id)}`);
  const tr = useTr();
  const [reporting, setReporting] = useState<ReportSubject | null>(null);
  // This hand's amounts in the player's unit, at its own big blind; the wallet and the stats above stay in chips.
  const amt = useAmounts(data?.bigBlind ?? 0);
  if (gone) return <Empty>{t('notFound')}</Empty>;
  if (!data) return error ? <LoadFailed onRetry={() => void reload()} /> : <Empty>{t('common.loading')}</Empty>;
  const name = (seat: number) => data.players.find((p) => p.seatIndex === seat)?.nickname ?? `#${seat + 1}`;
  const links = lessonLinksFor(data);
  const hero = data.players.find((p) => p.isYou)?.seatIndex ?? null;
  const odds = potOddsFor(data);
  const said = spokenAmounts(data.actions);
  const actionText = (type: string) => (['post-sb', 'post-bb', 'timeout-fold', 'timeout-check'].includes(type) ? t(`replay.${type}` as MsgKey) : t(`action.${type}` as MsgKey));
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-ivory">{t('replay.title', { n: data.handNumber })}</h1>
        <Link to={back.to} onClick={back.onClick} className="jc-tap shrink-0 py-2 text-sm text-gold-300 hover:underline" data-testid="hand-back">
          ← {back.from?.startsWith('/me/hands') ? t('hands.title') : back.from?.startsWith('/me/sessions/') ? t('me.sessionReport') : t('nav.me')}
        </Link>
      </div>
      <Panel
        title={t('replay.player')}
        actions={
          <span className="text-xs text-ink-400">
            {data.tableName} · {formatDate(data.endedAt, locale)}
          </span>
        }
      >
        {/* Phones give the replay the panel's padding too: the table needs the width more than the frame does. */}
        <div className="-mx-4 sm:mx-0">
          <HandReplay hand={data} heroSeat={hero} review />
        </div>
        {hero !== null && data.actions.some((a) => a.seatIndex === hero && !a.type.startsWith('post-')) && (
          <Link to={`/academy/gto/mine/${encodeURIComponent(data.id)}`} state={{ from: here }} className={buttonClass('outline', 'md', 'mt-3 min-h-11 w-full sm:w-auto')} data-testid="hand-practise">
            {tr(l('이 핸드의 결정 다시 풀기', 'Decide this hand again'))}
          </Link>
        )}
      </Panel>
      <HandNotePanel key={data.id} handId={data.id} initial={data.note} />
      {links.length > 0 && (
        <Panel title={t('replay.lessons')}>
          <ul className="flex flex-col gap-2" data-testid="hand-lessons">
            {links.map((x) => (
              <li key={x.id}>
                <Link to={x.to} state={{ from: here }} className="jc-tap flex items-center gap-3 rounded-xl border border-gold-500/20 bg-gold-500/5 p-3 hover:border-gold-400/50" data-link={x.id}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-gold-300">{tr(x.title)}</span>
                    <span className="block text-xs text-ink-300">{tr(x.why)}</span>
                  </span>
                  <span className="text-gold-300">→</span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel title={t('lobby.players')}>
          <ul className="divide-y divide-white/5">
            {data.players.map((p) => (
              <li key={p.seatIndex} className="flex items-center gap-2 py-2.5 sm:gap-3">
                <span className="w-6 text-xs text-ink-400">#{p.seatIndex + 1}</span>
                <span className="flex gap-0.5">{inHoleOrder(p.holeCards ?? [null, null]).map((c, i) => <PlayingCard key={i} card={(c as Card) ?? null} size="1.7rem" />)}</span>
                <span className="flex min-w-0 flex-1 text-sm">
                  <MemberName name={p.nickname} role={p.role} vip={p.vip} bot={p.bot} className={p.isYou ? 'font-semibold text-gold-300' : undefined} />
                </span>
                {/* Stacked, and the row's gaps narrower on a phone, so an amount in big blinds ("+2.5 BB") leaves the name its
                    room there: a phone's monospace (0.6em a digit, no web font for it) is wider than a desktop's. */}
                <span className="flex shrink-0 flex-col items-end leading-tight">
                  {p.rankClass && <span className="text-xs text-ink-300">{t(`hand.${handLabelKey(p.rankClass, [])}` as MsgKey)}</span>}
                  <span className={`font-mono text-sm tabular-nums ${p.net >= 0 ? 'text-[#9fd8b6]' : 'text-[#f0a0a2]'}`} data-testid="hand-net">{p.net > 0 ? '+' : ''}{amt.fmt(p.net)}</span>
                </span>
                {/* A table bot only plays the server's moves: nothing of its own to report (the server refuses too). */}
                {!p.isYou && p.role !== 'super_admin' && !p.bot && (
                  <button
                    type="button"
                    className="jc-tap -my-1 min-h-9 rounded-md px-2 text-xs font-semibold text-[#f0a0a2] hover:bg-danger/10"
                    onClick={() => setReporting({ type: 'player', id: p.userId, tableId: data.tableId, label: p.nickname })}
                    data-testid="hand-report"
                  >
                    {t('report.action')}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-400">{t('report.afterHint')}</p>
        </Panel>
        <Panel title={t('replay.actions')}>
          <ol className="flex flex-col gap-1 text-sm">
            {data.actions.map((a, i) => {
              const o = odds.get(i);
              return (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <span className="w-16 shrink-0 text-xs uppercase text-ink-400">{t(`stage.${a.stage}` as MsgKey)}</span>
                  <span className="min-w-0 flex-1 truncate" title={name(a.seatIndex)}>{name(a.seatIndex)}</span>
                  <span className="shrink-0 whitespace-nowrap text-ink-200">{actionText(a.type)}</span>
                  <span className="w-20 shrink-0 text-right font-mono text-gold-300">{said[i]! > 0 ? amt.fmt(said[i]!) : ''}</span>
                  {o && (
                    <span className="basis-full pb-1 pl-[4.5rem] text-xs text-ink-300" data-testid="pot-odds">
                      {t('odds.line', { pot: amt.fmt(o.pot), call: amt.fmt(o.toCall), ratio: oddsRatio(o), need: o.need })}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          <p className="mt-3 text-xs text-ink-400" data-testid="amount-note">
            {t('shareImg.legend')}
          </p>
          {odds.size > 0 && (
            <p className="mt-3 text-xs text-ink-400" data-testid="pot-odds-note">
              {t('odds.note')}
            </p>
          )}
        </Panel>
      </div>
      <ReportModal subject={reporting} onClose={() => setReporting(null)} />
    </div>
  );
}

export type { ThemeId };
