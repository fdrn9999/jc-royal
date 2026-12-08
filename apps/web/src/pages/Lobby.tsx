import { SETTINGS_FAV_MAX, type LobbyTableDto, type TournamentSummaryDto } from '@jc/types';
import { Button, cx, Empty, formatChips, HourglassIcon, Input, LockIcon, Modal, PlayIcon, PlusIcon, RefreshCwIcon, Spinner, SproutIcon, StarIcon, Tabs, TrophyIcon, UserIcon } from '@jc/ui';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { tutorialComplete, useProgress } from '../academy/progress';
import { JoinCodeModal } from '../components/JoinCode';
import { LoadFailed } from '../components/Loading';
import { BOT_LEVEL_LABEL, HostedBy } from '../components/MemberName';
import { ANY, filtersOf, QuickPlayPanel, useLobbyFilters, type QuickFilters } from '../components/QuickPlay';
import { InstallOffer } from '../components/InstallOffer';
import { MaintenanceNote } from '../components/MaintenanceNote';
import { ShareButton } from '../components/Share';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useI18n, type MsgKey } from '../lib/i18n';
import { entryOf, keepCard, latest, lobbyPoller, mergeList, newLobbyLive, POLL_MS, RESUME, RESUME_WAIT, useTablePrefs, type Entry, type Latest } from '../lib/lobby';
import { rememberLobby } from '../lib/lobbyReturn';
import { setFavourite, useFavourites } from '../lib/prefs';
import { onMemberVip, withHeardVip, withMemberVip } from '../lib/memberVip';
import { lazyPart } from '../lib/lazyPart';
import { coalesced, onRealtime, realtimeUp, useRealtimeStatus, wantTopic } from '../lib/realtime';
import { useMaintenance } from '../lib/service';
import { siteUrl } from '../lib/share';

// The create dialog loads after the lobby, not with it: it is closed until asked for, and with it the room dialogs
// (shared with the table's host dialog) left every visitor's first download.
const CreateRoomModal = lazyPart(() => import('../components/Rooms').then((m) => m.CreateRoomModal), CreateRoomUnavailable);
/** If the dialog's code will not load (the connection dropped, or a deploy since the page opened), opening it says so. */
function CreateRoomUnavailable({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Modal open={open} onClose={onClose} title={t('room.createTitle')} closeLabel={t('common.close')}>
      <LoadFailed onRetry={() => location.reload()} testId="room-create-failed" />
    </Modal>
  );
}

type Filter = 'all' | 'fav' | 'recent' | 'beginner' | 'playing' | 'open' | 'empty';
const FILTERS: Filter[] = ['all', 'fav', 'recent', 'beginner', 'playing', 'open', 'empty'];
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
// Among the favourites, the tables one can be at now first: one's own seat or place, then a free seat, then a waitlist,
// then the ones taking no one (entry blocked or closing).
const FAV_RANK: Record<Entry, number> = { continue: 0, waiting: 0, join: 1, wait: 2, blocked: 3, closing: 3 };

function statusOf(t: LobbyTableDto): 'playing' | 'waiting' | 'empty' {
  if (t.playing) return 'playing';
  return t.seated > 0 ? 'waiting' : 'empty';
}

/**
 * The table list: refreshed every POLL_MS while the page is visible and in use (every IDLE_POLL_MS when nobody has
 * touched it for a minute), and at once when it becomes visible again, the window gets focus back, the connection
 * returns or someone uses an idle lobby. Requests never overlap and an outdated answer is never applied. While the
 * realtime socket is up, each table's public changes arrive on it and are laid over the last read (mergeList); a
 * change to the player's own place makes one read of that table (it holds myParticipation), and the list itself is
 * read only every LIVE_POLL_MS, and once more whenever the socket comes (back) up.
 */
