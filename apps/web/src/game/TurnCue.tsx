/**
 * My turn, said so it is hard to miss: a label with the time left above the action bar (TurnBanner), the table's alert
 * and, when asked for, a 120 ms vibration once per decision, and the tab's title while the page is hidden (useTurnCue).
 * The time left is the room's deadline (time bank included) on the server's clock, read the same way as the seat's
 * timer ring; its last seconds tick, whoever's turn it is (useTurnTicker). Mute, a hidden page and reduced motion are
 * kept: the sound engine plays nothing muted or hidden, and the pulse stops under reduced motion.
 */
import { sound } from '@jc/audio';
import { cx, TriangleAlertIcon } from '@jc/ui';
import { useEffect, useState } from 'react';
import { useI18n } from '../lib/i18n';
import { serverNow } from '../lib/service';

/** From this much time left the clock reads low: the label turns to the warning colour and the clock ticks. */
export const TURN_LOW_MS = 5_000;

const SEEN_KEY = 'jc.turn';
let lastKey: string | null = null;

/**
 * Whether the decision `key` (hand and its state version) is new to this tab, marking it seen: a re-render, a remount
 * of the table or a reload during the same turn cues nothing again.
 */
export function takeTurnCue(key: string): boolean {
  if (key === lastKey) return false;
  lastKey = key;
  try {
    if (sessionStorage.getItem(SEEN_KEY) === key) return false;
    sessionStorage.setItem(SEEN_KEY, key);
  } catch {
    /* storage blocked: this tab's memory only */
  }
  return true;
}

/** For tests: forget the decisions already cued. */
export function resetTurnCue() {
  lastKey = null;
  try {
    sessionStorage.removeItem(SEEN_KEY);
  } catch {
    /* ignore */
  }
}

/** One buzz of 120 ms. */
export const TURN_BUZZ = [120];

/**
 * Cues the decision `key` once: the sound and, with `vibrate`, the buzz. While the page is hidden, or `quiet` (the state
 * a connection starts from: entering the table, a reconnect), nothing plays, but the decision still counts as cued, so
 * coming back to the page does not set off a turn already under way. Whether it played.
 */
export function cueTurn(key: string, vibrate: boolean, env: { hidden: boolean; quiet?: boolean; play: () => void; buzz?: (pattern: number[]) => unknown }): boolean {
  if (!takeTurnCue(key) || env.hidden || env.quiet) return false;
  env.play();
  if (vibrate) {
    try {
      env.buzz?.(TURN_BUZZ);
    } catch {
      /* not allowed here */
    }
  }
  return true;
}

type TitleDoc = Pick<Document, 'title' | 'hidden' | 'addEventListener' | 'removeEventListener'>;

/**
 * While `doc` is hidden its title starts with `title`; shown, it is the title it had. The returned function stops that
 * and puts the title back (unless the page changed it meanwhile).
 */
export function holdTurnTitle(doc: TitleDoc, title: string): () => void {
  const base = doc.title;
  const marked = `${title} · ${base}`;
  const sync = () => {
    doc.title = doc.hidden ? marked : base;
  };
  sync();
  doc.addEventListener('visibilitychange', sync);
  return () => {
    doc.removeEventListener('visibilitychange', sync);
    if (doc.title === marked) doc.title = base;
  };
}

/**
 * `key`: the decision now asked of me (`${hand.id}:${hand.seq}`, the same through a time bank's extra time), or null
 * when it is not my turn. `baseline`: the state shown is the one the connection started from (no alert, no buzz). See
 * cueTurn and holdTurnTitle.
 */
export function useTurnCue(key: string | null, o: { vibrate: boolean; title: string; baseline?: boolean }) {
  const { vibrate, title, baseline = false } = o;
  useEffect(() => {
    if (!key) return;
    cueTurn(key, vibrate, { hidden: document.hidden, quiet: baseline, play: () => sound.table.play('alert'), buzz: (p) => navigator.vibrate?.(p) });
  }, [key, vibrate, baseline]);

  useEffect(() => (key ? holdTurnTitle(document, title) : undefined), [key, title]);
}

/** The turn clock's ticker voice (the run-out's is CueLayer's own: one never stops the other). */
export const TIMER_TICKER = 'timer';
/** Quieter than the table's other sounds. */
export const TICK_SCALE = 0.6;
/** One tick of the recording: its ticks come 0.2 s apart and fade within 50 ms. */
const TICK = { offset: 0, duration: 0.15 };

