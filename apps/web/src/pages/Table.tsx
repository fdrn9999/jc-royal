import { sound } from '@jc/audio';
import type { ActionType, AutoBuyRequest, PublicUserDto, SeatView, TableView, TournamentDetailDto } from '@jc/types';
import { bgmOf } from '@jc/types';
import {
  ArrowDownIcon,
  ArrowUpFromLineIcon,
  Button,
  ChevronDownIcon,
  CrownIcon,
  cx,
  formatChips,
  HandRanksIcon,
  Logo,
  LogOutIcon,
  MessageCircleIcon,
  Modal,
  PauseIcon,
  PlayIcon,
  RabbitIcon,
  SettingsIcon,
  Spinner,
  TrophyIcon,
  XIcon,
} from '@jc/ui';
import { Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { COACH_HANDS, coachActive, coachTip } from '../academy/coach';
import { updateProgress, useProgress } from '../academy/progress';
import { ActionBar, usePhone } from '../game/ActionBar';
import { seatPolicy } from '../game/autoBuy';
import { JoinCodeModal } from '../components/JoinCode';
import { LinkShare } from '../components/LinkShare';
import { ANY, parseQuick, QuickMissNote, useQuickPlay } from '../components/QuickPlay';
import { HostRoomModal } from '../components/Rooms';
import type { ReportSubject } from '../components/Social';
import type { StandingSeat } from '../game/TournamentHud';
import { ActionHelp, CurrentHandPill, StageNote, useNotesFit } from '../game/BeginnerAids';
import { BuyInModal, ChatPanel, SettingsModal, TopUpModal } from '../game/Panels';
import { PreActions } from '../game/PreActions';
import { TimeBankButton } from '../game/TimeBank';
import { TurnBanner, useTurnCue, useTurnTicker } from '../game/TurnCue';
import { legacyMuckStep } from '../game/olderRooms';
import { seatBubbles } from '../game/chatBubbles';
import { ReactionButton, ReactionTray, useReactionSender, useReactionTray } from '../game/Reactions';
import { OutcomeNote } from '../game/ResultBanner';
import { outcomeFor } from '../game/showdown';
import { wonFrom } from '../game/won';
import { EndingNote, RecoveryNote } from '../game/RecoveryNote';
import { realTableOptions, useShortScreen } from '../game/short';
import { amountChars, StatusText, TableScene, useBoxSize, useTableLayout, useTableStatus } from '../game/TableScene';
import { RequestError, useTableSocket } from '../game/useTableSocket';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useHiddenChat } from '../lib/safety';
import { usePlayerMarks } from '../lib/playerNotes';
import { useI18n, type MsgKey } from '../lib/i18n';
import { arrivalOf, lobbyNoteSeen, markLobbyNote, rememberVisit, resumeOf, seatHeld, type Arrival } from '../lib/lobby';
import { lobbyHref } from '../lib/lobbyReturn';
import { siteUrl } from '../lib/share';
import { pullSettings, usePrefs } from '../lib/prefs';
import { useAmounts } from '../lib/amount';
import { serverNow, when } from '../lib/service';
import { ServiceBanner } from '../components/ServiceBanner';
import { LoadFailed } from '../components/Loading';
import { lazyPart } from '../lib/lazyPart';

// Opened on a tap (a player's card, a report, the hand chart): loaded then, not with the table. One that will not load
// is left out (lazyPart) and the hand plays on; the chart says so in its window.
const loadSocial = () => import('../components/Social');
const PlayerCard = lazyPart(() => loadSocial().then((m) => m.PlayerCard));
const BotCard = lazyPart(() => loadSocial().then((m) => m.BotCard));
const ReportModal = lazyPart(() => loadSocial().then((m) => m.ReportModal));
const HandRankingChart = lazyPart(
  () => import('../academy/HandChart').then((m) => m.HandRankingChart),
  () => <LoadFailed className="py-6" onRetry={() => location.reload()} />,
);
// Only tournament tables show these, so they (and their text) stay out of the entry chunk; a tournament table's id
// starts with sng- or mtt- (docs/TOURNAMENT.md), which lets the page fetch them before the room's first state arrives.
const loadTournamentHud = () => import('../game/TournamentHud');
const TournamentBar = lazyPart(() => loadTournamentHud().then((m) => m.TournamentBar));
const TournamentResult = lazyPart(() => loadTournamentHud().then((m) => m.TournamentResult));

/** The seated players' stacks for the tournament standings: what every seat shows, nothing more. */
function standingSeats(s: TableView | null): StandingSeat[] {
  return (s?.seats ?? []).flatMap((x) => (x.state !== 'empty' && x.nickname ? [{ seatIndex: x.seatIndex, nickname: x.nickname, stack: x.stack, vip: x.vip }] : []));
}

/** Nobody still in is dealt a hand: everyone left is away, and the level clock waits with them (not an operator's pause). */
function tournamentStalled(s: TableView): boolean {
  const tn = s.tournament;
  return !!tn && tn.status === 'running' && !tn.paused && tn.levelEndsAt === null && tn.levelLeftMs !== null && !s.nextHandAt && !s.hand;
}

/** Free to sit in now: a seat whose player folded and stood up mid-hand stays out of reach until that hand ends. */
const isFree = (x: SeatView) => x.state === 'empty' && !x.held;
const ARRIVAL_TEXT: Record<Arrival | 'gone' | 'waitGone', MsgKey> = {
  seated: 'arrive.seated',
  waiting: 'arrive.waiting',
  full: 'invite.fullNow',
  held: 'arrive.held',
  closing: 'arrive.closing',
  maintenance: 'arrive.maintenance',
  unavailable: 'arrive.unavailable',
  gone: 'lobby.seatGone',
  waitGone: 'lobby.waitGone',
};

/** Whole seconds to a time the room set (its clock: a device whose clock is off counts the same seconds). */
/** A phone's reaction tray on my turn closes this long before the turn runs out (TimeBank.tsx's urgent time). */
const TRAY_YIELD_MS = 8_000;
const secondsTo = (target: number) => Math.max(0, Math.ceil((target - serverNow()) / 1000));

/**
 * The dock's band under the table (`--dock`, the safe edge `--dock-b` below it): room for the most it holds at once with
 * these settings (my turn with the raise panel open; the reaction tray over the status line; a beginner's notes and the
 * coach's tip over the action bar), so the table above it keeps one size whatever the dock holds now. A phone stacks the
 * time bank over the action bar, and in the raise panel's card while it is open (ActionBar's `bank`: 168px holds the card
 * alone, and a 375×667 phone's table stays 431px high, where nine seats keep inside the screen and six keep their bets by
 * them), and keeps the reaction tray two rows high; wider, they are beside it and one row. The notes and the tip have
 * room of their own only while it leaves the table `--dock-max` (`--table-min` high: what six seats need to lie clear of
 * each other and the board, layout.ts, about 22.5rem on a phone and 20rem wider, with the table's top margin): past
 * that they step down to fewer lines (useNotesFit) and at last scroll in what is left (dock-notes), and the time bank and
 * the action bar keep theirs. A phone's beginner band keeps at least the one line the notes step down to (13.25rem).
 */
function dockBand(beginner: boolean, coach: boolean) {
  if (beginner && coach) return '[--dock:max(13.25rem,min(24.5rem,var(--dock-max,100vh)))] sm:[--dock:max(11rem,min(18rem,var(--dock-max,100vh)))]';
  if (beginner) return '[--dock:max(13.25rem,min(19rem,var(--dock-max,100vh)))] sm:[--dock:max(11rem,min(14rem,var(--dock-max,100vh)))]';
  if (coach) return '[--dock:max(11rem,min(19.25rem,var(--dock-max,100vh)))] sm:[--dock:max(11rem,min(15rem,var(--dock-max,100vh)))]';
  return '[--dock:10.5rem]';
}

/** What shows while the raise panel, the reaction tray or a beginner's help is open: those need the band then. */
const STEP_ASIDE = 'group-has-[[data-raise-open]]/stack:sr-only group-has-[#react-tray]/stack:sr-only group-has-[[data-testid=action-help]]/stack:sr-only';

function useCountdown(target: number | null) {
  // The whole page draws with it: again when the second shown changes, not on every check of the clock.
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!target) return;
    let shown = secondsTo(target);
    const h = setInterval(() => {
      const left = secondsTo(target);
      if (left === shown) return;
      shown = left;
      redraw();
    }, 250);
    return () => clearInterval(h);
  }, [target]);
  return target ? secondsTo(target) : null;
}

/** Moving to another table remounts the page, so nothing from the previous table (state, dialogs, ?sit) carries over. */
export function TableRoute() {
  const { id = '' } = useParams();
  return <TablePage key={id} />;
}

