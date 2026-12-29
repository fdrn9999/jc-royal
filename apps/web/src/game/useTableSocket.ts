import type { ActionType, AutoBuyRequest, Card, ChatMessage, ClientMessage, ErrorCode, LobbyTableDto, NoticeCode, PreActionKind, ReactionId, ServerMessage, TableCue, TableView } from '@jc/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { keepSeats } from './keepSeats';
import { endingOf, Heartbeat, Outbox, patienceLeft, type Outgoing } from './link';
import { preActionSpot } from './preAction';
import { answerHunt, failHunt, huntAt, huntOverdue, huntSeen, huntShownUntil, huntWhere, pressHunt, refuseHunt, type RabbitHunt } from './rabbitHunt';
import { addBubble, CHAT_BUBBLE_MS, dropBubble, type ChatBubble } from './chatBubbles';
import { REACTION_SHOW_MS, type SeatReaction } from './Reactions';

const NO_IDS: ReadonlySet<string> = new Set();
import { RESTORED_MS, recoveryOf, type Recovery } from './recovery';
import { RequestError, rid } from './request';

/**
 * `locked`: a private table that needs the join code first (the room closed the socket with 4003). `missing`: there is no
 * such table.
 */
export type ConnStatus = 'connecting' | 'open' | 'reconnecting' | 'replaced' | 'closed' | 'missing' | 'unauthorized' | 'locked' | 'kicked';

export interface CueEvent {
  id: number;
  cue: TableCue;
  /** Snapshot the cue belongs to (positions are resolved against it). */
  state: TableView;
}

export interface TableSocketApi {
  status: ConnStatus;
  state: TableView | null;
  chat: ChatMessage[];
  /** Live chat lines showing as speech bubbles now: the latest per player, each for CHAT_BUBBLE_MS (chatBubbles.ts). */
  bubbles: ChatBubble[];
  cues: CueEvent[];
  consumeCues: (upToId: number) => void;
  /** Quick reactions showing now: the latest per seat, each for REACTION_SHOW_MS. */
  reactions: SeatReaction[];
  lastError: { code: ErrorCode; message: string; at: number } | null;
  /** Latest top-up / automatic rebuy or top-up outcome the room reported to this player. */
  lastNotice: { code: NoticeCode; amount?: number; at: number } | null;
  /**
   * Sends a command and resolves on its ack. A connection lost on the way is replaced and the command sent again with
   * the same id, which the server applies once. Rejects with `not_connected` when there is no connection (it was not
   * sent), and with `internal` without an answer within the deadline: pass the same `reqId` to retry such a request.
   */
  request: (
    msg:
      | { t: 'sit'; seatIndex: number; buyIn: number; autoBuy?: AutoBuyRequest }
      | { t: 'leave' }
      | { t: 'topUp'; amount: number }
      | { t: 'autoRebuy'; on: boolean; amount?: number; cap?: number; consent?: true }
      | { t: 'autoBuy'; policy: AutoBuyRequest }
      | { t: 'timeBank'; handId: string; seq: number; seen: number },
    reqId?: string,
  ) => Promise<void>;
  /**
   * Like request, without a result: a refusal shows in `lastError`. A reaction goes once, as is: one that missed its
   * moment is not worth sending again after a reconnect. False: there is no connection, and nothing was sent or kept.
   */
  send: (
    msg:
      | { t: 'sitOut' }
      | { t: 'sitIn' }
      | { t: 'waitlist'; join: boolean }
      | { t: 'chat'; text: string }
      | { t: 'sync' }
      | { t: 'cancelTopUp' }
      // Only to a room from an older game worker (olderRooms.ts); current rooms acknowledge it and change nothing.
      | { t: 'muck'; on: boolean }
      // One card at a time, which every room understands ("both" goes as two).
      | { t: 'show'; card: 0 | 1 }
      | { t: 'react'; reaction: ReactionId },
  ) => boolean;
  act: (type: ActionType, amount?: number) => boolean;
  /**
   * Chooses (or with null clears) a pre-action for this street, against the hand, street and amount to call shown now.
   * The room keeps it only if those still hold when it arrives; `you.preAction` in the next state says what it kept.
   * False: not sent, the view is not the room's yet (`synced`).
   */
  preAct: (kind: PreActionKind | null) => boolean;
  /** True while an action is in flight (until the next state arrives). */
  acting: boolean;
  /**
   * Rabbit hunting: the cards that would have come in the hand shown now (settled before the river), once I asked for
   * them and the room answered; null otherwise. For my eyes only: an answer about another hand is never on this board.
   */
  rabbit: readonly Card[] | null;
  /**
   * My rabbit hunt, from the press to its end (game/rabbitHunt.ts), or null: never past its hand, my seat, or the
   * connection it was asked on.
   */
  rabbitHunt: RabbitHunt | null;
  /**
   * Asks the room for them (offered while `you.canRabbit`), or asks again after a failure. Pressed twice, sent once.
   */
  hunt: () => void;
  /** Skip the backoff wait, or an attempt that hangs, and reconnect now (no-op while connected). */
  reconnect: () => void;
  /**
   * The current connection delivered the room's state. Until then the view is the one from before (a drop, a restart of
   * the room) and actions on it are not sent: `act` and `preAct` refuse, and the table shows its buttons busy.
   */
  synced: boolean;
  /** The step of a recovery to show (game/recovery.ts), or null. */
  recovery: Recovery | null;
  /** Open a fresh connection even while connected: after a join code ticket, which only a new connection carries. */
  reopen: () => void;
}