function useLobbyTables() {
  const [tables, setTables] = useState<LobbyTableDto[] | null>(null);
  const [error, setError] = useState(false);
  const feed = useRef<Latest | null>(null);
  const poller = useRef<ReturnType<typeof lobbyPoller> | null>(null);
  const up = useRealtimeStatus() === 'open';
  useEffect(() => {
    const live = newLobbyLive();
    let base: { list: LobbyTableDto[]; at: number } | null = null;
    let stopped = false;
    const show = (fresh = false) => {
      if (base && !stopped) setTables(mergeList(base.list, base.at, live, fresh));
    };
    const f = latest(
      (signal) => {
        const at = Date.now();
        return api<LobbyTableDto[]>('/api/tables', { signal }).then((list) => ({ list, at }));
      },
      (read) => {
        base = { ...read, list: withHeardVip(read.list, read.at) };
        show(true);
        setError(false);
      },
      () => setError(true),
    );
    feed.current = f;
    // Asked for before the first read, so a change committed after that read began is not missed.
    const release = wantTopic('lobby');
    f.run();
    const reads = new Map<string, () => Promise<void>>();
    const readMine = (id: string) => {
      let read = reads.get(id);
      if (!read) {
        read = coalesced(async () => {
          const at = Date.now();
          const t = await api<LobbyTableDto>(`/api/tables/${encodeURIComponent(id)}`).catch(() => null);
          if (!t || t.roomType === 'tournament') return;
          const { myParticipation, ...card } = t;
          keepCard(live, id, withHeardVip(card, at), at);
          live.mine.set(id, { p: myParticipation ?? { status: 'none' }, at });
          show();
        });
        reads.set(id, read);
      }
      void read();
    };
    const off = [
      onRealtime('lobby.table.changed', ({ payload: p }) => {
        if ((live.patches.get(p.id)?.rev ?? -1) < p.rev) live.patches.set(p.id, p);
        show();
      }),
      onRealtime('lobby.table.updated', ({ resourceId: id, payload: card }) => {
        keepCard(live, id, card, Date.now());
        show();
      }),
      onRealtime('lobby.table.removed', ({ resourceId: id }) => {
        live.gone.add(id);
        show();
      }),
      onRealtime('lobby.mine.changed', ({ resourceId: id }) => readMine(id)),
      // A room host's VIP color: on the list read and the cards kept, until the next read has it.
      onMemberVip((id, vip) => {
        if (base) base = { ...base, list: withMemberVip(base.list, id, vip) };
        for (const c of live.cards.values()) c.card = withMemberVip(c.card, id, vip);
        show();
      }),
    ];
    const p = lobbyPoller(f, () => document.visibilityState === 'visible', Date.now, realtimeUp);
    poller.current = p;
    const h = setInterval(p.tick, POLL_MS);
    document.addEventListener('visibilitychange', p.wake);
    window.addEventListener('focus', p.wake);
    window.addEventListener('online', p.wake);
    for (const e of INPUT_EVENTS) window.addEventListener(e, p.input, { passive: true });
    return () => {
      stopped = true;
      f.stop();
      release();
      for (const o of off) o();
      clearInterval(h);
      document.removeEventListener('visibilitychange', p.wake);
      window.removeEventListener('focus', p.wake);
      window.removeEventListener('online', p.wake);
      for (const e of INPUT_EVENTS) window.removeEventListener(e, p.input);
    };
  }, []);
  // The socket (back) up: changes arrive from now on, and the list is read once more for any made before.
  const wasUp = useRef(up);
  useEffect(() => {
    if (up && !wasUp.current) poller.current?.up();
    wasUp.current = up;
  }, [up]);
  // The refresh button replaces a request already out rather than waiting for it.
  const refresh = useCallback(() => void feed.current?.run(true), []);
  return { tables, error, refresh };
}

/** A table's facts in its row: words in their tone with a small icon, not a pill each. */
const TAG = {
  neutral: 'inline-flex items-center gap-1 text-ink-200',
  gold: 'inline-flex items-center gap-1 font-semibold text-gold-300',
  blue: 'inline-flex items-center gap-1 text-[#a9c8ee]',
  red: 'inline-flex items-center gap-1 font-semibold text-[#f0a0a2]',
} as const;

/** A one-line link above the lobby (the tutorial, a tournament, a seat of mine): a row, not a banner card. */
const PROMO = 'jc-tap flex min-w-0 items-center gap-3 rounded-lg border bg-ink-800 px-3 py-2 transition-colors';

/**
 * Tournaments from the lobby (the navigation also has them, on a phone as the second tab). Asked once per visit, not
 * polled: the viewer's own tournament, if any, names itself; otherwise the card just describes them.
 */