export function TablePage() {
  const { id = '' } = useParams();
  useEffect(() => {
    if (id.startsWith('sng-') || id.startsWith('mtt-')) void loadTournamentHud();
  }, [id]);
  const [params, setParams] = useSearchParams();
  // Sent here by quick play: if the seat is gone on arrival, offer the next table instead of a dead end.
  const quick = useMemo(() => parseQuick(params.get('quick')), [params]);
  const quickPlay = useQuickPlay();
  const [quickMissed, setQuickMissed] = useState(false);
  const { t, err, locale } = useI18n();
  const { me, refresh, setMe, keepSignedOut } = useAuth();
  const nav = useNavigate();
  const prefs = usePrefs();
  const sock = useTableSocket(id);
  const { reopen } = sock;
  const s = sock.state;
  // This page's connection ended for good: whatever view it still shows, nobody plays from here (until it is taken over).
  const ended = sock.status === 'replaced' || sock.status === 'closed' || sock.status === 'missing' ? sock.status : null;
  // A multi-table tournament moved me to another table (between hands; docs/TOURNAMENT_MTT.md): the page follows.
  const movedTo = s?.tournament?.mtt?.movedTo ?? null;
  useEffect(() => {
    if (movedTo && movedTo !== id) nav(`/table/${movedTo}`, { replace: true });
  }, [movedTo, id, nav]);
  // The table I was sent to can break and close before I get there (the coordinator sends me on, but that table no
  // longer lets anyone in), and so can the table I sat at while my connection was down: its socket is refused. The
  // tournament's record of my table (written as each move completes) says where to go, and a table I pass through says
  // where next. Asked now and every 5 seconds while this table does not answer, whether or not it answered before, or
  // once it is closed or not found; no longer once I am not playing in the tournament. A table not found that is mine
  // by that record is tried again as often: where I play is never given up for a refusal. Asking goes on while such an
  // attempt is under way (`connecting`): it can hang, and I can be moved meanwhile.
  const mttId = /^mtt-(.+)-\d+$/.exec(id)?.[1] ?? null;
  const unanswered = useRef(false);
  if (sock.status !== 'connecting') unanswered.current = sock.status === 'reconnecting' || sock.status === 'closed' || sock.status === 'missing';
  const stranded = !!mttId && unanswered.current;
  const notFound = useRef(false);
  notFound.current = sock.status === 'missing';
  useEffect(() => {
    if (!stranded || !mttId) return;
    const ctl = new AbortController();
    let mine = false;
    const look = () =>
      void api<TournamentDetailDto>(`/api/tournaments/${encodeURIComponent(mttId)}`, { signal: ctl.signal })
        .then((d) => {
          if (d.me?.status !== 'playing') {
            clearInterval(timer);
            return;
          }
          mine = d.me.tableId === id;
          if (d.me.tableId && d.me.tableId !== id) nav(`/table/${d.me.tableId}`, { replace: true });
        })
        .catch(() => undefined);
    const timer = setInterval(() => {
      if (mine && notFound.current) reopen();
      look();
    }, 5_000);
    look();
    return () => {
      ctl.abort();
      clearInterval(timer);
    };
  }, [stranded, mttId, id, nav, reopen]);
  // Table amounts in the player's unit; the wallet balance and the blinds in the header stay in chips.
  const amt = useAmounts(s?.table.bigBlind ?? 0);
  const [codeOpen, setCodeOpen] = useState(false);
  const [buySeat, setBuySeat] = useState<number | null>(null);
  const [buyBusy, setBuyBusy] = useState(false);
  const [buyErr, setBuyErr] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [hosting, setHosting] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chart, setChart] = useState(false);
  const [picked, setPicked] = useState<PublicUserDto | null>(null);
  const [pickedBot, setPickedBot] = useState<SeatView | null>(null);
  const [reporting, setReporting] = useState<ReportSubject | null>(null);
  // The player card and report dialogs mount on the first tap (their code loads then) and stay mounted.
  const social = useRef(false);
  if (picked || pickedBot || reporting) social.current = true;
  // Table chat from players I muted on this device or blocked; it hides their lines for me only.
  const hiddenChat = useHiddenChat(me?.id);
  // My own notes about players: read apart from the table's view, which goes to everyone alike.
  const notes = usePlayerMarks(me?.id);
  // Quick reactions: off in the settings or by the social policy (`reactions: null`), none show and none can be sent;
  // muted or blocked players' are not shown.
  const reactRules = s?.reactions;
  const reactOn = prefs.reactions && reactRules !== null;
  const reactSender = useReactionSender(sock.send, reactRules ?? undefined);
  const reactions = useMemo(() => (reactOn ? sock.reactions.filter((r) => !hiddenChat.has(r.userId)) : []), [reactOn, sock.reactions, hiddenChat]);
  // Table chat as speech bubbles by the seats: the lines the chat panel shows (never a muted or blocked player's), for
  // the players seated now; off in the settings, the panel alone has them.
  const seatsNow = s?.seats;
  const chats = useMemo(() => seatBubbles(sock.bubbles, prefs.chatBubbles, hiddenChat, seatsNow ?? []), [sock.bubbles, prefs.chatBubbles, hiddenChat, seatsNow]);
  // Why the hand ended as it did for me, once its result shows (the scene tells when) and until the next deal: from the
  // server's result alone. The seat I played the hand at is remembered for it, so it still reads after the room stood
  // me up out of chips.
  const [resultShown, setResultShown] = useState(false);
  const played = useRef<{ hand: string; seat: number; state: string; settled: boolean } | null>(null);
  const hNow = s?.hand ?? null;
  if (!hNow || !s) played.current = null;
  else if (played.current?.hand === hNow.id && played.current.settled) {
    // (As the result found me: what the seat does afterwards, a rebuy or standing up, is no part of the hand.)
  } else if (s.you.seatIndex !== null) played.current = { hand: hNow.id, seat: s.you.seatIndex, state: s.seats[s.you.seatIndex]?.state ?? '', settled: hNow.stage === 'settled' };
  else if (played.current?.hand !== hNow.id) played.current = null;
  const playedSeat = played.current?.seat ?? null;
  const playedState = played.current?.state;
  const settledResult = hNow?.stage === 'settled' && resultShown ? hNow.result : null;
  const outcome = useMemo(() => (settledResult ? outcomeFor(settledResult, wonFrom(settledResult), playedSeat, playedState) : null), [settledResult, playedSeat, playedState]);
  const nameKey = (seatsNow ?? []).map((x) => x.nickname ?? '').join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the seats are read through their names
  const seatNames = useMemo(() => new Map((seatsNow ?? []).filter((x) => x.nickname).map((x) => [x.seatIndex, x.nickname!])), [nameKey]);
  const [toast, setToast] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // My rabbit hunt, of the hand on the table: its button and the board (it ends with its hand).
  const huntHere = sock.rabbitHunt && sock.rabbitHunt.handId === s?.hand?.id ? sock.rabbitHunt : null;
  // Its button lies on the board's empty places (TableScene): offered once a hand I was dealt into ended before the
  // river, until the next is dealt. Asked: busy until the room answers; failed on the way: the same button asks again.
  const huntPhase = !s?.you.canRabbit ? null : !huntHere ? 'idle' : huntHere.phase === 'requesting' || huntHere.phase === 'error' ? huntHere.phase : null;
  const [topUpOpen, setTopUpOpen] = useState(false);
  // Standing up mid-hand folds it, so the player says so first, beside the button (no dialog over the game).
  const [leaveAsk, setLeaveAsk] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const leaveBox = useRef<HTMLSpanElement>(null);
  // I asked to stand up (the room did not send me away): once I have, what next is offered as for a missed quick seat.
  const leaveAsked = useRef(false);
  const [leftHere, setLeftHere] = useState(false);
  // Seated, the logo's way to the lobby says the first time that it keeps my seat (beside it, not a dialog).
  const [lobbyAsk, setLobbyAsk] = useState(false);
  const lobbyBox = useRef<HTMLSpanElement>(null);
  // Sent here to sit or wait (or back to my seat) and the room had something else to say: what, and what next.
  const [arrived, setArrived] = useState<Arrival | 'gone' | 'waitGone' | null>(null);
  const reducedMotion = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, []);

  useEffect(() => sound.installAutoUnlock(), []);
  // The table's recordings start loading with the table, ready by the first hand.
  useEffect(() => sound.table.preload(), []);
  // Leaving the table, or moved to another: what this one was sounding stops with it.
  useEffect(() => () => sound.table.stopAll('leave'), [id]);
  // The connection lost or being made again: no clock or run-out ticks over a table that is not live.
  useEffect(() => {
    if (sock.status !== 'open') sound.table.stop('ticker', 'disconnect');
  }, [sock.status]);
  // The table's music: on for the table's whole life (a hand, a reconnect, a move to another table goes on with it).
  useEffect(() => {
    sound.music.enter();
    return () => sound.music.leave();
  }, []);
  // Which music is the room's choice, known once its state arrives (a room from before the choice plays the default).
  const bgm = sock.state ? bgmOf(sock.state.table.bgmId) : null;
  useEffect(() => {
    if (bgm) sound.music.enter(bgm);
  }, [bgm]);
  // iOS Safari ignores user-scalable=no; block pinch zoom on the game screen except in the chat panel.
  useEffect(() => {
    const block = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.('[data-allow-zoom]')) e.preventDefault();
    };
    document.addEventListener('gesturestart', block);
    return () => document.removeEventListener('gesturestart', block);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.fourColor = prefs.fourColor ? '1' : '';
  }, [prefs.fourColor]);

  // Server errors that are not tied to a request → transient toast.
  useEffect(() => {
    if (sock.lastError) setToast(err(sock.lastError.code));
  }, [sock.lastError, err]);
  // Every toast clears itself, on one clock: a newer one starts it again (an older timer never cuts it short), and
  // leaving the page stops it.
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(null), 3_500);
    return () => clearTimeout(h);
  }, [toast]);
  // Being back at my seat or my place on the waitlist only needs saying; what asks for a choice stays until it is made.
  useEffect(() => {
    if (arrived !== 'seated' && arrived !== 'waiting') return;
    const h = setTimeout(() => setArrived(null), 6_000);
    return () => clearTimeout(h);
  }, [arrived]);

  // What happened to my top-up or automatic rebuy after a hand; the wallet changed (or a request ended), so refresh it.
  // A cancelled pre-action is only shown.
  useEffect(() => {
    if (!sock.lastNotice) return;
    setNotice(t(`notice.${sock.lastNotice.code}` as MsgKey, { amount: formatChips(sock.lastNotice.amount ?? 0) }));
    if (sock.lastNotice.code !== 'preaction_cancelled') void refresh();
    const h = setTimeout(() => setNotice(null), 6_000);
    return () => clearTimeout(h);
  }, [sock.lastNotice, t, refresh]);

  // An older link or bookmark with the join code in its address: take the code out of the address at once, then trade
  // it for a ticket like the code dialog does.
  const legacyCode = useRef(params.get('code'));
  useEffect(() => {
    const code = legacyCode.current;
    if (!code) return;
    legacyCode.current = null;
    setParams(
      (p) => {
        p.delete('code');
        return p;
      },
      { replace: true },
    );
    api(`/api/tables/${encodeURIComponent(id)}/access`, { body: { code } }).then(
      () => reopen(),
      (e) => setToast(err(e instanceof ApiError ? e.code : null)),
    );
  }, [id, setParams, reopen, err]);

  // After the code dialog on this page: the new connection carries the ticket, then ?sit / ?wait below go on.
  const codeThen = s && !s.seats.some(isFree) ? 'wait' : 'sit';
  const onCodeGranted = useCallback(() => {
    setParams(
      (p) => {
        p.set(codeThen, '1');
        return p;
      },
      { replace: true },
    );
    reopen();
  }, [codeThen, setParams, reopen]);

  // 계속 플레이 / 대기 현황 확인 from the lobby, whose list is a few seconds old: if the room no longer has my seat (I stood
  // up elsewhere, an admin let me go, the table closed) or my place on the waitlist (its hold on a seat ran out), say so
  // over the table as it is now; a place still held is confirmed. Nothing here takes a seat or a place. The mark is
  // dropped from the history entry at once, so a reload later does not say it again.
  const loc = useLocation();
  // Ended by an administrator, who signs the member out with it: this page keeps saying so (and offers the lobby, which
  // asks to sign in again) rather than becoming the sign-in page a moment later.
  useEffect(() => (sock.status === 'kicked' ? keepSignedOut(loc.pathname) : undefined), [sock.status, loc.pathname, keepSignedOut]);
  // The sign-in is over, the server said so: the page asks to sign in, and to come back here after (RequireAuth).
  useEffect(() => {
    if (sock.status === 'unauthorized') setMe(null);
  }, [sock.status, setMe]);
  const resume = useRef(resumeOf(loc.state));
  useEffect(() => {
    if (!resume.current) return;
    if (loc.state !== null) nav({ pathname: loc.pathname, search: loc.search }, { replace: true, state: null });
    if (!s) return;
    const want = resume.current;
    resume.current = null;
    if (s.you.seatIndex === null) setArrived(want === 'seat' ? 'gone' : s.you.inWaitlist ? 'waiting' : 'waitGone');
  }, [s, loc, nav]);

  // ?sit=1 from the lobby: open the buy-in dialog on the first free seat. A private table waits for the join code.
  // Already seated, or no seat to take: say so and what next (never a second seat; the room decides).
  useEffect(() => {
    if (!s || params.get('sit') !== '1' || s.you.needsCode) return;
    const free = s.seats.find(isFree);
    if (s.you.seatIndex === null && s.you.canSit && free) setBuySeat(free.seatIndex);
    else if (s.you.seatIndex === null && quick) setQuickMissed(true);
    else setArrived(arrivalOf(s, !!free));
    params.delete('sit');
    setParams(params, { replace: true });
  }, [s, params, setParams, quick]);

  // ?wait=1 from a full table in the lobby: join the waitlist, or take the seat if one opened up meanwhile. Already
  // seated or waiting: said, and nothing sent (joining again would put me at the back). A table closing or under
  // maintenance takes nobody new.
  useEffect(() => {
    if (!s || params.get('wait') !== '1' || s.you.needsCode) return;
    const free = s.you.canSit ? s.seats.find(isFree) : undefined;
    const why = arrivalOf(s, s.seats.some(isFree));
    if (free && s.you.seatIndex === null) setBuySeat(free.seatIndex);
    else if (why === 'seated' || why === 'waiting' || why === 'closing' || why === 'maintenance') setArrived(why);
    else sock.send({ t: 'waitlist', join: true });
    params.delete('wait');
    setParams(params, { replace: true });
  }, [s, params, setParams, sock]);

  // Opening a table reads the account's settings again unless they were a moment ago (the table look and aids may have
  // changed on another device).
  useEffect(() => pullSettings(), []);

  // Auto-muck always applies; a room from an older game worker still has to be told so for my seat (olderRooms.ts).
  const legacyMuck = s?.you.seatIndex != null ? s.you.autoMuck : undefined;
  const { send, status } = sock;
  const muckSent = useRef(false);
  useEffect(() => {
    const step = legacyMuckStep(muckSent.current, status === 'open', legacyMuck);
    muckSent.current = step.sent;
    if (step.send) send({ t: 'muck', on: true });
  }, [legacyMuck, send, status]);

  // The lobby lists tables I opened under "recent".
  const opened = !!s;
  const myId = me?.id;
  useEffect(() => {
    if (opened && myId) rememberVisit(myId, id);
  }, [opened, myId, id]);

  // A phone on its side: the controls go to a column at the right and the seats get the height (short.ts).
  const short = useShortScreen();
  const academy = useProgress(me?.id);
  // The table's place is the screen's alone: its area is what the column leaves above the dock's band (beside the column,
  // short), whatever the dock holds and whether I am seated, so it is measured again only when the screen (or a setting
  // that changes the band) does. Before, the area kept clear of what the dock held (measured, growing within a mode, and
  // given back when the raise panel closed), and the table moved as I sat, my turn came and went or the tray opened.
  const [colRef, col] = useBoxSize<HTMLDivElement>();
  const [areaRef, area] = useBoxSize<HTMLDivElement>();
  const narrow = col.w < 640;
  // Coaching counts in the band from my first hand, seated or not, so sitting down does not change it; and it keeps its
  // room after the last coached hand is settled, so the table does not grow then. Turning it off gives the room back.
  const coaching = coachActive(academy, true);
  const coachBand = useRef(false);
  if (coaching) coachBand.current = true;
  else if (academy.coach.off) coachBand.current = false;
  const hand = s?.hand ?? null;
  // (Not in the last view of a connection that ended: nothing would answer it, nor ever take the turn off the page.)
  const myTurn = !ended && !!s && !!hand && s.you.seatIndex !== null && hand.actorSeat === s.you.seatIndex && s.you.legal.length > 0;
  // My seat is at the bottom, laid out as mine whether I sit in it yet or not (the room above it for the show-card
  // buttons, unless the screen is short), so sitting down turns the seats to mine and changes no size. Standing up keeps
  // the seat I had there, so the table does not turn under me either.
  const lastSeat = useRef(0);
  if (s?.you.seatIndex != null) lastSeat.current = s.you.seatIndex;
  const anchor = s?.you.seatIndex ?? lastSeat.current;
  const layout = useTableLayout(area, s?.table.maxSeats, anchor, { me: true, ...realTableOptions(short), chars: amountChars(amt.unit) });
  const nextIn = useCountdown(s?.nextHandAt ?? null);
  // Short, the status line under the board goes to the column instead.
  const tableStatus = useTableStatus(s, nextIn, amt);

  // The state each connection starts from (entering the table, a reconnect) is where the table stands: a turn of mine
  // already in it is not news (no alert, no buzz).
  const baseVersion = useRef<number | null>(null);
  if (!sock.synced) baseVersion.current = null;
  else if (s && baseVersion.current === null) baseVersion.current = s.version;
  const baseline = !!s && s.version === baseVersion.current;
  // A hand still being bet: not waiting for one, nor at its showdown or settled.
  const betting = !!hand && hand.stage !== 'showdown' && hand.stage !== 'settled';
  // My turn: the alert (and a buzz, if asked for) once per decision, and the tab's title while the page is hidden.
  useTurnCue(myTurn && betting && hand ? `${hand.id}:${hand.seq}` : null, { vibrate: prefs.turnVibrate, title: t('table.turnTitle'), baseline });
  // Whoever's turn it is, its last seconds tick (over a live connection only).
  const clockLive = betting && hand?.actorSeat != null && sock.status === 'open' && sock.synced;
  useTurnTicker(clockLive && hand ? `${hand.id}:${hand.seq}:${hand.actorSeat}` : null, hand?.deadline ?? null);


  const onAct = useCallback((type: ActionType, amount?: number) => sock.act(type, amount), [sock]);
  // Time bank: a refusal shows for a moment, except a stale one (this screen was behind; the room sends the state again).
  const addBankTime = useCallback(
    async (handId: string, seq: number, seen: number) => {
      try {
        await sock.request({ t: 'timeBank', handId, seq, seen });
      } catch (e) {
        const code = e instanceof RequestError ? e.code : null;
        if (code === 'stale_version') return;
        setToast(err(code));
      }
    },
    [sock, err],
  );

  const tip = coaching && myTurn && s ? coachTip(s) : null;
  // First-hands coach: count each real hand this player was dealt into while coaching is on.
  const coachedHands = useRef(new Set<string>());
  useEffect(() => {
    if (!me || !hand || hand.stage !== 'settled' || coachedHands.current.has(hand.id)) return;
    const mine = s?.seats.find((x) => x.seatIndex === s.you.seatIndex);
    if (!mine?.holeCards?.length && mine?.state !== 'folded') return;
    coachedHands.current.add(hand.id);
    updateProgress(me.id, (p) => (coachActive(p, true) ? { ...p, coach: { ...p.coach, hands: p.coach.hands + 1 } } : p));
  }, [me, hand, s]);

  async function sit(amount: number, autoBuy?: AutoBuyRequest) {
    if (buySeat === null) return;
    setBuyBusy(true);
    setBuyErr(null);
    try {
      await sock.request(autoBuy ? { t: 'sit', seatIndex: buySeat, buyIn: amount, autoBuy } : { t: 'sit', seatIndex: buySeat, buyIn: amount });
      setBuySeat(null);
      setQuickMissed(false);
      void refresh();
    } catch (e) {
      const code = e instanceof RequestError ? e.code : null;
      if (quick && (code === 'seat_taken' || code === 'table_closed' || code === 'entry_blocked')) {
        setBuySeat(null);
        setQuickMissed(true);
      } else setBuyErr(err(code));
    } finally {
      setBuyBusy(false);
    }
  }

  async function leave() {
    setLeaveAsk(false);
    if (leaveBusy) return;
    leaveAsked.current = true;
    setLeaveBusy(true);
    try {
      await sock.request({ t: 'leave' });
      void refresh();
    } catch (e) {
      const code = e instanceof RequestError ? e.code : null;
      // A cash-out that failed is tried again by the room, the seat leaving meanwhile: I still stand up when it is paid.
      if (code !== 'internal') leaveAsked.current = false;
      setToast(err(code));
    } finally {
      setLeaveBusy(false);
    }
  }

  // The line over the table. A recovery's steps are not in it but in the header (RecoveryNote), and so is a connection's
  // end while its last view shows (EndingNote): what it says of the view kept meanwhile stays, so the line neither comes
  // nor goes with either.
  const banner =
    sock.status === 'locked'
      ? t('table.locked')
      : sock.status === 'kicked'
        ? t('table.kicked')
            : !s
              ? ended
                ? t(`table.${ended}`)
                : sock.status === 'reconnecting'
                  ? t('table.reconnecting')
                  : t('table.connecting')
              : s.status === 'closing' || s.status === 'closed'
                  ? null
                  : s.maintenance?.active
                    ? t('table.maintenance', { end: when(s.maintenance.endsAt, locale) })
                    : s.paused
                      ? t('table.paused')
                      : s.tournament?.status === 'running' && s.tournament.paused
                        ? t('tn.paused')
                        : tournamentStalled(s)
                          ? t('tn.allAway')
                          : s.maintenance && s.maintenance.startsAt - serverNow() < 3600_000
                        ? t('table.maintenanceSoon', { start: when(s.maintenance.startsAt, locale) })
                        : null;

  const mySeat = s?.you.seatIndex ?? null;
  const seated = mySeat !== null;
  // The seat is this page's to pause or to give up: not from a view whose connection ended (another page plays it, or it
  // is gone with its table).
  const sits = seated && !ended;
  // The reaction button is in the status line; on my turn the action bar replaces that line, and the same button (with
  // its tray) shows at the table's lower corner instead, so it is there whoever's turn it is.
  const reactTray = useReactionTray(!seated || !reactOn, !sock.synced);
  const phone = usePhone();
  // A phone's tray on my turn lies over the time bank's line: it makes way as the turn runs short (when the bank's
  // button starts to pulse), so reaching for more time never lands on a reaction.
  const closeTray = reactTray.close;
  const trayOverBank = phone && !short && myTurn && reactTray.open;
  const turnEnds = s?.hand?.deadline ?? null;
  useEffect(() => {
    if (!trayOverBank || turnEnds === null) return;
    // (Opened later than that, it is the player's own choice and stays.)
    const wait = turnEnds - TRAY_YIELD_MS - serverNow();
    if (wait <= 0) return;
    const h = setTimeout(closeTray, wait);
    return () => clearTimeout(h);
  }, [trayOverBank, turnEnds, closeTray]);
  // Seated, a page about something else opens in a new tab: leaving this one would leave the game behind (the
  // connection, then the hand), as the player's 1:1 chat does.
  const away = seated ? ({ target: '_blank', rel: 'noopener' } as const) : {};
  // A tournament table: no wallet chips here (no buy-in, top-up, rebuy or waiting list), and its seat is not given up
  // by leaving the screen; the way out goes to the tournament's page.
  const tn = s?.tournament ?? null;
  // A seat's HUD counts the player's hands at this kind of table.
  const hudScope = tn ? 'tournament' : 'cash';
  const autoPolicy = s ? seatPolicy(s.you) : null;
  // Standing up folds my hand while I am still in it (not folded, not all in): at once on my turn, else when it comes,
  // so I am asked first. Folded, all in (I stand up once it is settled) or between hands, it folds nothing.
  const myState = mySeat !== null ? s?.seats[mySeat]?.state : undefined;
  const liveHand = !!hand && hand.stage !== 'settled';
  const leaveFolds = sits && !tn && liveHand && myState === 'active' && !s?.you.leaving;
  useEffect(() => {
    if (!leaveFolds) setLeaveAsk(false);
  }, [leaveFolds]);
  useEffect(() => {
    if (!leaveAsk) return;
    const away = (e: PointerEvent) => {
      if (!leaveBox.current?.contains(e.target as Node)) setLeaveAsk(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setLeaveAsk(false);
      leaveBox.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [leaveAsk]);
  useEffect(() => {
    if (!sits) setLobbyAsk(false);
  }, [sits]);
  useEffect(() => {
    if (!lobbyAsk) return;
    const away = (e: PointerEvent) => {
      if (!lobbyBox.current?.contains(e.target as Node)) setLobbyAsk(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setLobbyAsk(false);
      lobbyBox.current?.querySelector('a')?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [lobbyAsk]);
  // Standing up as I asked (at once, or when my fold came): what next is offered.
  useEffect(() => {
    if (seated) setLeftHere(false);
    else if (leaveAsked.current) {
      leaveAsked.current = false;
      setLeftHere(true);
    }
  }, [seated]);
  // A quick-play seat gone on arrival, or I just stood up here: where next is offered in the status line.
  const nextOffer = !seated && ((!!quick && quickMissed) || leftHere);
  // Shown while it still holds: back at my seat while I have it; anything else while I have none (the waitlist ones
  // until I am on it).
  const arrival =
    s && arrived && !nextOffer && (arrived === 'seated' ? seated : !seated && (arrived === 'waiting' ? s.you.inWaitlist : !(s.you.inWaitlist && (arrived === 'full' || arrived === 'held' || arrived === 'waitGone'))))
      ? arrived
      : null;
  const canChat = !!s && (seated || s.table.allowSpectators);
  const isHost = !!s && !!me && s.table.hostId === me.id && s.status !== 'closed';

  // What the table is given stays the same objects from draw to draw (TableScene is drawn again only when it changes): a
  // press, a chat line or a toast draws this page, not the table with it.
  const onSeatClick = useCallback(
    (seat: SeatView) =>
      seat.bot ? setPickedBot(seat) : seat.userId && setPicked({ id: seat.userId, nickname: seat.nickname ?? '', avatarUrl: seat.avatarUrl ?? null, ...(seat.role ? { role: seat.role } : {}), ...(seat.vip ? { vip: seat.vip } : {}) }),
    [],
  );
  const onShow = useCallback((card: 0 | 1) => send({ t: 'show', card }), [send]);
  const deadline = hand?.deadline ?? null;
  // The turn's label and my hand are in the table, kept room by the layout whatever they hold (my seat's status line, the
  // status line under the board), not lines of the dock; short, they are lines of the column.
  const turnNote = useMemo(() => (!short && myTurn ? <TurnBanner deadline={deadline} inSeat /> : undefined), [short, myTurn, deadline]);
  const handNoteOn = !short && !prefs.beginner && prefs.showHand && seated;
  const handNote = useMemo(() => (handNoteOn && s ? <CurrentHandPill s={s} inline /> : undefined), [handNoteOn, s]);
  // A beginner's notes in the band (dock-notes): as many as its room holds, one less each step (useNotesFit): the street's
  // note, my hand on one line, then only one line, my hand and the "?" whose guide says all of it.
  const [notesBox, setNotesBox] = useState<HTMLDivElement | null>(null);
  const myView = mySeat !== null ? s?.seats[mySeat] : undefined;
  const notesKey = [hand?.id, hand?.stage, hand?.board.length, JSON.stringify(myView?.holeCards ?? null), myView?.state, s?.you.legal.map((o) => o.type).join(), myTurn, locale, tip?.key, short, prefs.showHand].join('|');
  const notesFit = useNotesFit(notesBox, prefs.beginner && hand ? 3 : 0, notesKey);

  // After every hook: a draw that returned before them would run fewer hooks than the one before, which React refuses.
  if (sock.status === 'unauthorized') return null;

  return (
    <div className="jc-sd-page fixed inset-0 flex flex-col overflow-hidden" style={{ background: 'var(--t-bg)' }}>
      {/* top bar */}
      <header
        className={cx(
          'jc-game-surface jc-sd-ui flex shrink-0 items-center gap-2 border-b border-line bg-ink-950',
          // The stand-up question hangs below the header, over the lines that follow it (each at z-40) and over the chat
          // beside the table (z-50, the phone's drawer it also is, and later on the page).
          leaveAsk || lobbyAsk || (short && myTurn && reactTray.open) ? 'z-[60]' : 'z-40',
          // Short, every pixel of height goes to the seats; the notch's side (a phone on its side) stays clear.
          // So does what lies over the page's top (an installed app drawn under the status bar).
          'pt-[env(safe-area-inset-top)]',
          short ? 'h-[calc(2.75rem+env(safe-area-inset-top))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))]' : 'h-[calc(3.5rem+env(safe-area-inset-top))] px-3',
        )}
      >
        <span ref={lobbyBox} className="relative shrink-0">
          <Link
            to={lobbyHref()}
            aria-label={t('nav.lobby')}
            className="block"
            onClick={(e) => {
              // Nothing changes at the table on the way out: no fold, no sitting out, no cash-out, the clock as it was.
              if (!sits || tn || lobbyNoteSeen()) return;
              e.preventDefault();
              markLobbyNote();
              setLobbyAsk(true);
            }}
            aria-expanded={lobbyAsk || undefined}
          >
            <Logo size={32} />
          </Link>
          {lobbyAsk && (
            <div role="group" aria-label={t('nav.lobby')} className="absolute left-0 top-full mt-2 w-[min(19rem,calc(100vw-1.5rem))] rounded-xl border border-white/10 bg-ink-900 p-3 text-sm shadow-panel" data-testid="lobby-ask">
              <p className="text-ivory">{t('table.toLobbyNote')}</p>
              <p className="mt-1 text-xs text-ink-300">{t('table.toLobbyStandUp')}</p>
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-10"
                  onClick={() => {
                    setLobbyAsk(false);
                    lobbyBox.current?.querySelector('a')?.focus();
                  }}
                  data-testid="lobby-ask-cancel"
                >
                  {t('common.cancel')}
                </Button>
                <Button size="sm" className="min-h-10" onClick={() => nav(lobbyHref())} data-testid="lobby-ask-go">
                  {t('table.toLobby')}
                </Button>
              </div>
            </div>
          )}
        </span>
        {(() => {
          const title = (
            <>
              <div className="flex min-w-0 items-center gap-1 text-sm font-bold text-ivory" data-testid="table-title">
                <span className="truncate">{s?.table.name ?? '…'}</span>
                {isHost && <ChevronDownIcon className="size-3.5 text-gold-300" />}
              </div>
              {s && (
                <div className="truncate font-mono text-[11px] text-ink-300">
                  {tn && <span className="font-sans">{t('tn.hud')} · </span>}
                  {s.table.roomType === 'member' && <span className="font-sans">{isHost ? <><CrownIcon className="inline size-3 align-[-2px] text-gold-300" /> {t('room.host')}</> : t('room.member')} · </span>}
                  {formatChips(s.table.smallBlind)}/{formatChips(s.table.bigBlind)}
                  {hand && ` · ${t('table.handNo', { n: hand.number })} · ${t(`stage.${hand.stage}` as MsgKey)}`}
                </div>
              )}
            </>
          );
          // The host opens the room's settings from its name, so the header needs no extra button on a phone. While the
          // connection recovers, the name steps aside for its note (the room's settings wait, as the turn does), and for
          // good once the connection ended.
          const note = sock.recovery ? (
            <RecoveryNote recovery={sock.recovery} onRetry={sock.status === 'reconnecting' ? sock.reconnect : undefined} />
          ) : ended && s ? (
            <EndingNote end={ended} onTakeOver={reopen} />
          ) : null;
          const away = note && 'invisible';
          return (
            <div className="@container relative flex min-w-0 flex-1 items-center self-stretch">
              {isHost ? (
                <button type="button" className={cx('jc-tap min-w-0 rounded-lg px-1.5 py-0.5 text-left hover:bg-white/5', away)} onClick={() => setHosting(true)} aria-label={t('room.manage')} data-testid="room-manage">
                  {title}
                </button>
              ) : (
                <div className={cx('min-w-0', away)}>{title}</div>
              )}
              {note}
            </div>
          );
        })()}
        <div className="ml-auto flex items-center gap-1 sm:gap-1.5">
          {/* My turn on a phone on its side: the seats take the table's corners and the bar the column, so the reaction
              button stands here, its tray hanging below it while open (over no control of the turn). */}
          {short && s && myTurn && seated && reactOn && (
            <span className="relative flex" data-testid="react-turn">
              <ReactionButton tray={reactTray} header />
              {reactTray.open && (
                <div className="absolute right-0 top-full z-10 mt-1 flex w-max">
                  <ReactionTray state={reactTray} sender={reactSender} column={false} side />
                </div>
              )}
            </span>
          )}
          {sits && (
            <Button size="icon" variant="subtle" disabled={!sock.synced} onClick={() => sock.send({ t: s!.you.sittingOut ? 'sitIn' : 'sitOut' })} data-testid="sitout-toggle" aria-label={s!.you.sittingOut ? t('table.sitIn') : t('table.sitOut')}>
              {/* What a tap does: play (come back) while away, pause (step away) while playing. */}
              {s!.you.sittingOut ? <PlayIcon className="size-5 sm:hidden" /> : <PauseIcon className="size-5 sm:hidden" />}
              <span className="hidden sm:inline">{s!.you.sittingOut ? t('table.sitIn') : t('table.sitOut')}</span>
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className={cx('lg:hidden', chatOpen && 'bg-gold-500/15! text-gold-300!')}
            onClick={() => setChatOpen((o) => !o)}
            aria-label={t('table.chat')}
            aria-expanded={chatOpen}
          >
            <MessageCircleIcon className="size-5" />
          </Button>
          <Button size="icon" variant="ghost" onClick={() => setChart(true)} aria-label={t('table.handChart')} data-testid="hand-chart-open">
            <HandRanksIcon className="size-5 sm:hidden" />
            <span className="hidden sm:inline">{t('table.handChart')}</span>
          </Button>
          <Button size="icon" variant="ghost" onClick={() => setSettings(true)} aria-label={t('table.settings')}>
            <SettingsIcon className="size-5" />
          </Button>
          {tn ? (
            <Button size="icon" variant="outline" onClick={() => nav(`/tournaments/${tn.id}`)} data-testid="leave" aria-label={t('tn.toTournament')}>
              <TrophyIcon className="size-5 sm:hidden" />
              <span className="hidden sm:inline">{t('tn.toTournament')}</span>
            </Button>
          ) : (
            <span ref={leaveBox} className="relative">
              <Button
                size="icon"
                variant="outline"
                loading={leaveBusy}
                disabled={sits && !sock.synced}
                onClick={sits ? (leaveFolds ? () => setLeaveAsk((o) => !o) : leave) : () => nav(lobbyHref())}
                data-testid="leave"
                aria-label={sits ? t('table.standUp') : t('table.leave')}
                aria-expanded={leaveFolds ? leaveAsk : undefined}
              >
                {/* Standing up (rising from the seat, staying to watch) is not leaving the table (out the door). */}
                {sits ? <ArrowUpFromLineIcon className="size-5 sm:hidden" /> : <LogOutIcon className="size-5 sm:hidden" />}
                <span className="hidden sm:inline">{sits ? t('table.standUp') : t('table.leave')}</span>
              </Button>
              {leaveAsk && (
                // Not a dialog: the hand goes on beside it, and it closes on a tap elsewhere or Esc.
                <div role="group" aria-label={t('table.standUp')} className="absolute right-0 top-full mt-2 w-[min(18rem,calc(100vw-1.5rem))] rounded-xl border border-white/10 bg-ink-900 p-3 text-sm shadow-panel" data-testid="leave-ask">
                  <p className="text-ivory">{myTurn ? t('table.leaveFoldNow') : t('table.leavingAtTurn')}</p>
                  <p className="mt-1 text-xs text-ink-300">{t('table.leaveFoldNote')}</p>
                  <div className="mt-3 flex justify-end gap-2">
                    {/* A finger's height (40 px) on a phone too. */}
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-10"
                      onClick={() => {
                        setLeaveAsk(false);
                        leaveBox.current?.querySelector('button')?.focus();
                      }}
                      data-testid="leave-cancel"
                    >
                      {t('common.cancel')}
                    </Button>
                    <Button size="sm" className="min-h-10" disabled={!sock.synced} onClick={leave} data-testid="leave-fold">
                      {t('table.foldAndLeave')}
                    </Button>
                  </div>
                </div>
              )}
            </span>
          )}
        </div>
      </header>
      {tn && (
        <Suspense fallback={null}>
          <TournamentBar tn={tn} seats={standingSeats(s)} />
        </Suspense>
      )}
      <div className="z-40">
        <ServiceBanner compact />
      </div>

      {banner && (
        <div className="z-40 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-gold-500/15 px-4 py-2 text-center text-sm text-gold-300" role="status" data-testid="table-line">
          {banner}
          {!s && sock.status === 'reconnecting' && (
            <button className="jc-tap rounded-full border border-gold-500/40 px-3 py-1 text-xs font-semibold hover:bg-gold-500/15" onClick={sock.reconnect}>
              {t('table.reconnectNow')}
            </button>
          )}
          {sock.status === 'locked' && (
            <button className="jc-tap rounded-full border border-gold-500/40 px-3 py-1 text-xs font-semibold hover:bg-gold-500/15" onClick={() => setCodeOpen(true)} data-testid="enter-code">
              {t('table.enterCode')}
            </button>
          )}
          {sock.status === 'kicked' && (
            <Link to={lobbyHref()} className="jc-tap rounded-full border border-gold-500/40 px-3 py-1 text-xs font-semibold hover:bg-gold-500/15" data-testid="kicked-lobby">
              {t('nav.lobby')}
            </Link>
          )}
          {!s && ended === 'replaced' && (
            <button className="jc-tap rounded-full border border-gold-500/40 px-3 py-1 text-xs font-semibold hover:bg-gold-500/15" onClick={reopen} data-testid="take-over">
              {t('table.takeOver')}
            </button>
          )}
          {!s && ended && ended !== 'replaced' && (
            <Link to={lobbyHref()} className="jc-tap rounded-full border border-gold-500/40 px-3 py-1 text-xs font-semibold hover:bg-gold-500/15" data-testid="ended-lobby">
              {t('nav.lobby')}
            </Link>
          )}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {/* table area */}
        <div
          ref={colRef}
          className={cx(
            'jc-game-surface relative flex min-w-0 flex-1 flex-col',
            !short && '[--dock-b:max(0.5rem,env(safe-area-inset-bottom))] sm:[--dock-b:1.5rem] [--table-min:22.75rem] sm:[--table-min:21.5rem]',
            !short && dockBand(prefs.beginner, coachBand.current),
          )}
          // The most of the column the notes may take: what leaves the table `--table-min` (its top margin included).
          style={!short && col.h > 0 ? { ['--dock-max' as string]: `calc(${col.h}px - var(--dock-b) - var(--table-min))` } : undefined}
        >
          {/* The table's area: the column less the dock's band below it (short: less the dock's column beside it). */}
          <div
            ref={areaRef}
            className={cx(
              'relative flex min-h-0 flex-1 items-center justify-center',
              short
                ? 'mb-[max(4px,env(safe-area-inset-bottom))] ml-[max(0.5rem,env(safe-area-inset-left))] mr-[calc(12.5rem+max(0.5rem,env(safe-area-inset-right))+4px)] mt-1'
                : 'mx-2 mb-[calc(var(--dock)+var(--dock-b))] mt-1 sm:mx-6 sm:mt-6',
            )}
          >
            {s && (
              <TableScene
                s={s}
                layout={layout}
                mySeat={mySeat}
                canSit={!seated && !ended && s.you.canSit}
                onSit={setBuySeat}
                onSeatClick={onSeatClick}
                pickSelf
                rabbit={sock.rabbit}
                huntPhase={huntPhase}
                onHunt={sock.hunt}
                onShow={onShow}
                showOnCards={short}
                showLocked={!sock.synced}
                reactions={reactions}
                chats={chats}
                notes={notes}
                nextIn={nextIn}
                cues={sock.cues}
                consumeCues={sock.consumeCues}
                reducedMotion={reducedMotion}
                showdownMode={prefs.showdownMode}
                winEffects={prefs.winEffects}
                online={sock.status === 'open'}
                onResultShown={setResultShown}
                amounts={amt}
                turnNote={turnNote}
                handNote={handNote}
              />
            )}
          </div>

          {/* bottom: the dock (action bar / status) */}
          <div
            className={cx(
              'group/stack pointer-events-none absolute z-40 flex flex-col',
              // Short: a column of one width at the right edge, every line as wide as it, scrolled rather than cut if a
              // beginner's notes make it taller than the screen. Closer lines with the raise panel open (ActionBar).
              short
                ? 'inset-y-0 right-0 w-[calc(12.5rem+max(0.5rem,env(safe-area-inset-right)))] items-stretch justify-end-safe gap-1.5 has-[[data-raise-open]]:gap-1 overflow-y-auto pb-[max(0.375rem,env(safe-area-inset-bottom))] scroll-pb-[max(0.375rem,env(safe-area-inset-bottom))] pl-2 pr-[max(0.5rem,env(safe-area-inset-right))] pt-1 *:w-full! *:max-w-none!'
                : // Else the band under the table, of one height (dockBand): its lines from the bottom up, scrolled rather
                  // than cut if they ever outgrow it (a long tournament result).
                  'inset-x-0 bottom-0 h-[calc(var(--dock)+var(--dock-b))] items-center justify-end-safe gap-1.5 overflow-y-auto px-2 pb-[var(--dock-b)] scroll-pb-[var(--dock-b)] sm:items-end sm:gap-2 sm:px-6',
            )}
            data-testid="table-stack"
          >
            {/* Passing word over the band's top, not a line of it: a toast (an error) shows over what is there; a notice
                makes way for it, and for the raise panel, the reaction tray and the help, which need the band then. */}
            {(toast || notice || outcome) && (
              // (Laid over the band, it has none of its padding: in the short screen's column it keeps that column's.)
              <div className={cx('pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col items-center gap-1 pt-1 sm:items-end', short ? 'pl-2 pr-[max(0.5rem,env(safe-area-inset-right))]' : 'px-2 sm:px-6')}>
                {outcome && !toast && <OutcomeNote outcome={outcome} names={seatNames} amounts={amt} className={STEP_ASIDE} />}
                {toast && (
                  <div className="max-w-md rounded-lg border border-danger/40 bg-ink-950/95 px-3 py-1 text-xs text-[#f3b0b2] shadow-lg sm:py-2 sm:text-sm" role="alert">
                    {toast}
                  </div>
                )}
                {notice && (
                  <div className={cx('max-w-md rounded-lg border border-gold-500/35 bg-ink-950/95 px-3 py-1 text-xs text-gold-300 shadow-lg sm:py-2 sm:text-sm', toast ? 'sr-only' : STEP_ASIDE)} role="status" data-testid="table-notice">
                    {notice}
                  </div>
                )}
              </div>
            )}
            {short && s && (
              // Kept while empty (out of the column's flow, so it takes no gap), so a screen reader hears it as it changes.
              <div className={cx('pointer-events-none rounded-xl text-center text-ink-200', tableStatus.status || tableStatus.sidePots ? 'bg-black/45 px-2 py-1' : 'sr-only')} data-testid="table-status" aria-live="polite">
                {tableStatus.status ? (
                  <StatusText status={tableStatus.status} counting={tableStatus.counting} />
                ) : tableStatus.sidePots ? (
                  <span className="block text-[10px] leading-3" data-testid="side-pots">
                    {tableStatus.sidePots}
                  </span>
                ) : null}
              </div>
            )}
              {tn && (
              <Suspense fallback={null}>
                <TournamentResult tn={tn} />
              </Suspense>
            )}
            {s && short && !prefs.beginner && prefs.showHand && hand && seated && (
              // A line of the column, short (else it is under the board): it steps aside while the raise panel is open, the
              // column having no line to spare then.
              <CurrentHandPill s={s} compact className="group-has-[[data-raise-open]]/stack:hidden" />
            )}
            {s && ((prefs.beginner && hand) || tip) && (
              // A beginner's notes and the coach's tip, one part of the band: what the time bank and the action bar leave
              // it, so they never push the bar out of the band. What its room does not hold steps down to the "?" and its
              // guide (notesFit), which is a panel over the page; it scrolls only past the last step.
              <div
                ref={setNotesBox}
                className={cx('flex min-h-0 w-full flex-1 flex-col justify-end-safe gap-[inherit] overflow-y-auto', short ? 'items-stretch *:w-full! *:max-w-none!' : 'items-center sm:items-end')}
                data-testid="dock-notes"
              >
                {prefs.beginner && hand && notesFit < 3 && (
                  <div className="flex flex-col items-center gap-1.5 sm:items-end">
                    {notesFit < 2 && <StageNote s={s} className="group-has-[[data-raise-open]]/stack:hidden" />}
                    {seated && prefs.showHand && (notesFit === 0 ? <CurrentHandPill s={s} /> : <CurrentHandPill s={s} compact wrap />)}
                  </div>
                )}
                {tip && (
                  <div className="pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-xl border border-info/40 bg-ink-900 p-2.5 text-xs text-ivory sm:w-[26rem]" role="status" data-testid="coach-tip">
                    <span className="mt-0.5 shrink-0 rounded-full bg-info/25 px-1.5 text-[10px] font-bold text-[#a9c8ee]">{t('coach.title')}</span>
                    <span className="min-w-0 flex-1">
                      {tip.key === 'coach.call'
                        ? t('coach.call', { amount: amt.fmt(tip.amount), pot: amt.fmt(tip.pot) })
                        : tip.key === 'coach.strong'
                          ? t('coach.strong', { hand: t(`hand.${tip.rankClass}` as MsgKey) })
                          : t(tip.key)}
                      <span className="mt-0.5 block text-[10px] text-ink-400">{t('coach.remaining', { n: COACH_HANDS - academy.coach.hands })}</span>
                    </span>
                    <button className="jc-tap shrink-0 rounded px-1.5 py-1 text-[10px] text-ink-300 hover:text-ivory" onClick={() => me && updateProgress(me.id, (p) => ({ ...p, coach: { ...p.coach, off: true } }))} data-testid="coach-off">
                      {t('coach.off')}
                    </button>
                  </div>
                )}
                {prefs.beginner && hand && (myTurn || notesFit >= 3) && (
                  <ActionHelp s={s} merged={notesFit >= 3} showHand={seated && prefs.showHand} area={colRef} sides={short ? ['left', 'top'] : ['top', 'bottom']} className="group-has-[[data-raise-open]]/stack:hidden" />
                )}
              </div>
            )}
            {s && myTurn && (
              <>
                {short ? (
                  <>
                    {/* The column: the label rides in the time bank's pill, so the raise panel still fits a 360px-high screen. */}
                    <TimeBankButton s={s} onUse={addBankTime} locked={!sock.synced} column turn={<TurnBanner deadline={hand!.deadline} compact />} fallback={<TurnBanner deadline={hand!.deadline} />} />
                    <ActionBar state={s} onAct={onAct} busy={sock.acting || !sock.synced} amounts={amt} column />
                  </>
                ) : (
                  // The label is in my seat. A phone stacks the time bank over the bar, the help open too (a beginner's band
                  // holds both), and puts it in the presets' line while the raise panel is open (ActionBar's `bank`); wider,
                  // it is beside the bar.
                  <div className="pointer-events-none flex w-full shrink-0 flex-col items-center gap-1.5 sm:w-auto sm:flex-row sm:items-end sm:justify-end sm:gap-2">
                    <ActionBar state={s} onAct={onAct} busy={sock.acting || !sock.synced} amounts={amt} column={false} bank={(chip) =>
                        // A phone's line over the bar holds the reaction button too, at its left (a neighbour's seat stands
                        // at the table's lower corner there), and the tray over that line while open; with the raise panel
                        // open the line is the panel's and both wait.
                        chip || !phone || !seated || !reactOn ? (
                          <TimeBankButton s={s} onUse={addBankTime} locked={!sock.synced} chip={chip} />
                        ) : (
                          <div className="pointer-events-none relative flex min-h-11 w-full items-center justify-center" data-testid="react-turn">
                            <TimeBankButton s={s} onUse={addBankTime} locked={!sock.synced} />
                            <span className="absolute left-0 top-1/2 flex -translate-y-1/2">
                              <ReactionButton tray={reactTray} solid />
                            </span>
                            {reactTray.open && (
                              <div className="absolute inset-x-0 bottom-0 z-10 flex">
                                <ReactionTray state={reactTray} sender={reactSender} column={false} row />
                              </div>
                            )}
                          </div>
                        )
                      }
                    />
                  </div>
                )}
              </>
            )}
            {/* Leaving, my next turn is a fold (the room plays it whatever was picked), so nothing is offered for it; the
                reaction tray takes its line while open. */}
            {s && !myTurn && seated && !s.you.leaving && !reactTray.open && <PreActions s={s} onPick={sock.preAct} column={short} locked={!sock.synced} />}
            {/* A line of its own right above its button, in the band kept for it: it covers nothing and moves nothing. */}
            {s && reactTray.open && !myTurn && <ReactionTray state={reactTray} sender={reactSender} column={short} />}
            {s && !myTurn && (
              <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-xl border border-white/10 bg-ink-900 px-3 py-2 text-sm sm:self-end">
                {/* Rabbit hunting: its button and its cards are on the board's empty places (TableScene); here, what came
                    of it. */}
                {huntHere?.phase === 'error' && (
                  <span className="text-center text-xs text-[#f3b0b2]" role="status" data-testid="rabbit-failed">
                    {t('table.rabbitFailed')}
                  </span>
                )}
                {huntHere?.phase === 'expired' && (
                  <span className="inline-flex items-center gap-1.5 text-center text-xs text-ink-300" role="status" data-testid="rabbit-expired">
                    <RabbitIcon className="size-4" />
                    {t('table.rabbitExpired')}
                  </span>
                )}
                {sock.rabbit && (
                  <span className="inline-flex flex-wrap items-center justify-center gap-x-1.5 text-center text-xs text-gold-300" role="status" data-testid="rabbit-note">
                    <RabbitIcon className="size-4" />
                    <span className="font-bold">{t('table.rabbitResult')}</span>
                    <span>{t('table.rabbitNote')}</span>
                  </span>
                )}
                {arrival && (
                  // Why the seat or the waitlist I came for is not there, and what next, as the status line's first so the
                  // table above keeps its size; the waitlist button, when that is next, is the line's own (below).
                  <div className="flex basis-full flex-col gap-2 text-gold-300 sm:items-center" role="status" data-testid="arrival-note" data-kind={arrival}>
                    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-center">
                      <span>{t(ARRIVAL_TEXT[arrival])}</span>
                      <span className="flex flex-wrap items-center justify-center gap-2">
                        {arrival === 'full' && !tn && (
                          <Button size="sm" className="min-h-10" loading={quickPlay.busy} disabled={!!s.maintenance?.active} onClick={() => quickPlay.run(ANY, [id])} data-testid="arrival-another">
                            {t('quick.another')}
                          </Button>
                        )}
                        {arrival !== 'seated' && arrival !== 'waiting' && (
                          <Link to={lobbyHref()} className="jc-tap inline-flex min-h-10 items-center rounded-lg px-2 text-xs font-semibold text-gold-300 underline underline-offset-2" data-testid="arrival-lobby">
                            {t('nav.lobby')}
                          </Link>
                        )}
                        <Button size="sm" variant="outline" className="min-h-10" onClick={() => setArrived(null)} data-testid="arrival-ok">
                          {t('common.confirm')}
                        </Button>
                      </span>
                    </div>
                    {arrival === 'full' && quickPlay.miss && <QuickMissNote miss={quickPlay.miss} filtered={false} />}
                  </div>
                )}
                {nextOffer && (
                  // A quick-play seat gone on arrival, or I just stood up here: where next (another table, this one, the
                  // lobby), the status line's first, so the table above keeps its size.
                  <div className="flex basis-full flex-col gap-2 text-gold-300 sm:items-center" role="status" data-testid={leftHere ? 'left-next' : 'quick-missed'}>
                    {quickPlay.miss ? (
                      <>
                        <QuickMissNote miss={quickPlay.miss} filtered={false} />
                        <Link to={lobbyHref()} className="self-start text-xs font-semibold text-gold-300 underline underline-offset-2 sm:self-center">
                          {t('nav.lobby')}
                        </Link>
                      </>
                    ) : (
                      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-center">
                        {leftHere ? (
                          <span>
                            {/* A phone's band has no line to spare for it under the notice saying I stood up (its six
                                seconds): the notice says more, and a screen reader still hears this. */}
                            <span className={cx(notice && 'max-sm:sr-only')}>{t('table.leftNext')}</span>{' '}
                            {!tn && (
                              <span className="whitespace-nowrap text-xs text-ink-200" data-testid="wallet">
                                {t('table.wallet')} <span className="font-mono">{formatChips(me?.balance ?? 0)}</span>
                              </span>
                            )}
                          </span>
                        ) : (
                          <span>{t('quick.missed')}</span>
                        )}
                        {/* Each a finger's height (40 px) on a phone too. */}
                        <span className="flex flex-wrap items-center justify-center gap-2">
                          {!tn && (
                            <Button size="sm" className="min-h-10" loading={quickPlay.busy} disabled={!!s.maintenance?.active} onClick={() => quickPlay.run(quick?.filters ?? ANY, [...new Set([...(quick?.tried ?? []), id])])} data-testid="quick-another">
                              {t('quick.another')}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            className="min-h-10"
                            onClick={() => {
                              setQuickMissed(false);
                              setLeftHere(false);
                            }}
                            data-testid="stay-here"
                          >
                            {s.table.allowSpectators === false ? t('quick.stayHere') : t('quick.stay')}
                          </Button>
                          {leftHere && (
                            <Link to={lobbyHref()} className="jc-tap inline-flex min-h-10 items-center rounded-lg px-2 text-xs font-semibold text-gold-300 underline underline-offset-2" data-testid="left-lobby">
                              {t('nav.lobby')}
                            </Link>
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {s.you.leaving && (
                  // Still seated, leaving: still in the hand (folded at my turn), all in (once it is settled), or my
                  // stack's way back to the wallet failed and the room tries again.
                  <span className="text-gold-300" data-testid="leaving-note">
                    {t(
                      liveHand
                        ? myState === 'active'
                          ? 'table.leavingAtTurn'
                          : myState === 'allin'
                            ? 'table.leavingAllIn'
                            : 'table.leavingRetry'
                        : hand
                          ? 'table.leavingAfterHand'
                          : 'table.leavingRetry',
                    )}
                  </span>
                )}
                {/* Where next says it already, unless I am waiting for a seat. */}
                {!seated && (!nextOffer || s.you.inWaitlist) && (
                  <span className="text-ink-300" data-testid="viewer-status">
                    {s.you.inWaitlist && me && s.waitlist.includes(me.nickname)
                      ? t('table.waitingN', { n: s.waitlist.indexOf(me.nickname) + 1 })
                      : s.table.allowSpectators && !s.you.inWaitlist
                        ? t('table.spectating')
                        : null}
                    {!s.table.allowSpectators && <span className="block text-xs text-ink-400">{t('table.noSpectate')}</span>}
                  </span>
                )}
                {!seated && s.reservation && <span className="text-gold-300">{t('table.reserved', { name: s.reservation.nickname })}</span>}
                {!tn && !seated && !s.you.canSit && !s.you.needsCode && !s.maintenance?.active && (!s.seats.some(isFree) || seatHeld(s, true)) && (
                  <Button size="sm" variant="outline" disabled={!sock.synced} onClick={() => sock.send({ t: 'waitlist', join: !s.you.inWaitlist })}>
                    {s.you.inWaitlist ? t('table.leaveWaitlist') : t('table.joinWaitlist')} ({s.waitlist.length})
                  </Button>
                )}
                {!seated && s.you.needsCode && (
                  <>
                    <span className="text-ink-400">{t('table.privateSeatLocked')}</span>
                    <Button size="sm" variant="outline" onClick={() => setCodeOpen(true)} data-testid="enter-code">
                      {t('table.enterCode')}
                    </Button>
                  </>
                )}
                {seated && tn && s.you.sittingOut && <span className="max-w-xs text-xs text-gold-300" data-testid="tn-away">{t('tn.awayHint')}</span>}
                {seated && !tn && (
                  // The wallet, not the stack at the table (that is on my seat): one line, shortened on a phone, whole in its
                  // title and for a screen reader.
                  <span className="whitespace-nowrap text-xs text-ink-300" title={t('table.walletTitle', { amount: formatChips(me?.balance ?? 0) })} data-testid="wallet">
                    <span className="sr-only">{t('table.walletTitle', { amount: formatChips(me?.balance ?? 0) })}</span>
                    <span aria-hidden>
                      {t('table.walletShort')} <span className="font-mono text-ink-200">{formatChips(me?.balance ?? 0, short || narrow)}</span>
                    </span>
                  </span>
                )}
                {seated && !tn && s.you.topUpQueued !== null && (
                  <span className="flex items-center gap-1 rounded-full border border-gold-500/35 bg-gold-500/10 py-0.5 pl-2.5 pr-1 text-xs text-gold-300" data-testid="topup-queued">
                    {t('topup.queued', { amount: amt.exact(s.you.topUpQueued) })}
                    <button type="button" className="jc-tap grid size-6 place-items-center rounded-full hover:bg-gold-500/20 disabled:opacity-60" disabled={!sock.synced} onClick={() => sock.send({ t: 'cancelTopUp' })} aria-label={t('topup.cancel')} data-testid="topup-cancel">
                      <XIcon className="size-3.5" />
                    </button>
                  </span>
                )}
                {seated && !tn && autoPolicy && (
                  <span className="rounded-full border border-white/10 px-2.5 py-0.5 font-mono text-xs text-ink-200" data-testid={autoPolicy.mode === 'rebuy' ? 'rebuy-badge' : 'autotop-badge'}>
                    {t(autoPolicy.mode === 'rebuy' ? 'rebuy.badge' : 'autotop.badge', { spent: amt.fmt(autoPolicy.spent), cap: amt.fmt(autoPolicy.cap) })}
                  </span>
                )}
                {seated && !tn && !s.you.leaving && s.status !== 'closing' && (
                  <Button size="sm" variant="outline" disabled={!sock.synced} onClick={() => setTopUpOpen(true)} data-testid="topup-open">
                    {t('topup.open')}
                  </Button>
                )}
                {/* A finger's size, reaching into the line's padding so the line is no taller for it. */}
                {seated && reactOn && (
                  <span className="-my-1.5 flex">
                    <ReactionButton tray={reactTray} />
                  </span>
                )}
              </div>
            )}
          </div>
          {/* My turn: the action bar has the band, so the reaction button (the one of the status line, never a second)
              and its tray stand at the table's lower left, above the band: over no action control, the timer or my cards.
              (A phone held upright has a seat there: the line over its bar holds them, see the bar's `bank`; on its side,
              the header does.) */}
          {s && myTurn && seated && reactOn && !short && !phone && (
            <div
              className="pointer-events-none absolute bottom-[calc(var(--dock)+var(--dock-b)+0.25rem)] left-2 z-40 flex flex-col items-start gap-1 sm:left-6"
              data-testid="react-turn"
            >
              {reactTray.open && <ReactionTray state={reactTray} sender={reactSender} column={false} side />}
              <ReactionButton tray={reactTray} solid />
            </div>
          )}
        </div>

        {/* chat sidebar (desktop) / drawer (mobile) */}
        <aside
          data-allow-zoom
          data-no-shortcuts
          className={cx(
            'jc-tap z-50 flex w-full flex-col border-l border-line bg-ink-950 p-3 lg:static lg:flex lg:w-80',
            chatOpen ? 'fixed inset-x-0 bottom-0 top-[calc(3.5rem+env(safe-area-inset-top))]' : 'hidden',
          )}
        >
          {chatOpen && myTurn && (
            <button className="jc-pulse-gold mb-2 rounded-xl border border-gold-400/60 bg-gold-500/20 px-3 py-2.5 text-sm font-bold text-gold-300 lg:hidden" onClick={() => setChatOpen(false)} data-testid="chat-your-turn">
              {t('table.yourTurn')} · {t('table.backToTable')} <ArrowDownIcon className="inline size-4 align-[-3px]" />
            </button>
          )}
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-xs font-bold tracking-[0.08em] text-gold-300">{t('table.chat')}</h2>
            <button className="grid size-10 place-items-center text-ink-300 lg:hidden" onClick={() => setChatOpen(false)} aria-label={t('common.close')}>
              <XIcon className="size-5" />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <ChatPanel
              chat={sock.chat}
              onSend={(text) => sock.send({ t: 'chat', text })}
              locked={!sock.synced}
              canChat={canChat}
              myId={me?.id}
              hidden={hiddenChat}
              onPick={(m) => {
                // A seated author shows their role and VIP color now; otherwise the ones the line was posted with.
                const seat = s?.seats.find((x) => x.userId === m.userId);
                const role = seat ? seat.role : m.role;
                const vip = seat ? seat.vip : m.vip;
                setPicked({ id: m.userId, nickname: m.nickname, avatarUrl: seat?.avatarUrl ?? null, ...(role ? { role } : {}), ...(vip ? { vip } : {}) });
              }}
            />
          </div>
          {s && (
            <div className="mt-3 border-t border-white/5 pt-3 text-xs text-ink-400">
              {s.spectatorCount > 0 && <div>{t('lobby.spectators', { n: s.spectatorCount })}</div>}
              {s.waitlist.length > 0 && <div>{t('lobby.waitlist', { n: s.waitlist.length })}</div>}
              <Link to="/me/hands" {...away} className="jc-tap mt-1 inline-block py-1 text-gold-300 hover:underline" data-testid="table-history">
                {t('table.history')} →
              </Link>
            </div>
          )}
        </aside>
      </div>

      {s && (
        <BuyInModal
          open={buySeat !== null}
          onClose={() => setBuySeat(null)}
          state={s as TableView}
          seatIndex={buySeat}
          wallet={me?.balance ?? 0}
          onConfirm={sit}
          busy={buyBusy}
          error={buyErr}
        />
      )}
      {s && seated && !tn && (
        <TopUpModal
          open={topUpOpen}
          onClose={() => setTopUpOpen(false)}
          state={s}
          wallet={me?.balance ?? 0}
          request={sock.request}
          onCancelQueued={() => sock.send({ t: 'cancelTopUp' })}
          locked={!sock.synced}
          onDone={() => void refresh()}
        />
      )}
      <JoinCodeModal table={codeOpen ? { id, name: s?.table.name ?? t('lobby.private') } : null} then={codeThen} onClose={() => setCodeOpen(false)} onGranted={onCodeGranted} />
      <SettingsModal
        open={settings}
        onClose={() => setSettings(false)}
        top={
          s && s.status !== 'closed' ? (
            <LinkShare
              data={{ title: s.table.name, text: t('share.tableText', { name: s.table.name }), url: siteUrl(`/table/${encodeURIComponent(s.table.id)}${locale === 'en' ? '?lang=en' : ''}`) }}
              label={t('share.table')}
              hint={s.table.isPrivate ? t('room.inviteHint') : undefined}
              testId="table-invite"
            />
          ) : undefined
        }
      />
      {s && isHost && <HostRoomModal open={hosting} onClose={() => setHosting(false)} table={s.table} />}
      {social.current && (
        <Suspense fallback={null}>
          {/* The 1:1 chat opens in a new tab so the game connection stays. */}
          <PlayerCard
            user={picked}
            onClose={() => setPicked(null)}
            newTab
            chatMute
            hud={hudScope}
            onReport={() => {
              if (picked) setReporting({ type: 'player', id: picked.id, tableId: id, label: picked.nickname });
              setPicked(null);
            }}
          />
          <BotCard seat={pickedBot} onClose={() => setPickedBot(null)} hud={hudScope} />
          <ReportModal subject={reporting} onClose={() => setReporting(null)} />
        </Suspense>
      )}
      <Modal open={chart} onClose={() => setChart(false)} title={t('table.handChart')}>
        <Suspense fallback={<div className="h-40" />}>
          <HandRankingChart compact />
        </Suspense>
        <Link to="/academy/hands" {...away} className="jc-tap mt-3 inline-block py-1 text-sm text-gold-300 hover:underline" data-testid="chart-academy">
          {t('table.toAcademy')} →
        </Link>
      </Modal>
    </div>
  );
}