export { RequestError, rid };

/** What the hook keeps with a command until its answer. */
interface Waiting {
  /** request()'s promise. */
  resolve?: () => void;
  reject?: (e: RequestError) => void;
  /** An action: the hand and seq it was taken on. */
  turn?: string;
  /** A rabbit hunt: what became of it is said where it was asked (game/rabbitHunt.ts), not as a toast. */
  rabbit?: boolean;
}

/** Refusals of a command sent again that only mean its first copy did the work, or its moment passed. */
const RESENT_OK = new Set<ErrorCode>(['stale_version', 'conflict', 'duplicate', 'not_your_turn']);
/** Exactly the text the room answers without waking up (its WebSocket auto-response). */
const PING = '{"t":"ping"}';
const SYNC = '{"t":"sync"}';
const TICK_MS = 2_000;

/**
 * Connection to a table room. Server state is authoritative: the hook only
 * stores the latest TableView and queues the cues for animations/sounds.
 */
export function useTableSocket(tableId: string): TableSocketApi {
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [state, setState] = useState<TableView | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [cues, setCues] = useState<CueEvent[]>([]);
  const [reactions, setReactions] = useState<SeatReaction[]>([]);
  const reactionSeq = useRef(0);
  const [bubbles, setBubbles] = useState<ChatBubble[]>([]);
  const bubbleSeen = useRef(new Set<string>());
  const bubbleTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [lastError, setLastError] = useState<TableSocketApi['lastError']>(null);
  const [lastNotice, setLastNotice] = useState<TableSocketApi['lastNotice']>(null);
  const [acting, setActing] = useState(false);
  const [rabbitHunt, setRabbitHunt] = useState<RabbitHunt | null>(null);
  /** The same, for the handlers: every step is taken from the latest. */
  const huntRef = useRef<RabbitHunt | null>(null);
  const setHunt = useCallback((h: RabbitHunt | null) => {
    if (h === huntRef.current) return;
    huntRef.current = h;
    setRabbitHunt(h);
  }, []);
  const [synced, setSynced] = useState(false);
  const syncedRef = useRef(false);
  const [failures, setFailures] = useState(0);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const [back, setBack] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  /** Commands waiting for their answer (see link.ts). */
  const [box] = useState(() => new Outbox<ClientMessage, Waiting>());
  const [beat] = useState(() => new Heartbeat());
  /**
   * The rabbit hunts asked on the current connection whose answer has not come. Kept past the outbox's deadline (its
   * sweep gives a request up, the room may still answer it), so whatever the room says about one is never a toast.
   */
  const [rabbitAsks] = useState(() => new Set<string>());
  const stateRef = useRef<TableView | null>(null);
  /** Hand and seq of the action in flight: one action per betting turn until the server answers. */
  const sentFor = useRef<string | null>(null);
  const cueSeq = useRef(0);
  /** The last cue the table has played (consumeCues). */
  const played = useRef(0);
  const stop = useRef(false);
  const kick = useRef<() => void>(() => {});
  const fresh = useRef<() => void>(() => {});

  useEffect(() => {
    stop.current = false;
    let attempt = 0;
    /** When the latest attempt began. */
    let since = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let backTimer: ReturnType<typeof setTimeout> | undefined;
    const sync = (v: boolean) => {
      syncedRef.current = v;
      setSynced(v);
    };
    /** Gives up on the current connection without waiting for the browser to notice it is gone. */
    let drop = () => {};

    /** The connection ended for good: nothing waiting will be answered. */
    const failAll = () => {
      for (const o of box.drain()) {
        o.h.reject?.(new RequestError('internal', 'connection closed'));
        if (o.h.rabbit) setHunt(failHunt(huntRef.current, o.id, Date.now()));
      }
      sentFor.current = null;
      setActing(false);
    };

    /**
     * The last view goes, and its cues with it: played ones stay queued until the next batch, and the table drawn for a
     * later view (reopened with a join code) starts counting cues from none, so it would play them again.
     */
    const dropView = () => {
      stateRef.current = null;
      setState(null);
      setCues([]);
    };

    /** No answer in time: a request fails; anything else gives up quietly (the caller then fetches the state). */
    const expire = (o: Outgoing<ClientMessage, Waiting>) => {
      o.h.reject?.(new RequestError('internal', 'no answer'));
      if (o.h.rabbit) setHunt(failHunt(huntRef.current, o.id, Date.now()));
      if (o.h.turn && sentFor.current === o.h.turn) {
        sentFor.current = null;
        setActing(false);
      }
    };

    /**
     * A new connection starts with no rabbit hunt: what one showed goes, and its request is not sent again (whatever
     * the room still answers for it went to the connection that asked).
     */
    const forgetHunt = () => {
      for (const o of box.values()) if (o.h.rabbit) box.take(o.id);
      rabbitAsks.clear();
      setHunt(null);
    };

    const asking = new AbortController();
    /**
     * Whether a refused handshake is the end (endingOf): only then is the table asked, beside the next attempt, never
     * while a connection works.
     */
    const askWhy = async () => {
      const end = await api<LobbyTableDto>(`/api/tables/${encodeURIComponent(tableId)}`, { signal: asking.signal }).then(
        (table) => endingOf(200, table),
        (e) => (e instanceof ApiError ? endingOf(e.status, null) : null),
      );
      if (!end || asking.signal.aborted || stop.current || wsRef.current?.readyState === WebSocket.OPEN) return;
      stop.current = true;
      clearTimeout(timer);
      failAll();
      // Detached as in `fresh`: the attempt under way has nothing more to say.
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
      setStatus(end);
    };

    /** `retry`: the previous connection was lost; the room counts these for the admin dashboard (`?r=1`). */
    const connect = (retry = false) => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      // A private table's join code is never in this URL: the api checks the ticket cookie set by /access.
      const url = `${proto}://${location.host}/ws/tables/${encodeURIComponent(tableId)}${retry ? '?r=1' : ''}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;
      since = Date.now();
      let opened = false;
      sync(false);
      ws.onopen = () => {
        opened = true;
        attempt = 0;
        setFailures(0);
        setStatus('open');
        const now = Date.now();
        beat.reset(now);
        forgetHunt();
        // Commands the last connection lost the answers to, with the ids they had: the room applies each once.
        for (const o of box.resend(now)) ws.send(JSON.stringify(o.msg));
      };
      ws.onmessage = (ev) => {
        if (wsRef.current !== ws) return; // superseded by reopen
        beat.received(Date.now());
        let m: ServerMessage;
        try {
          m = JSON.parse(String(ev.data)) as ServerMessage;
        } catch {
          return;
        }
        switch (m.t) {
          case 'state': {
            const prev = stateRef.current;
            const first = !syncedRef.current;
            // Ignore out-of-order snapshots (version is monotonic per room). The first of a connection is the room as it
            // is now, whatever was shown before: it is taken, and actions are sent again from it.
            if (prev && m.state.version < prev.version && !first) return;
            if (first) {
              sync(true);
              if (prev && retry) {
                setBack(true);
                clearTimeout(backTimer);
                backTimer = setTimeout(() => setBack(false), RESTORED_MS);
              }
            }
            const view = keepSeats(prev, m.state);
            stateRef.current = view;
            setState(view);
            // A rabbit hunt belongs to the hand it was asked for and the seat it was asked from: with the next deal, a
            // move, standing up or leaving, nothing of it stays. (Its request still on its way stays in `rabbitAsks`:
            // what comes back for it is taken there and finds no hunt, instead of being a toast.)
            setHunt(huntWhere(huntAt(huntRef.current, m.state.hand?.id ?? null), tableId, m.state.you.seatIndex));
            // An action whose turn has passed was applied or overtaken: either way nothing is waiting for it. (One sent
            // again keeps its place until its answer: a refusal of that copy is no news, see RESENT_OK.)
            const turn = m.state.hand ? `${m.state.hand.id}:${m.state.hand.seq}` : null;
            for (const o of box.values()) if (o.h.turn && o.h.turn !== turn && o.sends === 1) box.take(o.id);
            // The same turn again (a seat went offline, the waitlist moved) does not answer the action on its way.
            if (!box.values().some((o) => o.h.turn === turn)) sentFor.current = null;
            setActing(sentFor.current !== null && sentFor.current === turn);
            // A state of the version already shown carries cues already played (a settled hand sent again): the table
            // takes the state, the cues are not played twice.
            if (m.cues.length && !(prev && m.state.version <= prev.version)) {
              const evs = m.cues.map((cue) => ({ id: ++cueSeq.current, cue, state: view }));
              setCues((q) => [...q.filter((c) => c.id > played.current), ...evs].slice(-60));
            }
            return;
          }
          case 'chatHistory':
            setChat(m.messages);
            return;
          case 'chat': {
            setChat((c) => [...c, m.message].slice(-100));
            // The same line as a bubble by its sender's seat, for a moment (none on a page in the background, which
            // would only show them all at once on return; none for a line delivered twice).
            const line = m.message;
            if (document.hidden || bubbleSeen.current.has(line.id)) return;
            bubbleSeen.current.add(line.id);
            if (bubbleSeen.current.size > 200) bubbleSeen.current = new Set([...bubbleSeen.current].slice(-100));
            setBubbles((q) => addBubble(q, line, NO_IDS));
            bubbleTimers.current.set(
              line.id,
              setTimeout(() => {
                bubbleTimers.current.delete(line.id);
                setBubbles((q) => dropBubble(q, line.id));
              }, CHAT_BUBBLE_MS),
            );
            return;
          }
          case 'react': {
            // A page in the background would only queue them up to play all at once on return.
            if (document.hidden) return;
            const r: SeatReaction = { id: ++reactionSeq.current, seatIndex: m.seatIndex, userId: m.userId, reaction: m.reaction };
            setReactions((q) => [...q.filter((x) => x.seatIndex !== r.seatIndex), r]);
            setTimeout(() => setReactions((q) => q.filter((x) => x.id !== r.id)), REACTION_SHOW_MS);
            return;
          }
          case 'ack':
            box.take(m.reqId)?.h.resolve?.();
            return;
          case 'rabbit': {
            box.take(m.reqId);
            rabbitAsks.delete(m.reqId);
            // Taken for the hand it was asked about only, while that hand is on the table (rabbitHunt.ts).
            // (A request of the same hunt still on its way, asked again after this one seemed lost, stays in
            // `rabbitAsks`: what comes back for it is taken there and changes nothing, instead of being a toast.)
            setHunt(answerHunt(huntRef.current, m, Date.now()));
            return;
          }
          case 'error': {
            const o = m.reqId ? box.take(m.reqId) : undefined;
            // A rabbit hunt asked on this connection, still waited for or already given up (the outbox's deadline, the
            // next deal): its refusal is said on the hunt, if it is still the one asking, and nowhere else.
            const rabbit = !!m.reqId && rabbitAsks.delete(m.reqId);
            // The refusal of another command is not the answer to the action on its way.
            if (!m.reqId || (o?.h.turn && o.h.turn === sentFor.current)) {
              sentFor.current = null;
              setActing(false);
            }
            if (!m.reqId && (m.code === 'suspended' || m.code === 'disconnected')) {
              // An admin ended this connection (the close, 4004, follows): the page says so instead of a toast, and
              // the last view goes (it showed my turn and its buttons, which the room no longer takes).
              stop.current = true;
              dropView();
              setStatus('kicked');
              return;
            }
            if (o?.h.reject) o.h.reject(new RequestError(m.code, m.message));
            else if (rabbit) setHunt(refuseHunt(huntRef.current, m.reqId!, m.code, Date.now()));
            else if (!(o && o.sends > 1 && RESENT_OK.has(m.code)) && m.code !== 'join_code_required') {
              // (For a missing join code the page asks for it instead: `locked` or `you.needsCode`.)
              setLastError({ code: m.code, message: m.message, at: Date.now() });
            }
            if (m.code === 'stale_version') ws.send(SYNC);
            // The table closed for good (the close, 4002, follows). With a reqId only that command was refused: a closing
            // table takes no new chips, and its last hand is still played.
            if (m.code === 'table_closed' && !m.reqId) {
              stop.current = true;
              // Nothing is taken here any more, though the close itself may come seconds later.
              sync(false);
              setStatus('closed');
            }
            return;
          }
          case 'notice':
            setLastNotice({ code: m.code, amount: m.amount, at: Date.now() });
            return;
          case 'replaced':
            stop.current = true;
            sync(false); // as for a closed table
            setStatus('replaced');
            return;
          case 'pong':
            return;
        }
      };
      const closed = (code: number) => {
        box.detach();
        // What shows is the room as it was: nothing is sent from it until the next connection brings the state.
        sync(false);
        if (code === 4003) {
          // Private table without a valid join code: wait for the code rather than retrying. What was shown before
          // (the code may have changed while connected) is dropped.
          failAll();
          stop.current = true;
          dropView();
          setChat([]);
          setStatus('locked');
          return;
        }
        if (code === 4004) {
          // Ended by an admin: no retry. Signing in again is checked anew (a suspended account cannot).
          failAll();
          stop.current = true;
          dropView();
          setStatus('kicked');
          return;
        }
        if (stop.current || code === 4001 || code === 4002) {
          failAll();
          return;
        }
        // Commands still waiting go out again on the next connection, unless there is none: the handshake was refused, or
        // the sign-in it was opened with is over (4005), which may be for good.
        if (!opened || code === 4005) void askWhy();
        setStatus('reconnecting');
        setFailures(opened ? 0 : attempt);
        // Spread a quarter either way: when a room restarts (a deploy), everyone at it would otherwise call back at the
        // same instants. The same waits on average.
        const delay = Math.min(10_000, 800 * 2 ** attempt++ * (0.75 + Math.random() * 0.5));
        clearTimeout(timer); // a `kick` that waited for this attempt
        timer = setTimeout(() => !stop.current && connect(true), delay);
      };
      ws.onclose = (ev) => {
        if (wsRef.current !== ws) return; // superseded by a manual reconnect
        closed(ev.code);
      };
      drop = () => {
        if (wsRef.current !== ws) return;
        // A dead link can take a minute or more to report its close: stop listening and start over now.
        ws.onclose = null;
        ws.onmessage = null;
        ws.close();
        closed(1006);
      };
    };
    kick.current = () => {
      const ws = wsRef.current;
      if (stop.current || ws?.readyState === WebSocket.OPEN) return;
      clearTimeout(timer);
      attempt = 0;
      // An attempt under way keeps its time first: replaced at every press, it would never get through a slow network.
      const left = ws?.readyState === WebSocket.CONNECTING ? patienceLeft(since, Date.now()) : 0;
      if (left > 0) {
        timer = setTimeout(kick.current, left);
        return;
      }
      wsRef.current = null; // detached as in `fresh`
      ws?.close();
      connect(true);
    };
    fresh.current = () => {
      clearTimeout(timer);
      failAll();
      stop.current = false;
      attempt = 0;
      const old = wsRef.current;
      // Detach first: the old socket's late messages (a `replaced`) and close are ignored.
      wsRef.current = null;
      old?.close();
      setStatus('connecting');
      connect();
    };
    connect();
    const tick = setInterval(() => {
      const now = Date.now();
      const { late, expired } = box.sweep(now);
      for (const o of expired) expire(o);
      // A rabbit hunt is not waited for that long: it says so while asking again can still be answered.
      const hunt = huntRef.current;
      // (Its request stays in `rabbitAsks`, past the sweep too: what still comes back for it is taken there, not said
      // as a toast.)
      if (hunt && huntOverdue(hunt, now)) setHunt(failHunt(hunt, hunt.reqId, now));
      const ws = wsRef.current;
      if (ws?.readyState !== WebSocket.OPEN) return;
      if (expired.length) ws.send(SYNC);
      // An answer is late: find out whether the connection still carries anything at all.
      if (late && beat.check(now)) ws.send(PING);
      const b = beat.tick(now);
      if (b === 'ping') ws.send(PING);
      else if (b === 'dead') drop();
    }, TICK_MS);
    // Back online: the table says so at once and tries now instead of waiting out its backoff. A socket still open may
    // have died with the network or outlived it: the answer to the sync shows which.
    const onOnline = () => {
      setOnline(true);
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        beat.recheck(Date.now());
        ws.send(SYNC);
      } else kick.current();
    };
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    // Mobile browsers drop sockets in the background: resync, or reconnect at once on return.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        // The socket may have died while the page slept; the answer to the sync shows it did not.
        beat.check(Date.now());
        ws.send(SYNC);
      } else kick.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stop.current = true;
      asking.abort();
      clearTimeout(timer);
      clearTimeout(backTimer);
      clearInterval(tick);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      failAll();
      wsRef.current?.close();
      // Another table (or none): nothing of this one's is shown there.
      setHunt(null);
      for (const h of bubbleTimers.current.values()) clearTimeout(h);
      bubbleTimers.current.clear();
      bubbleSeen.current.clear();
      setBubbles([]);
    };
  }, [tableId, box, beat, rabbitAsks, setHunt]);

  const raw = (msg: unknown) => {
    const ws = wsRef.current;
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  };

  const request = useCallback<TableSocketApi['request']>(
    (msg, reqId = rid()) => {
      return new Promise<void>((resolve, reject) => {
        const full = { ...msg, reqId } as ClientMessage;
        if (!raw(full)) return reject(new RequestError('not_connected', 'not connected'));
        box.add(reqId, full, { resolve, reject }, Date.now());
      });
    },
    [box],
  );

  const send = useCallback<TableSocketApi['send']>(
    (msg) => {
      if (msg.t === 'sync' || msg.t === 'react') return raw(msg);
      const reqId = rid();
      const full = { ...msg, reqId } as ClientMessage;
      const ok = raw(full);
      if (ok) box.add(reqId, full, {}, Date.now());
      return ok;
    },
    [box],
  );

  const act = useCallback(
    (type: ActionType, amount?: number) => {
      const s = stateRef.current;
      if (!s?.hand || !syncedRef.current) return false;
      // A second press (or key) before the server answers carries the same seq and would only come back as an error toast.
      const turn = `${s.hand.id}:${s.hand.seq}`;
      if (sentFor.current === turn) return false;
      const msg: ClientMessage = { t: 'action', intentId: rid(), handId: s.hand.id, seq: s.hand.seq, type, amount };
      const ok = raw(msg);
      if (ok) {
        box.add(msg.intentId, msg, { turn }, Date.now());
        sentFor.current = turn;
        setActing(true);
      }
      return ok;
    },
    [box],
  );

  const preAct = useCallback(
    (kind: PreActionKind | null) => {
      const s = stateRef.current;
      const spot = s && syncedRef.current && preActionSpot(s);
      if (!spot) return false;
      const reqId = rid();
      const msg: ClientMessage = { t: 'preAction', reqId, handId: spot.handId, stage: spot.stage, toCall: spot.toCall, kind };
      const ok = raw(msg);
      if (ok) box.add(reqId, msg, {}, Date.now());
      return ok;
    },
    [box],
  );

  const ask = useCallback(
    (next: RabbitHunt | null, now: number) => {
      if (!next) return; // asked already, or nothing to ask about
      const msg: ClientMessage = { t: 'rabbit', reqId: next.reqId, handId: next.handId };
      // Not connected (or the view is from before a drop): said at once, to be asked again.
      if (syncedRef.current && raw(msg)) {
        box.add(next.reqId, msg, { rabbit: true }, now);
        rabbitAsks.add(next.reqId);
      } else next = failHunt(next, next.reqId, now);
      setHunt(next);
    },
    [box, rabbitAsks, setHunt],
  );
  const hunt = useCallback(() => {
    const now = Date.now();
    const h = stateRef.current?.hand;
    ask(pressHunt(huntRef.current, tableId, h?.stage === 'settled' ? h : null, rid(), now, stateRef.current?.you.seatIndex ?? null), now);
  }, [ask, tableId]);
  // What the hunt shows on its hand's board (its cards, a "too late") leaves by itself once seen, the hand still on the
  // table: on the page's clock only, never the room's (the next deal comes when it comes).
  useEffect(() => {
    const until = huntShownUntil(rabbitHunt);
    if (until === null) return;
    const h = setTimeout(() => setHunt(huntSeen(huntRef.current, Date.now())), Math.max(0, until - Date.now()));
    return () => clearTimeout(h);
  }, [rabbitHunt, setHunt]);

  // The table keeps track of the cues it has played (CueLayer); they leave the queue with the next batch. Taken out at
  // once, they drew the whole page a second time before the frame that brought them was painted (TEST_REPORT).
  const consumeCues = useCallback((upToId: number) => {
    played.current = Math.max(played.current, upToId);
  }, []);
  const reconnect = useCallback(() => kick.current(), []);
  const reopen = useCallback(() => fresh.current(), []);
  const recovery = recoveryOf({
    status,
    shown: !!state,
    inHand: !!state?.hand && state.you.seatIndex !== null,
    synced,
    online,
    failures,
    back,
  });

  // Only with the hand it belongs to: never over another hand's board.
  const hunted = rabbitHunt && rabbitHunt.phase === 'success' && state?.hand?.id === rabbitHunt.handId && state.hand.stage === 'settled' ? rabbitHunt.cards : null;

  return { status, state, chat, bubbles, cues, consumeCues, reactions, lastError, lastNotice, request, send, act, preAct, acting, rabbit: hunted, rabbitHunt, hunt, reconnect, reopen, synced, recovery };
}