function TournamentCard() {
  const { t } = useI18n();
  const [mine, setMine] = useState<TournamentSummaryDto | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    api<{ current: TournamentSummaryDto | null }>('/api/tournaments?limit=1', { signal: ac.signal }).then(
      (r) => setMine(r.current),
      () => {
        /* the card still links to the list */
      },
    );
    return () => ac.abort();
  }, []);
  const live = mine?.status === 'running' && mine.me?.status === 'playing' && mine.tableId;
  return (
    <Link
      to={live ? `/table/${mine.tableId}` : mine ? `/tournaments/${mine.id}` : '/tournaments'}
      className={cx(PROMO, 'border-line hover:border-white/20')}
      data-testid="lobby-tournaments"
    >
      <TrophyIcon className="size-5 shrink-0 text-gold-300" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ivory">{t('tn.lobbyTitle')}</span>
        <span className="block truncate text-xs text-ink-300">
          {mine ? t('tn.lobbyMine', { name: mine.name, status: t(`tn.status.${mine.status}` as MsgKey) }) : t('tn.lobbyBody')}
        </span>
      </span>
      <span className="shrink-0 text-sm font-semibold text-gold-300">{live ? t('tn.toTable') : t('tn.details')} →</span>
    </Link>
  );
}

/**
 * The tables where the player holds a seat or a place on the waitlist, above everything else so no tab, search or
 * filter hides them: going to the lobby keeps both, and the game and its turn clock go on meanwhile.
 */
