/**
 * A settled hand's result in words, from the server's result only (showdown.ts): the winner's banner over the table's
 * middle once the pot is paid, and for me a line on why the hand ended as it did. Neither takes a tap; both stay until
 * the next deal (the room's time between hands, pace.ts) and are gone with the hand.
 */
import { handLabelKey } from '@jc/types';
import { cx } from '@jc/ui';
import { memo, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import type { Amounts } from '../lib/amount';
import { useI18n, type MsgKey } from '../lib/i18n';
import { winTier, type Outcome, type WinBanner } from './showdown';
import type { VictoryTier } from './victory';

/** How long the banner's amount counts up. */
const COUNT_MS = 700;
/** A big pot's count (VictoryBurst's moment): from T+150 ms to T+800 ms after the banner shows. */
export const BIG_COUNT = { delay: 150, ms: 650 } as const;

/** The count at `k` (0…1) of its time, eased out: exactly `to` at the end. */
export const countAt = (to: number, k: number) => Math.round(to * (1 - (1 - Math.max(0, Math.min(1, k))) ** 3));

/**
 * Every look the count takes on its way to `to`, its digits as 0s (with tabular digits, the width a number takes): its
 * eased curve sampled finely, each power of ten and the number under it (where a format changes: 9,999 before 10K,
 * 999.9K before 1M), and its end. A compact or big-blind amount can end narrower than it passed ("+12.5K" after
 * "+9,999"): held under the count, the widest keeps the banner's width while it counts.
 */
export function countShapes(to: number, fmt: (n: number) => string, steps = 400): string[] {
  const shapes = new Set<string>();
  const add = (n: number) => shapes.add(`+${fmt(n)}`.replace(/\d/g, '0'));
  for (let i = 0; i <= steps; i++) add(countAt(to, i / steps));
  for (let p = 1; p <= to; p *= 10) {
    add(p - 1);
    add(p);
  }
  add(to);
  return [...shapes];
}

/**
 * `to` counting up from nothing after `delay` ms, written straight to the element (no redraw of anything else), in the
 * room its final value takes (the banner keeps its width while the digits grow).
 */
function CountUp({ to, fmt, still, delay = 0, ms = COUNT_MS }: { to: number; fmt: (n: number) => string; still: boolean; delay?: number; ms?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const end = fmt(to);
  // Standing still, it shows only its end.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `end` is what `fmt` says of it
  const room = useMemo(() => (still ? [] : countShapes(to, fmt)), [to, still, end]);
  // Before the frame is painted, so the count never shows its end first.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || still || typeof requestAnimationFrame !== 'function') return;
    const t0 = performance.now() + delay;
    let raf = 0;
    const step = (now: number) => {
      const k = (now - t0) / ms;
      el.textContent = `+${fmt(countAt(to, k))}`;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    el.textContent = `+${fmt(0)}`;
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      el.textContent = `+${fmt(to)}`;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one count per amount
  }, [to, still]);
  return (
    <span className="inline-grid tabular-nums [&>*]:[grid-area:1/1]">
      <span aria-hidden className="invisible">
        +{end}
      </span>
      {room.map((s) => (
        <span key={s} aria-hidden className="invisible">
          {s}
        </span>
      ))}
      <span ref={ref} className="justify-self-end" data-amount={to}>
        +{end}
      </span>
    </span>
  );
}

const handName = (t: (k: MsgKey) => string, h: { rankClass: string; bestFive: readonly string[] } | null) => (h ? t(`hand.${handLabelKey(h.rankClass, h.bestFive)}` as MsgKey) : null);

/**
 * The winner's banner: WINNER (or SPLIT POT), who, with what hand (only one the showdown turned over), how much. A four
 * of a kind, a straight flush and a royal flush each get their own look (`data-tier`), with `effects` on. A big pot
 * (`victory`, victory.ts) is BIG POT WIN in gold, its amount larger (`data-victory`): won in front of us (`live`) and
 * with motion, it also grows in, catches the light once and counts its amount up later and quicker (VictoryBurst's
 * moment, `pace` pressing its times); otherwise it shows as it ends. The rare hand's look stays on its hand's name.
 */
export const WinnerBanner = memo(function WinnerBanner({
  banner,
  names,
  amounts,
  effects,
  still,
  maxWidth,
  victory = 'normal',
  live = true,
  pace = 1,
}: {
  banner: WinBanner;
  /** Nicknames by seat index. */
  names: ReadonlyMap<number, string>;
  amounts: Amounts;
  effects: boolean;
  /** No count-up (reduced motion). */
  still: boolean;
  maxWidth: number;
  victory?: VictoryTier;
  /** The result came in front of us (CueLayer `live`): a big pot's moment plays. */
  live?: boolean;
  pace?: number;
}) {
  const { t } = useI18n();
  const first = banner.winners[0]!;
  const many = banner.winners.length > 1;
  const tier = effects ? winTier(banner.hand) : null;
  const hand = handName(t, banner.hand);
  const big = effects && victory === 'big';
  const moment = big && live && !still;
  return (
    <div
      className="jc-win-banner"
      style={{ maxWidth, ...(moment && ({ '--vk': pace } as CSSProperties)) }}
      role="status"
      data-testid="winner-banner"
      data-tight={maxWidth < 340 ? '1' : undefined}
      data-tier={tier ?? undefined}
      data-split={banner.split ? '1' : undefined}
      data-victory={big ? (moment ? 'live' : 'still') : undefined}
    >
      <span className="jc-win-banner-title" data-testid="winner-title">
        {big ? t('table.bigPotWin') : banner.split ? 'SPLIT POT' : many ? 'WINNERS' : 'WINNER'}
      </span>
      {many ? (
        <span className="min-w-0 truncate">
          {banner.winners
            .slice(0, 3)
            .map((w) => `${names.get(w.seatIndex) ?? ''} +${amounts.fmt(w.amount, true)}`)
            .join(' · ')}
          {banner.winners.length > 3 ? ' …' : ''}
        </span>
      ) : (
        <>
          <span className="min-w-0 truncate font-semibold" data-testid="winner-name">
            {names.get(first.seatIndex) ?? ''}
          </span>
          {hand && (
            <span className="jc-win-banner-hand shrink-0" data-testid="winner-hand">
              {hand}
            </span>
          )}
          <span className="jc-win-amount shrink-0 font-bold text-gold-300">
            {moment ? (
              <CountUp to={first.amount} fmt={(n) => amounts.fmt(n, true)} still={false} delay={BIG_COUNT.delay * pace} ms={BIG_COUNT.ms * pace} />
            ) : (
              // (A big pot found settled, or under reduced motion, shows its amount as it is.)
              <CountUp to={first.amount} fmt={(n) => amounts.fmt(n, true)} still={still || big} />
            )}
          </span>
        </>
      )}
    </div>
  );
});

/** Why the hand ended as it did for me (showdown.ts `outcomeFor`), in two short lines. */
export function OutcomeNote({ outcome, names, amounts, className }: { outcome: Outcome; names: ReadonlyMap<number, string>; amounts: Amounts; className?: string }) {
  const { t } = useI18n();
  const who = (seat: number) => names.get(seat) ?? '';
  let title: string;
  let lines: { label: string; text: string; id: string }[] = [];
  let note: string | null = null;
  if (outcome.kind === 'lost') {
    title = t('result.lostShowdown');
    lines = [
      { id: 'mine', label: t('result.yourHand'), text: handName(t, outcome.mine) ?? t('result.notShown') },
      { id: 'winning', label: t('result.winningHand'), text: [handName(t, outcome.hand), who(outcome.winner)].filter(Boolean).join(' · ') },
    ];
    note = outcome.sameRank ? t('result.kicker') : null;
  } else if (outcome.kind === 'folded') {
    title = t('result.folded');
    lines = [{ id: 'winning', label: t('result.winningHand'), text: [handName(t, outcome.hand) ?? t('result.notShown'), who(outcome.winner)].filter(Boolean).join(' · ') }];
  } else {
    title = t(outcome.kind === 'split' ? 'result.split' : 'result.side');
    note = t(outcome.kind === 'split' ? 'result.splitNote' : 'result.sideNote', { names: outcome.others.map(who).filter(Boolean).join(', '), amount: amounts.fmt(outcome.amount, true) });
  }
  return (
    <div
      className={cx('pointer-events-none max-w-md rounded-lg border border-white/15 bg-ink-950/95 px-3 py-1 text-xs text-ink-100 shadow-lg sm:py-1.5', className)}
      role="status"
      data-testid="outcome-note"
      data-kind={outcome.kind}
    >
      <div className={cx('text-[10px] font-bold tracking-[0.14em]', outcome.kind === 'lost' ? 'text-[#f3b0b2]' : outcome.kind === 'folded' ? 'text-ink-300' : 'text-gold-300')}>{title}</div>
      {lines.map((l) => (
        // (In a narrow column the hand and the name go under their label, whole: never cut short.)
        <div key={l.id} className="flex flex-wrap items-baseline gap-x-2" data-testid={`outcome-${l.id}`}>
          <span className="shrink-0 text-[10px] font-semibold tracking-[0.08em] text-ink-300">{l.label}</span>
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{l.text}</span>
        </div>
      ))}
      {note && (
        <div className="text-ink-200" data-testid="outcome-reason">
          {note}
        </div>
      )}
    </div>
  );
}
