// One stay at a cash table (GET /api/me/play-sessions): its line in the list, and its report.
import type { Card, PlaySessionDto, PlaySessionReportDto } from '@jc/types';
import { cx, Figure, formatChips, formatDate, inHoleOrder, Panel, PlayingCard } from '@jc/ui';
import { useMemo, useState, type PointerEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { useI18n, type MsgKey } from '../lib/i18n';
import { curveView, nearestPoint, sessionText, stayText, unrecorded, whenText } from '../lib/playSessions';
import { aggressionFactor, more, NEG, pct, PositionTable, POS, signed, signedBb, SMALL_BB100, SMALL_RATIO } from './PlayStats';

const tone = (n: number) => (n > 0 ? POS : n < 0 ? NEG : 'text-ivory');

/** The big blinds of the hands played: both where they were changed during the stay, nothing where none is recorded. */
function blindText(s: PlaySessionDto, m: ReturnType<typeof sessionText>) {
  if (s.minBigBlind === null || s.maxBigBlind === null) return null;
  const [lo, hi] = [formatChips(s.minBigBlind), formatChips(s.maxBigBlind)];
  return m('bigBlind', { n: lo === hi ? lo : `${lo}–${hi}` });
}

const handsText = (n: number, m: ReturnType<typeof sessionText>) => (n === 1 ? m('hand1') : m('hands', { n: formatChips(n) }));

export function SessionRow({ session: s }: { session: PlaySessionDto }) {
  const { locale } = useI18n();
  const m = sessionText(locale);
  const facts = [formatDate(s.startedAt, locale), s.endedAt === null ? null : stayText(s.endedAt - s.startedAt, locale), handsText(s.hands, m), blindText(s, m)];
  return (
    <li data-testid="session-row" data-session={s.id}>
      <Link to={`/me/sessions/${s.id}`} state={{ from: '/me/sessions' }} className="-mx-2 flex min-h-14 items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-white/[0.03]">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-ivory">{s.tableName}</span>
          <span className="block text-xs text-ink-400">{facts.filter(Boolean).join(' · ')}</span>
        </span>
        {s.net === null ? (
          <span className="shrink-0 text-xs font-medium text-ink-300">{m('seated')}</span>
        ) : (
          <span className={cx('shrink-0 font-mono text-sm font-semibold tabular-nums', tone(s.net))}>{signed(s.net)}</span>
        )}
      </Link>
    </li>
  );
}

function Fact({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-400">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium text-ivory tabular-nums">
        {value}
        {sub && <span className="block text-xs font-normal text-ink-400">{sub}</span>}
      </dd>
    </div>
  );
}

const W = 600;
const H = 180;
const PAD = 8;

/** The running result, hand by hand. Pointing, touching or the slider below picks a hand; its figures stand in words. */
function Curve({ curve }: { curve: PlaySessionReportDto['curve'] }) {
  const { locale } = useI18n();
  const m = sessionText(locale);
  const { points, lo, hi, every, top, bottom } = useMemo(() => curveView(curve), [curve]);
  const end = points.length - 1;
  const [picked, setPicked] = useState<number | null>(null);
  const i = Math.min(picked ?? end, end);
  const p = points[i]!;
  const last = points[end]!;
  const x = (hand: number) => (hand / last.hand) * W;
  const y = (net: number) => PAD + ((hi - net) / (hi - lo)) * (H - 2 * PAD);
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setPicked(nearestPoint(points, (e.clientX - box.left) / box.width));
  };
  const words =
    p.endedAt === null
      ? m('start')
      : m(p.change === null ? 'at' : 'atOwn', {
          n: formatChips(p.hand),
          time: formatDate(p.endedAt, locale),
          own: p.change === null ? '' : signed(p.change),
          net: signed(p.net),
        });
  return (
    <Panel title={m('curve')}>
      <div data-testid="session-curve">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          // Up and down still scrolls the page on a touch screen; sideways moves along the hands.
          className="h-40 w-full cursor-crosshair touch-pan-y overflow-visible sm:h-52"
          role="img"
          aria-label={m('curveChart', { net: signed(last.net) })}
          onPointerDown={pick}
          onPointerMove={pick}
          data-testid="session-curve-chart"
        >
          <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="currentColor" className="text-white/15" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <line x1={x(p.hand)} x2={x(p.hand)} y1={0} y2={H} stroke="currentColor" className="text-white/25" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <path
            d={points.map((q, k) => `${k ? 'L' : 'M'}${x(q.hand).toFixed(2)} ${y(q.net).toFixed(2)}`).join('')}
            fill="none"
            stroke="var(--color-gold-300)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          {/* A line of no length with a round cap: a dot that stays round in the stretched drawing, ringed by the surface. */}
          {(
            [
              ['var(--color-ink-900)', 12],
              ['var(--color-gold-300)', 8],
            ] as const
          ).map(([stroke, width]) => (
            <path key={stroke} d={`M${x(p.hand).toFixed(2)} ${y(p.net).toFixed(2)}h0.01`} stroke={stroke} strokeWidth={width} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        <input
          type="range"
          className="jc-range block w-full"
          min={0}
          max={end}
          step={1}
          value={i}
          onChange={(e) => setPicked(Number(e.target.value))}
          aria-label={m('pick')}
          aria-valuetext={words}
          data-testid="session-curve-pick"
        />
        {/* Two lines kept on a phone, so that the page below does not move while hands are picked. */}
        <p className="mt-1.5 min-h-10 text-sm leading-5 text-ivory tabular-nums sm:min-h-5" data-testid="session-curve-at">
          {words}
        </p>
        {top && bottom && (
          <p className="mt-2 text-xs text-ink-400 tabular-nums">
            {m('extremes', { top: signed(top.net), t: formatChips(top.hand), bottom: signed(bottom.net), b: formatChips(bottom.hand) })}
          </p>
        )}
        {!every && <p className="mt-2 text-xs text-ink-400">{m('sampled', { n: formatChips(end) })}</p>}
      </div>
    </Panel>
  );
}

function Figures({ report: r }: { report: PlaySessionReportDto }) {
  const { t, locale } = useI18n();
  const m = sessionText(locale);
  const s = more(locale);
  const share = (id: string, label: string, { n, of }: { n: number; of: number }, hint?: string) => ({
    id,
    label,
    hint,
    value: pct(n, of),
    sample: `${formatChips(n)} / ${formatChips(of)}`,
    small: of < SMALL_RATIO,
  });
  const rows = [
    share('won', m('won'), r.won),
    share('vpip', 'VPIP', r.vpip, t('me.vpipHint')),
    share('pfr', 'PFR', r.pfr, t('me.pfrHint')),
    share('3bet', s('threeBet'), r.threeBet, s('threeBetHint')),
    share('fold-3bet', s('foldTo3Bet'), r.foldTo3Bet, s('foldTo3BetHint')),
    share('cbet', s('cbet'), r.cbet, s('cbetHint')),
    share('fold-cbet', s('foldToCbet'), r.foldToCbet, s('foldToCbetHint')),
    share('wtsd', t('me.wtsd'), r.wtsd, t('me.wtsdHint')),
    share('wsd', t('me.wsd'), r.wsd, t('me.wsdHint')),
    {
      id: 'af',
      label: s('af'),
      hint: undefined,
      value: aggressionFactor(r.aggression),
      sample: m('afSample', { bets: formatChips(r.aggression.bets), calls: formatChips(r.aggression.calls) }),
      small: r.aggression.bets + r.aggression.calls < SMALL_RATIO,
    },
    {
      id: 'bb100',
      label: s('bb100'),
      hint: undefined,
      value: r.bb100 === null ? '—' : signedBb(r.bb100),
      sample: handsText(r.counted, m),
      small: r.counted < SMALL_BB100,
    },
  ];
  return (
    <Panel title={m('figures')}>
      <table className="w-full text-sm tabular-nums" data-testid="session-figures">
        <thead>
          <tr className="text-left text-xs text-ink-400">
            <th className="pb-2 pr-3 font-medium">{m('figure')}</th>
            <th className="pb-2 pr-3 text-right font-medium">{m('value')}</th>
            <th className="pb-2 text-right font-medium">{m('sample')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/5">
          {rows.map((x) => (
            <tr key={x.id} data-testid={`session-${x.id}`}>
              <th scope="row" className="py-2 pr-3 text-left font-medium text-ivory">
                {x.label}
                {x.hint && <span className="block text-xs font-normal text-ink-400 max-sm:hidden">{x.hint}</span>}
              </th>
              <td className={cx('py-2 pr-3 text-right font-mono font-semibold', x.small ? 'text-ink-400' : 'text-ivory')}>{x.value}</td>
              <td className="py-2 text-right text-xs text-ink-300">{x.sample}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.some((x) => x.small) && (
        <p className="mt-3 text-xs leading-relaxed text-ink-400">{m('smallNote', { ratio: formatChips(SMALL_RATIO), bb: formatChips(SMALL_BB100) })}</p>
      )}
    </Panel>
  );
}

function Swings({ hands }: { hands: PlaySessionReportDto['swings'] }) {
  const { t, locale } = useI18n();
  const { pathname } = useLocation();
  return (
    <Panel title={sessionText(locale)('swings')}>
      <ul className="divide-y divide-white/5" data-testid="session-swings">
        {hands.map((x) => (
          <li key={x.id}>
            {/* The hand's page leads back here. */}
            <Link to={`/me/hands/${x.id}`} state={{ from: pathname }} className="-mx-2 flex min-h-12 items-center gap-3 rounded-lg px-2 py-2 hover:bg-white/[0.03]">
              <span className="flex shrink-0 gap-0.5">
                {inHoleOrder(x.holeCards).map((c) => (
                  <PlayingCard key={c} card={c as Card} size="1.6rem" />
                ))}
              </span>
              <span className="min-w-0 flex-1 break-keep text-xs text-ink-400">
                {[`#${x.handNumber}`, formatDate(x.endedAt, locale), x.position && t(`me.pos.${x.position}` as MsgKey)].filter(Boolean).join(' · ')}
              </span>
              <span className={cx('shrink-0 font-mono text-sm font-semibold tabular-nums', tone(x.net))}>{signed(x.net)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function SessionReport({ report: r }: { report: PlaySessionReportDto }) {
  const { locale } = useI18n();
  const m = sessionText(locale);
  const missing = unrecorded(r);
  const result = r.net ?? r.handsNet;
  return (
    <div className="flex flex-col gap-6" data-testid="session-report">
      <section>
        <h2 className="text-lg font-semibold text-ivory">{r.tableName}</h2>
        <div className="mt-4 text-xs text-ink-400">{r.net === null ? m('handsNet') : m('net')}</div>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
          <span className={cx('font-mono text-3xl font-semibold tabular-nums', tone(result))} data-testid="session-net">
            <Figure>{signed(result)}</Figure>
          </span>
          {/* In big blinds only where the hands account for the whole result. */}
          {r.bbWon !== null && r.counted === r.hands && missing === null && (
            <span className="font-mono text-sm text-ink-300 tabular-nums">{`${r.bbWon > 0 ? '+' : ''}${r.bbWon.toFixed(1)} BB`}</span>
          )}
        </div>
        {r.net === null && <p className="mt-2 text-sm text-ink-300">{m('notYet')}</p>}
        {missing !== null && (
          <p className="mt-2 text-sm text-ink-300" data-testid="session-unrecorded">
            {m('unrecorded', { sum: signed(r.handsNet), diff: signed(missing) })}
          </p>
        )}
        <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-white/5 pt-4 md:grid-cols-4">
          <Fact label={m('buyIn')} value={formatChips(r.buyIn)} sub={m('buyInSub')} />
          <Fact label={m('cashOut')} value={r.cashOut === null ? '—' : formatChips(r.cashOut)} />
          <Fact label={m('when')} value={r.endedAt === null ? m('seated') : stayText(r.endedAt - r.startedAt, locale)} sub={whenText(r.startedAt, r.endedAt, locale)} />
          <Fact label={m('played')} value={handsText(r.hands, m)} sub={blindText(r, m) ?? undefined} />
        </dl>
      </section>
      {r.hands === 0 ? (
        <p className="text-sm text-ink-300">{m('noHands')}</p>
      ) : (
        <>
          <Curve curve={r.curve} />
          <Figures report={r} />
          {r.positions.length > 0 && <PositionTable positions={r.positions} chips />}
          {r.swings.length > 0 && <Swings hands={r.swings} />}
        </>
      )}
    </div>
  );
}