function MyGames({ tables }: { tables: LobbyTableDto[] }) {
  const { t } = useI18n();
  if (tables.length === 0) return null;
  const waits = (tb: LobbyTableDto) => tb.myParticipation?.status === 'waiting';
  return (
    <section id="lobby-my-games" className="flex scroll-mt-20 flex-col gap-2" aria-labelledby="lobby-my-games-title" data-testid="lobby-my-games">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h2 id="lobby-my-games-title" className="text-sm font-semibold text-ivory">{t('lobby.myGames')}</h2>
        {tables.some((tb) => !waits(tb)) && <p className="text-xs text-ink-300">{t('lobby.myGamesHint')}</p>}
        {tables.some(waits) && <p className="text-xs text-ink-300">{t('lobby.myWaitHint')}</p>}
      </div>
      {tables.map((tb) => {
        const p = tb.myParticipation;
        const blinds = `${formatChips(tb.smallBlind)}/${formatChips(tb.bigBlind)}`;
        return (
          <Link
            key={tb.id}
            to={`/table/${tb.id}`}
            state={p?.status === 'waiting' ? RESUME_WAIT : RESUME}
            className={cx(PROMO, 'border-gold-500/40 hover:border-gold-400/70')}
            data-testid="lobby-my-game"
            data-table={tb.id}
            data-kind={p?.status === 'waiting' ? 'wait' : 'seat'}
          >
            {p?.status === 'waiting' ? <HourglassIcon className="size-5 shrink-0 text-gold-300" /> : <UserIcon className="size-5 shrink-0 text-gold-300" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-ivory">{tb.name}</span>
              <span className="block truncate text-xs text-ink-300">
                {p?.status === 'waiting' ? t('lobby.myWaitLine', { blinds, n: p.position }) : t('lobby.myGameLine', { blinds, seated: tb.seated, max: tb.maxSeats })}
              </span>
            </span>
            <span className="shrink-0 text-sm font-semibold text-gold-300">{t(p?.status === 'waiting' ? 'lobby.viewWaitlist' : 'lobby.continue')} →</span>
          </Link>
        );
      })}
    </section>
  );
}

/**
 * The lobby is the signed-in member's (their seats, places on a waitlist, tournament): another account signing in, from
 * another tab, starts it afresh, so nothing of the previous one shows and no answer asked for it is applied.
 */
export function LobbyPage() {
  const { me } = useAuth();
  return <Lobby key={me?.id} />;
}

function Lobby() {
  const { t, locale } = useI18n();
  const nav = useNavigate();
  const { me } = useAuth();
  const academy = useProgress(me?.id);
  const { tables, error, refresh } = useLobbyTables();
  // The tab, the search and the size/blind filters live in the address: back from a table, a reload or a shared link
  // finds the list as it was. One write for all of them (two in one go would each start from the same address).
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') as Filter | null;
  const filter: Filter = tab && FILTERS.includes(tab) ? tab : 'all';
  const q = params.get('q') ?? '';
  const view = (next: { filter?: Filter; q?: string; filters?: QuickFilters }) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        const put = (k: string, v: string, none: string) => (v === none ? p.delete(k) : p.set(k, v));
        if (next.filter !== undefined) put('tab', next.filter, 'all');
        if (next.q !== undefined) put('q', next.q, '');
        if (next.filters) {
          put('seats', String(next.filters.maxSeats), '0');
          put('bb', String(next.filters.bigBlind), '0');
        }
        return p;
      },
      // Not in a transition (as in Hands): the next tap or key starts from this address, not from the one before it.
      { replace: true, flushSync: true },
    );
  // The box holds what is typed, so a key in the middle of the text stays there; a change the address makes elsewhere
  // (a reset, the logo) comes back into it.
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const { search } = useLocation();
  useEffect(() => rememberLobby(search), [search]);
  const { filters, blinds, any } = useLobbyFilters(tables, filtersOf(params));
  const setFilters = (f: QuickFilters) => view({ filters: f });
  const prefs = useTablePrefs(me?.id);
  const [codeFor, setCodeFor] = useState<{ table: LobbyTableDto; then: 'sit' | 'wait' } | null>(null);
  const [creating, setCreating] = useState(false);
  // Maintenance under way: the server refuses new rooms, quick play and seats, so those buttons wait for its end.
  const paused = useMaintenance().games;

  // Favourite tables are the account's (every device); recently opened ones stay on this device.
  const favList = useFavourites();
  const favs = useMemo(() => new Set(favList), [favList]);
  const visited = useMemo(() => new Map(prefs.recent.map((r) => [r.id, r.at])), [prefs.recent]);
  const counts = useMemo(() => ({ fav: (tables ?? []).filter((tb) => favs.has(tb.id)).length, recent: (tables ?? []).filter((tb) => visited.has(tb.id)).length }), [tables, favs, visited]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (tables ?? []).filter((tb) => {
      if (needle && !tb.name.toLowerCase().includes(needle) && !`${tb.smallBlind}/${tb.bigBlind}`.includes(needle)) return false;
      if (filters.maxSeats && tb.maxSeats !== filters.maxSeats) return false;
      if (filters.bigBlind && tb.bigBlind !== filters.bigBlind) return false;
      switch (filter) {
        case 'fav':
          return favs.has(tb.id);
        case 'recent':
          return visited.has(tb.id);
        case 'beginner':
          return tb.beginner;
        case 'playing':
          return tb.playing;
        case 'open':
          return tb.seated < tb.maxSeats;
        case 'empty':
          return tb.seated === 0;
        default:
          return true;
      }
    });
    if (filter === 'recent') return list.sort((a, b) => visited.get(b.id)! - visited.get(a.id)!);
    // Favourites first (FAV_RANK among them), otherwise in the server's order.
    const favFirst = list.filter((tb) => favs.has(tb.id)).sort((a, b) => FAV_RANK[entryOf(a)] - FAV_RANK[entryOf(b)]);
    return [...favFirst, ...list.filter((tb) => !favs.has(tb.id))];
  }, [tables, q, filter, filters.maxSeats, filters.bigBlind, favs, visited]);

  // Favourites missing from a list read without error (it holds every table open or closing): closed since they were
  // starred. They stay until the player clears them.
  const gone = useMemo(() => {
    if (!tables || error) return [];
    const ids = new Set(tables.map((tb) => tb.id));
    return favList.filter((id) => !ids.has(id));
  }, [tables, error, favList]);
  // What a star or the clearing did, said for a moment where it is seen and heard: the starred card moves up the list.
  const [favSaid, setFavSaid] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!favSaid) return;
    const h = setTimeout(() => setFavSaid(null), 3_500);
    return () => clearTimeout(h);
  }, [favSaid]);
  function star(tb: LobbyTableDto, on: boolean) {
    // The account keeps SETTINGS_FAV_MAX, newest first: one more takes the oldest off, and the player is told so.
    const trims = on && favList.length >= SETTINGS_FAV_MAX;
    setFavourite(tb.id, on);
    const said = t(on ? 'lobby.favAdded' : 'lobby.favRemoved', { name: tb.name });
    setFavSaid({ text: trims ? `${said} ${t('lobby.favTrimmed', { max: SETTINGS_FAV_MAX })}` : said });
  }
  function clearGone() {
    for (const id of gone) setFavourite(id, false);
    setFavSaid({ text: t('lobby.favCleared', { n: gone.length }) });
  }

  // My seats (quick play asks before finding another) and, with them at the top, my places on waitlists.
  const mine = useMemo(() => (tables ?? []).filter((tb) => entryOf(tb) === 'continue'), [tables]);
  const myGames = useMemo(() => (tables ?? []).filter((tb) => entryOf(tb) === 'continue' || entryOf(tb) === 'waiting'), [tables]);

  const narrowed = filter !== 'all' || q.trim() !== '' || !any;
  const resetAll = () => view({ filter: 'all', q: '', filters: ANY });

  function open(tb: LobbyTableDto, how: 'sit' | 'wait' | 'watch') {
    if (tb.isPrivate && how !== 'watch') {
      setCodeFor({ table: tb, then: how });
      return;
    }
    nav(`/table/${tb.id}${how === 'watch' ? '' : `?${how}=1`}`);
  }

  const filteredBy = [filters.maxSeats ? t('room.seatsN', { n: filters.maxSeats }) : null, filters.bigBlind ? blinds.find(([bb]) => bb === filters.bigBlind)?.map((x) => formatChips(x)).reverse().join('/') : null].filter(Boolean).join(' · ');

  return (
    <div className="flex flex-col gap-6">
      <MyGames tables={myGames} />
      {/* The tutorial and the tournament: two short rows, side by side where there is room, so the tables start on the
          first screen of a phone. */}
      <div className={cx('grid gap-2', !tutorialComplete(academy) && 'sm:grid-cols-2')}>
        {!tutorialComplete(academy) && (
          <Link to="/academy" className={cx(PROMO, 'border-line hover:border-white/20')} data-testid="lobby-academy">
            <span aria-hidden className="w-5 shrink-0 text-center text-lg leading-none text-gold-300">♠</span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-ivory">{t('lobby.academyTitle')}</span>
              <span className="block text-xs text-ink-300">{t('lobby.academyBody')}</span>
            </span>
            <span className="hidden shrink-0 text-sm font-semibold text-gold-300 sm:inline">{t('lobby.academyCta')} →</span>
          </Link>
        )}
        <TournamentCard />
      </div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-ivory sm:text-2xl">{t('lobby.title')}</h1>
            <p className="mt-1 text-sm text-ink-300">{t('app.virtual')}</p>
          </div>
          <Button size="sm" variant="outline" className="min-h-10 shrink-0 sm:hidden" disabled={!!paused} onClick={() => setCreating(true)} data-testid="room-create-open">
            <PlusIcon />
            {t('room.create')}
          </Button>
        </div>
        {/* The search gives way where the row is tight (640px in English: the icon buttons, a little wider than the
            characters they replaced, pushed the page past the window on CI's fonts). */}
        <div className="flex min-w-0 gap-2">
          <Input placeholder={t('lobby.search')} value={text} onChange={(e) => { setText(e.target.value); view({ q: e.target.value }); }} className="min-w-0 sm:w-64" aria-label={t('lobby.search')} />
          <Button variant="subtle" onClick={refresh} aria-label={t('lobby.refresh')} data-testid="lobby-refresh">
            <RefreshCwIcon />
          </Button>
          <ShareButton size="md" data={{ title: 'JC ROYAL', text: t('share.siteText'), url: siteUrl(locale === 'en' ? '/?lang=en' : '/') }} label={t('share.site')} testId="site-share">
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="18" cy="5" r="3" />
              <circle cx="6" cy="12" r="3" />
              <circle cx="18" cy="19" r="3" />
              <path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" />
            </svg>
          </ShareButton>
          {/* max-sm (not `hidden sm:inline-flex`): the button's own inline-flex would otherwise win and show it twice on phones. */}
          <Button variant="outline" className="max-sm:hidden" disabled={!!paused} onClick={() => setCreating(true)} data-testid="room-create-open-wide">
            <PlusIcon />
            {t('room.create')}
          </Button>
        </div>
      </div>

      <InstallOffer />
      {paused && <MaintenanceNote m={paused} what="games" />}
      <QuickPlayPanel filters={filters} blinds={blinds} onFilters={setFilters} onCreateRoom={() => setCreating(true)} paused={!!paused} mine={mine} />

      <div className="flex flex-col gap-2">
        <Tabs
          className="-mx-4 px-4"
          value={filter}
          onChange={(f) => view({ filter: f })}
          items={FILTERS.map((f) => {
            const n = f === 'fav' || f === 'recent' ? counts[f] : 0;
            return {
              key: f,
              testid: `lobby-filter-${f}`,
              label: (
                <>
                  {f === 'fav' && <StarIcon className="mr-1 inline size-3.5 align-[-2px]" />}
                  {t(`lobby.filter.${f}` as MsgKey)}
                  {n > 0 && <span className="ml-1 tabular-nums opacity-70">{n}</span>}
                </>
              ),
            };
          })}
        />
        {!any && (
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-ink-300" data-testid="lobby-filtered">
            {t('lobby.filteredBy', { what: filteredBy })}
            <button type="button" className="jc-tap font-semibold text-gold-300 underline underline-offset-2" onClick={() => setFilters(ANY)}>
              {t('quick.reset')}
            </button>
          </p>
        )}
        {filter === 'fav' && gone.length > 0 && (
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-ink-300" data-testid="lobby-fav-gone">
            {t('lobby.favGone', { n: gone.length })}
            <button type="button" className="jc-tap inline-flex min-h-10 items-center px-1 font-semibold text-gold-300 underline underline-offset-2" onClick={clearGone} data-testid="lobby-fav-gone-clear">
              {t('lobby.favGoneClear')}
            </button>
          </p>
        )}
      </div>

      {tables === null && !error && (
        <div className="flex justify-center py-16 text-gold-400">
          <Spinner />
        </div>
      )}
      {error && tables === null && (
        <Empty>
          <span className="flex flex-col items-center gap-3">
            {t('common.error')}
            <Button size="sm" variant="outline" onClick={refresh}>
              {t('lobby.refresh')}
            </Button>
          </span>
        </Empty>
      )}
      {error && tables !== null && (
        <p className="rounded-lg border border-gold-500/25 bg-gold-500/10 px-3 py-2 text-sm text-gold-300" role="status" data-testid="lobby-stale">
          {t('lobby.stale')}
        </p>
      )}
      {tables && shown.length === 0 && (
        <Empty>
          <span className="flex flex-col items-center gap-3">
            {filter === 'fav' && counts.fav === 0 ? t(gone.length > 0 ? 'lobby.noFavOpen' : 'lobby.noFav') : filter === 'recent' && counts.recent === 0 ? t('lobby.noRecent') : t('lobby.none')}
            {narrowed && (
              <Button size="sm" variant="outline" onClick={resetAll} data-testid="lobby-reset">
                {t('quick.reset')}
              </Button>
            )}
          </span>
        </Empty>
      )}

      {/* The tables: one ruled list, a row each. From 1024px wide its columns line up under one heading (the heading is
          for the eye: each row names its own facts for a screen reader). */}
      {shown.length > 0 && (
        <section className="jc-panel overflow-hidden" aria-label={t('lobby.title')} data-testid="lobby-list">
          <div aria-hidden className="jc-room jc-room-head hidden border-b border-line px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-400 lg:grid">
            <span className="jc-room-name">{t('lobby.col.table')}</span>
            <span className="jc-room-blinds">{t('lobby.blinds')}</span>
            <span className="jc-room-buyin">{t('lobby.buyin')}</span>
            <span className="jc-room-seats">{t('lobby.players')}</span>
          </div>
          <div className="divide-y divide-line">
            {shown.map((tb) => {
              const st = statusOf(tb);
              const full = tb.seated >= tb.maxSeats;
              const entry = entryOf(tb);
              const seatedHere = entry === 'continue';
              const place = entry === 'waiting' && tb.myParticipation?.status === 'waiting' ? tb.myParticipation.position : null;
              const fav = favs.has(tb.id);
              const hint = place !== null || (entry === 'wait' && !seatedHere);
              // min-w-0: in the one-column list of a phone a long name (up to 40 characters) ends in an ellipsis, instead
              // of widening the row, and with it the page, past the screen. My own seat or place: a gold bar at the left.
              return (
                <article
                  key={tb.id}
                  className={cx('jc-room relative min-w-0 px-3 py-3 transition-colors hover:bg-white/[0.025]', (seatedHere || entry === 'waiting') && "bg-gold-500/[0.04] before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-gold-400 before:content-['']")}
                  data-testid="lobby-table"
                  data-table={tb.id}
                >
                  <h2 className="jc-room-name truncate text-base font-bold text-ivory">{tb.name}</h2>
                  {/* What it is and who can come in, as one line of words: no pill for each. */}
                  <div className="jc-room-tags mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium">
                    <span className={cx('inline-flex items-center gap-1.5', st === 'playing' ? 'text-[#7fd3a3]' : st === 'waiting' ? 'text-gold-300' : 'text-ink-300')}>
                      <span aria-hidden className={cx('size-1.5 rounded-full', st === 'playing' ? 'bg-success jc-pulse-gold' : st === 'waiting' ? 'bg-gold-400' : 'bg-ink-500')} />
                      {t(`lobby.status.${st}` as MsgKey)}
                    </span>
                    <span className="text-ink-300">{t('lobby.kind', { n: tb.maxSeats })}</span>
                    {seatedHere && <span data-testid="lobby-mine-badge" className={TAG.gold}><UserIcon className="size-3" />{t('lobby.mine')}</span>}
                    {entry === 'waiting' && <span data-testid="lobby-waiting-badge" className={TAG.blue}><HourglassIcon className="size-3" />{t('lobby.waiting')}</span>}
                    {full && <span data-testid="full-badge" className={TAG.red}>{t('lobby.full')}</span>}
                    {tb.host && (
                      <span data-testid="member-badge" className={cx(TAG.neutral, 'min-w-0 max-w-full')}>
                        <HostedBy host={tb.host} />
                      </span>
                    )}
                    {tb.beginner && <span data-testid="beginner-badge" className={TAG.blue}><SproutIcon className="size-3" />{t('lobby.beginner')}</span>}
                    {tb.botLevel && (
                      <span data-testid="bot-table-badge" data-level={tb.botLevel} title={t('lobby.botTableHint')} className={TAG.neutral}>
                        {t('lobby.botTable', { level: t(BOT_LEVEL_LABEL[tb.botLevel]) })}
                      </span>
                    )}
                    {tb.isPrivate && <span className={TAG.red}><LockIcon className="size-3" />{t('lobby.private')}</span>}
                    {!tb.allowSpectators && <span className={TAG.neutral}>{t('lobby.noSpectate')}</span>}
                    {tb.entryBlocked && <span className={TAG.red}>{t('lobby.blocked')}</span>}
                    {/* Nobody watches a table without spectators (the ones connected there are waiting for a seat). */}
                    {tb.allowSpectators && <span className="text-ink-400">{t('lobby.spectators', { n: tb.spectators })}</span>}
                    {tb.waitlist > 0 && <span className="text-ink-400">{t('lobby.waitlist', { n: tb.waitlist })}</span>}
                  </div>
                  {/* Two facts on one ruled line on a phone; their own columns from 1024px. */}
                  <dl className="jc-room-facts mt-2.5 grid grid-cols-2 gap-x-4 border-t border-line pt-2.5 text-sm lg:contents">
                    <div className="jc-room-blinds" data-testid="lobby-blinds">
                      <dt className="text-xs text-ink-300 lg:sr-only">{t('lobby.blinds')}</dt>
                      <dd className="font-mono font-semibold text-ivory tabular-nums">
                        {formatChips(tb.smallBlind)} / {formatChips(tb.bigBlind)}
                      </dd>
                    </div>
                    <div className="jc-room-buyin">
                      <dt className="text-xs text-ink-300 lg:sr-only">{t('lobby.buyin')}</dt>
                      <dd className="font-mono font-semibold text-ivory tabular-nums">
                        {formatChips(tb.minBuyIn, true)} – {formatChips(tb.maxBuyIn, true)}
                      </dd>
                    </div>
                  </dl>
                  <div className="jc-room-seats text-right lg:text-left" data-testid="lobby-seats">
                    <div className="font-mono text-lg font-semibold leading-6 text-ivory tabular-nums">
                      {tb.seated}
                      <span className="text-sm text-ink-400">/{tb.maxSeats}</span>
                    </div>
                    {/* The seats as marks, taken and free, so a full or an empty table shows down the list. */}
                    <span aria-hidden className="mt-1 hidden gap-[3px] lg:flex">
                      {Array.from({ length: tb.maxSeats }, (_, i) => (
                        <span key={i} className={cx('h-1 w-2 rounded-full', i < tb.seated ? (full ? 'bg-[#f0a0a2]' : 'bg-ivory/75') : 'bg-white/12')} />
                      ))}
                    </span>
                    <div className="text-xs text-ink-300 lg:sr-only">{t('lobby.players')}</div>
                    {tb.bots > 0 && (
                      <div className="whitespace-nowrap text-[11px] text-ink-300" data-testid="lobby-humans-bots">
                        {t('lobby.humansBots', { humans: tb.seated - tb.bots, bots: tb.bots })}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-pressed={fav}
                    aria-label={t(fav ? 'lobby.unfav' : 'lobby.fav', { name: tb.name })}
                    onClick={() => star(tb, !fav)}
                    className={cx('jc-room-star jc-tap -mr-2 -mt-1.5 grid size-10 place-items-center rounded-lg transition hover:bg-white/5 lg:m-0', fav ? 'text-gold-300' : 'text-ink-400 hover:text-ink-200')}
                    data-testid="fav-toggle"
                  >
                    <StarIcon className={cx('size-5', fav && 'fill-current')} />
                  </button>
                  {hint && (
                    <p className="jc-room-hint mt-2 text-xs text-ink-300 lg:mt-1" data-testid={place !== null ? 'lobby-wait-place' : 'lobby-wait-hint'}>
                      {place !== null ? t('lobby.waitPlace', { n: place }) : tb.allowSpectators ? t('lobby.waitHint') : t('lobby.waitHintHidden')}
                    </p>
                  )}
                  <div className="jc-room-go mt-3 flex flex-col gap-2 lg:mt-0">
                    {/* Their own seat: one way back to it, no code, buy-in or waitlist, even during maintenance. */}
                    {seatedHere ? (
                      <Button variant="gold" onClick={() => nav(`/table/${tb.id}`, { state: RESUME })} data-testid="lobby-continue">
                        <PlayIcon />
                        {t('lobby.continue')}
                      </Button>
                    ) : place !== null ? (
                      // My place on its waitlist: a look at the table (the place lets me in, code or no spectators),
                      // never a second sign-up, which would put me at the back.
                      <Button variant="gold" onClick={() => nav(`/table/${tb.id}`, { state: RESUME_WAIT })} data-testid="lobby-view-waitlist">
                        <HourglassIcon />
                        {t('lobby.viewWaitlist')}
                      </Button>
                    ) : (
                      <div className="grid grid-cols-2 gap-2">
                        <Button variant="outline" disabled={!tb.allowSpectators} onClick={() => open(tb, 'watch')} data-testid="lobby-watch">
                          {tb.allowSpectators ? t('lobby.spectate') : t('lobby.noSpectate')}
                        </Button>
                        {/* Neutral, not gold: a column of gold buttons would outshout quick join, the screen's one
                            primary action. Gold in a row means my own seat or place (above). */}
                        <Button
                          variant={entry === 'wait' ? 'outline' : 'subtle'}
                          disabled={entry === 'blocked' || entry === 'closing' || !!paused}
                          onClick={() => open(tb, entry === 'wait' ? 'wait' : 'sit')}
                          data-testid="lobby-enter"
                          data-entry={entry}
                        >
                          {paused ? t('lobby.entry.maintenance') : t(`lobby.entry.${entry}` as MsgKey)}
                        </Button>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Kept in the page (empty, unseen) so its first word is read out too; over the phone's tab bar, under arrivals. */}
      <p
        role="status"
        className={favSaid ? 'pointer-events-none fixed inset-x-4 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-40 mx-auto max-w-sm rounded-lg border border-gold-500/35 bg-ink-950 px-3 py-2 text-center text-sm text-gold-300 shadow-lg sm:bottom-6' : 'sr-only'}
        data-testid="lobby-fav-said"
      >
        {favSaid?.text}
      </p>
      <JoinCodeModal table={codeFor?.table ?? null} then={codeFor?.then} onClose={() => setCodeFor(null)} />
      <Suspense fallback={null}>
        <CreateRoomModal open={creating} onClose={() => setCreating(false)} />
      </Suspense>
    </div>
  );
}