/**
 * One look at the clock: `left` ms to the deadline (null: no clock to read, the page hidden). 'tick' once for each of
 * the last whole seconds (5…1) as it comes, only the one now (a page that was asleep does not catch up on those it
 * missed), 'stop' as the clock leaves them (0, or the time bank taking it back above 5 s: a new count from 5 then).
 * `st` is the clock's memory between looks.
 */
export function tickStep(st: { sec: number | null }, left: number | null): 'tick' | 'stop' | null {
  const sec = left === null || !Number.isFinite(left) ? null : Math.ceil(left / 1000);
  if (sec === null || sec <= 0 || sec * 1000 > TURN_LOW_MS) {
    const was = st.sec;
    st.sec = null;
    return was !== null ? 'stop' : null;
  }
  if (sec === st.sec) return null;
  st.sec = sec;
  return 'tick';
}

/**
 * The last seconds of the turn `key` (its hand, version and actor; null: no turn running, the hand at its showdown or
 * over, the table not connected) tick, until `deadline`. A new turn, the time bank, leaving the table or a hidden page
 * stop it.
 */
export function useTurnTicker(key: string | null, deadline: number | null) {
  useEffect(() => {
    if (!key || !deadline) return;
    const st = { sec: null as number | null };
    const look = () => {
      const step = tickStep(st, document.hidden ? null : deadline - serverNow());
      if (step === 'tick') sound.table.play('ticker', TICK_SCALE, { owner: TIMER_TICKER, ...TICK });
      else if (step === 'stop') sound.table.stop('ticker', 'turn clock', TIMER_TICKER);
    };
    look();
    const h = setInterval(look, 100);
    return () => {
      clearInterval(h);
      sound.table.stop('ticker', 'turn over', TIMER_TICKER);
    };
  }, [key, deadline]);
}

/** Whole seconds left to `deadline` (epoch ms, the room's clock), counting down; null without one. */
export function useSecondsLeft(deadline: number | null): number | null {
  const read = () => (deadline ? Math.max(0, Math.ceil((deadline - serverNow()) / 1000)) : null);
  const [left, setLeft] = useState(read);
  useEffect(() => {
    setLeft(read());
    if (!deadline) return;
    const h = setInterval(() => setLeft(read()), 250);
    return () => clearInterval(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deadline]);
  return left;
}

/**
 * "Your turn" with the time left, at the action bar (above it on a wider screen; in a short screen's column, `compact`
 * in the time bank's pill, so the column is no taller for it; on a phone upright, `inSeat` in my seat's status line, right
 * above the bar, so the table keeps the height a line of its own would take). Takes no taps and lays nothing over the
 * table. Low on time it turns to the warning colour with a warning sign and says so to a screen reader once (the seconds themselves
 * are not read out).
 */
export function TurnBanner({ deadline, compact = false, inSeat = false, className }: { deadline: number | null; compact?: boolean; inSeat?: boolean; className?: string }) {
  const { t } = useI18n();
  const left = useSecondsLeft(deadline);
  const low = left !== null && left * 1000 <= TURN_LOW_MS;
  const short = compact || inSeat;
  return (
    <div
      role="status"
      className={cx(
        'pointer-events-none flex items-center font-bold whitespace-nowrap',
        // In the seat: the status line's own size, with nothing round it (the plate's gold ring already marks the seat).
        inSeat ? 'min-w-0 gap-1 tracking-normal' : compact ? 'gap-1.5 text-xs' : 'justify-center gap-2 rounded-full border px-3 py-1 text-xs tracking-wider',
        low ? 'text-danger-soft' : 'text-gold-300',
        !short && (low ? 'border-danger/70 bg-danger/15' : 'jc-pulse-gold border-gold-400/70 bg-gold-500/15'),
        className,
      )}
      data-testid="turn-banner"
      data-low={low ? '' : undefined}
    >
      <span className="uppercase">{t(short ? 'table.turnTitle' : 'table.yourTurn')}</span>
      {left !== null && (
        <span className="font-mono tabular-nums" aria-hidden data-testid="turn-left">
          {low && <TriangleAlertIcon className="mr-1 inline size-3.5 align-[-2px]" />}
          {t('table.turnLeft', { n: left })}
        </span>
      )}
      {low && <span className="sr-only">{t('table.turnLow')}</span>}
    </div>
  );
}
