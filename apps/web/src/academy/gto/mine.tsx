/**
 * The course on the member's own hands (/academy/gto/mine): their record of answers and what to try again, and one
 * finished hand decided again (/academy/gto/mine/:id), decision by decision with only what they could see then. What is
 * marked is arithmetic and the course's example range (./own); the choice itself is asked but never called right or
 * wrong, as there is no solver. The hand comes from the member's own hand history, which holds finished hands only.
 */
import { sound } from '@jc/audio';
import type { HandDetailDto, HandSummaryDto } from '@jc/types';
import { Button, cardLabel, cx, formatDate, inHoleOrder, RotateCcwIcon } from '@jc/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { isGone, Loading, LoadFailed } from '../../components/Loading';
import { buildReplay, spokenAmounts } from '../../game/replay';
import { decisionsOf, handClass, OPEN_SPOT, type Choice, type Decision } from '../../game/strategy';
import { useAmounts } from '../../lib/amount';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useI18n, type MsgKey } from '../../lib/i18n';
import { describeCurrent, l, useTr, type L } from '../content';
import { OPEN_RANGES, parseRange, type OpenSeat } from './math';
import { actionsBefore, ownQuestions, type OwnQuestion } from './own';
import { CardsView, Mark, Note, OptionList, RangeGrid, Steps } from './parts';
import { answerOwn, OWN_KINDS, ownSummary, updateGto, useGtoProgress, type OwnKind } from './progress';

const T = {
  title: l('내 핸드로 복습', 'Study your own hands'),
  what: l(
    '끝난 내 핸드의 결정을, 그때 볼 수 있던 정보만 보고 다시 풀어 봅니다. 채점하는 것은 계산(필요 승률, 베팅 크기)과 아카데미의 예시 오픈 범위뿐입니다. 솔버가 없으므로 어떤 액션이 옳았는지는 채점하지 않습니다.',
    'Decide your finished hands again, seeing only what you could see then. What is marked is arithmetic (equity needed, bet size) and the academy’s example opening range. There is no solver here, so no action is called right or wrong.',
  ),
  record: l('내 기록', 'Your record'),
  noRecord: l('아직 푼 문제가 없습니다. 아래에서 핸드를 하나 골라 시작하세요.', 'No answers yet. Pick a hand below to start.'),
  score: l('{n}번 중 {c}번 정답', '{c} right of {n}'),
  notYet: l('아직 없음', 'None yet'),
  wrong: l('다시 볼 문제', 'To try again'),
  wrongSub: l('마지막 답이 틀린 문제입니다. 맞히면 목록에서 빠집니다.', 'Questions whose latest answer was wrong. Get one right and it leaves the list.'),
  retry: l('다시 풀기', 'Try again'),
  recent: l('최근 핸드', 'Recent hands'),
  recentSub: l('결과는 풀고 나서 볼 수 있도록 여기에는 적지 않습니다.', 'Results are left out here, so you decide without them.'),
  none: l('아직 끝까지 기록된 핸드가 없습니다. 테이블에서 한 핸드를 마치면 여기에 나옵니다.', 'No finished hands yet. Play one at a table and it will show up here.'),
  all: l('전체 핸드 기록에서 고르기', 'Pick from all your hands'),
  practise: l('풀어 보기', 'Practise'),
  hand: l('핸드 #{n}', 'Hand #{n}'),
  gone: l('이 핸드를 찾을 수 없습니다. 내가 플레이한 끝난 핸드만 풀어 볼 수 있습니다.', 'This hand could not be found. Only finished hands you played can be practised.'),
  noDecision: l('이 핸드에서는 직접 내린 결정이 없습니다.', 'You made no decision in this hand.'),
  toList: l('내 핸드로 복습', 'Study your own hands'),
  decision: l('결정 {n}', 'Decision {n}'),
  board: l('보드', 'Board'),
  mine: l('내 패', 'My hand'),
  noCards: l('기록에 없음', 'Not on record'),
  position: l('포지션', 'Position'),
  handed: l('{p} · {n}인', '{p} · {n}-handed'),
  unclear: l('기록으로 알 수 없음', 'Not clear from the record'),
  live: l('남은 인원', 'Players left'),
  people: l('{n}명', '{n}'),
  pot: l('팟', 'Pot'),
  facing: l('상대 베팅', 'Facing'),
  stack: l('남은 스택', 'Stack behind'),
  soFar: l('지금까지', 'So far'),
  first: l('이 스트리트의 첫 액션입니다', 'First to act on this street'),
  noBet: l('베팅 없음', 'No bet'),
  blind: l('블라인드 · 콜 {c}', 'The blind · call {c}'),
  bet: l('베팅 {x} · 콜 {c}', 'Bet {x} · call {c}'),
  open: l('오픈 레이즈 {x} · 콜 {c}', 'Open raise {x} · call {c}'),
  reraise: l('{n}벳 {x} · 콜 {c}', '{n}-bet {x} · call {c}'),
  raise: l('레이즈 {x} · 콜 {c}', 'Raise {x} · call {c}'),
  askPrice: l('팟에 {p}, 콜은 {c}입니다. 이 콜이 본전이 되려면 승률이 몇 % 필요할까요?', 'There is {p} in the pot and a call costs {c}. What equity does the call need to break even?'),
  askSize: l('팟이 {p}일 때 상대가 {x}를 베팅했습니다. 팟의 몇 %일까요?', 'With {p} in the pot, the bet was {x}. What share of the pot is that?'),
  askOpen: l(
    '앞에서 모두 폴드했습니다. 아카데미의 예시 오픈 범위(6인 · 100BB)에서 {s}의 {h}는 범위 안일까요, 밖일까요?',
    'Everyone folded to you. In the academy’s example opening range (6-handed, 100 BB), is {h} from {s} in or out?',
  ),
  inRange: l('범위 안', 'In the range'),
  outRange: l('범위 밖', 'Out of the range'),
  right: l('정답입니다', 'Correct'),
  notRight: l('다시 볼 문제입니다', 'Not quite'),
  priceNote: l(
    '그 순간의 팟과 콜 금액만으로 낸 값입니다. 이후의 베팅이나 상대의 추가 행동은 넣지 않았습니다.',
    'From the pot and the call at that moment only. Later bets and what others might still do are left out.',
  ),
  sizeNote: l('기록된 베팅 금액을 베팅 직전의 팟으로 나눈 값입니다.', 'The recorded bet over the pot just before it.'),
  openNote: l(
    '아카데미가 가르치려고 만든 단순한 예시 범위이며 솔버 결과가 아닙니다. 상대와 테이블에 따라 알맞은 범위는 달라집니다.',
    'A simple range made up for teaching, not solver output. What fits depends on the opponents and the table.',
  ),
  rangeOf: l('{s}의 예시 오픈 범위', 'Example opening range from {s}'),
  learnMath: l('팟 오즈 배우기', 'Learn pot odds'),
  learnPosition: l('포지션과 오픈 배우기', 'Learn positions and opening'),
  choose: l('지금이라면 무엇을 하시겠어요?', 'What would you do now?'),
  chooseSub: l('채점하지 않습니다. 고르면 그때 한 선택을 보여 줍니다.', 'This is not marked. Choose, and you see what you did then.'),
  then: l('그때 한 선택', 'What you did then'),
  now: l('지금 고른 선택', 'What you chose now'),
  same: l('그때와 같은 선택입니다.', 'The same choice as then.'),
  other: l('그때와 다른 선택입니다. 무엇이 달라졌는지 떠올려 보세요.', 'A different choice. Think about what changed your mind.'),
  timedOut: l('(시간 초과)', '(timed out)'),
  prev: l('이전', 'Back'),
  next: l('다음', 'Next'),
  endTitle: l('이 핸드의 결정을 모두 보았습니다', 'That was every decision in this hand'),
  endScore: l('이번에 푼 {n}문제 중 {c}문제를 맞혔습니다.', 'You got {c} of the {n} questions right this time.'),
  endNone: l('이번에 답한 계산 문제가 없습니다.', 'You answered no questions with a mark this time.'),
  again: l('처음부터 다시', 'Start over'),
  replay: l('핸드 전체와 결과 보기', 'See the whole hand and its result'),
  otherHand: l('다른 핸드 고르기', 'Pick another hand'),
} as const;

const KIND: Record<OwnKind, L> = {
  price: l('필요 승률', 'Equity needed'),
  size: l('베팅 크기', 'Bet size'),
  open: l('예시 오픈 범위', 'Example opening range'),
};

/** One GET for a page: what came, or whether it is gone for good or may work if tried again. */
function useGet<T>(path: string) {
  const [state, setState] = useState<{ data: T | null; error: unknown }>({ data: null, error: null });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    setState({ data: null, error: null });
    const ac = new AbortController();
    api<T>(path, { signal: ac.signal }).then(
      (data) => !ac.signal.aborted && setState({ data, error: null }),
      (error: unknown) => !ac.signal.aborted && setState({ data: null, error }),
    );
    return () => ac.abort();
  }, [path, tries]);
  return { ...state, retry: useCallback(() => setTries((n) => n + 1), []) };
}

const link = 'jc-tap inline-flex min-h-11 items-center text-sm text-gold-300 hover:underline';
const row = 'jc-tap flex min-h-14 items-center gap-3 rounded-xl border border-white/10 bg-ink-850 px-3 py-2 hover:border-gold-500/50';

// ------------------------------------------------------------------ the member's record and hands

// Another member signed in in this browser starts these pages anew: nothing read for one stays on screen, or is answered,
// for the other.
export function GtoMinePage() {
  return <Mine key={useAuth().me?.id} />;
}

function Mine() {
  const tr = useTr();
  const { t, locale } = useI18n();
  const me = useAuth().me;
  const s = ownSummary(useGtoProgress(me?.id));
  const hands = useGet<HandSummaryDto[]>('/api/me/hands?limit=10');
  return (
    <div className="flex flex-col gap-5" data-testid="gto-mine">
      <section className="jc-panel flex flex-col gap-2 p-4 sm:p-6">
        <h1 className="text-lg font-bold text-gold-300">{tr(T.title)}</h1>
        <p className="text-sm leading-relaxed text-ink-200">{tr(T.what)}</p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-bold text-gold-300">{tr(T.record)}</h2>
        {s.answered === 0 ? (
          <p className="text-sm text-ink-300">{tr(T.noRecord)}</p>
        ) : (
          <dl className="grid max-w-md grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1 text-sm" data-testid="gto-mine-record">
            {OWN_KINDS.map((k) => (
              <div key={k} className="contents" data-kind={k}>
                <dt className="text-ink-300">{tr(KIND[k])}</dt>
                <dd className="tabular-nums text-ivory">{s.kinds[k].answered ? tr(T.score, { n: s.kinds[k].answered, c: s.kinds[k].right }) : tr(T.notYet)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {s.wrong.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-bold text-gold-300">
            {tr(T.wrong)} ({s.wrong.length})
          </h2>
          <p className="text-xs text-ink-400">{tr(T.wrongSub)}</p>
          <ul className="flex flex-col gap-2" data-testid="gto-mine-wrong">
            {s.wrong.map((w) => (
              <li key={w.id}>
                <Link to={`/academy/gto/mine/${encodeURIComponent(w.handId)}?at=${w.action}`} className={row} data-own={w.id}>
                  <Mark ok={false} className="size-5" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-ivory">{tr(KIND[w.kind])}</span>
                    <span className="block truncate text-xs text-ink-400">
                      {tr(T.hand, { n: w.hand })} · {t(`stage.${w.stage}` as MsgKey)} · {formatDate(w.at, locale)}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs font-semibold text-gold-300">{tr(T.retry)} →</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-2 pb-4">
        <h2 className="text-sm font-bold text-gold-300">{tr(T.recent)}</h2>
        <p className="text-xs text-ink-400">{tr(T.recentSub)}</p>
        {hands.error !== null ? (
          <LoadFailed onRetry={hands.retry} />
        ) : hands.data === null ? (
          <Loading />
        ) : hands.data.length === 0 ? (
          <p className="text-sm text-ink-300" data-testid="gto-mine-empty">
            {tr(T.none)}
          </p>
        ) : (
          <>
            <ul className="flex flex-col gap-2" data-testid="gto-mine-hands">
              {hands.data.map((h) => (
                <li key={h.id}>
                  <Link to={`/academy/gto/mine/${encodeURIComponent(h.id)}`} className={row} data-hand={h.id}>
                    <span className="w-16 shrink-0 text-sm font-bold text-ivory">{h.holeCards.length === 2 ? inHoleOrder(h.holeCards as Decision['board']).map(cardLabel).join(' ') : '—'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-ink-100">
                        {h.tableName} · {tr(T.hand, { n: h.handNumber })}
                      </span>
                      <span className="block truncate text-xs text-ink-400">{formatDate(h.endedAt, locale)}</span>
                    </span>
                    <span className="shrink-0 text-xs font-semibold text-gold-300">{tr(T.practise)} →</span>
                  </Link>
                </li>
              ))}
            </ul>
            <Link to="/me/hands" className={cx(link, 'self-start')}>
              {tr(T.all)} →
            </Link>
          </>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ one hand

export function GtoMineHandPage() {
  return <MineHand key={useAuth().me?.id} />;
}

function MineHand() {
  const { id = '' } = useParams();
  const tr = useTr();
  const me = useAuth().me;
  const { data, error, retry } = useGet<HandDetailDto>(`/api/me/hands/${encodeURIComponent(id)}`);
  if (isGone(error))
    return (
      <div className="jc-panel flex flex-col items-start gap-2 p-4 sm:p-6" data-testid="gto-mine-gone">
        <p className="text-sm text-ink-200">{tr(T.gone)}</p>
        <Link to="/academy/gto/mine" className={link}>
          {tr(T.toList)} →
        </Link>
      </div>
    );
  if (error !== null) return <LoadFailed onRetry={retry} />;
  if (!data || !me) return <Loading />;
  return <Practice key={data.id} hand={data} userId={me.id} />;
}

function Practice({ hand, userId }: { hand: HandDetailDto; userId: string }) {
  const tr = useTr();
  const loc = useLocation();
  const [params, setParams] = useSearchParams();
  const hero = hand.players.find((p) => p.isYou)?.seatIndex ?? null;
  const decisions = useMemo(() => decisionsOf(hand, buildReplay(hand, hero), hero), [hand, hero]);
  const questions = useMemo(() => decisions.map((d) => ownQuestions(hand.id, d, hand.bigBlind)), [decisions, hand]);
  // This run's answers (question → option) and choices (decision → action). Leaving the page ends the run.
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [chosen, setChosen] = useState<Record<number, Choice>>({});
  const top = useRef<HTMLDivElement>(null);
  const asked = params.get('at');
  const end = asked === 'end';
  const i = Math.max(0, decisions.findIndex((d) => String(d.action) === asked));

  // The way back to the hand's page (location.state) stays with the address. It is not handed on to the other pages:
  // from there, one step back is this page, not the hand.
  const go = (at: string) => {
    setParams({ at }, { replace: true, state: loc.state });
    top.current?.scrollIntoView({ block: 'start' });
  };
  const pick = (q: OwnQuestion, option: string) => {
    if (picks[q.id] !== undefined) return;
    const ok = option === q.answer;
    setPicks((x) => ({ ...x, [q.id]: option }));
    updateGto(userId, (p) => answerOwn(p, q.id, { hand: hand.handNumber, stage: decisions[i]!.stage }, ok, Date.now()));
    sound.play(ok ? 'correct' : 'wrong');
  };
  const clear = (ids: string[], action: number) => {
    setPicks((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !ids.includes(k))));
    setChosen((x) => Object.fromEntries(Object.entries(x).filter(([k]) => Number(k) !== action)));
  };

  if (decisions.length === 0)
    return (
      <div className="jc-panel flex flex-col items-start gap-2 p-4 sm:p-6" data-testid="gto-mine-none">
        <p className="text-sm text-ink-200">{tr(T.noDecision)}</p>
        <Link to="/academy/gto/mine" className={link}>
          {tr(T.otherHand)} →
        </Link>
      </div>
    );

  const d = decisions[i]!;
  const body = end ? (
    <End
      hand={hand}
      wrong={questions.flatMap((list, k) => list.filter((q) => picks[q.id] !== undefined && picks[q.id] !== q.answer).map((q) => ({ q, d: decisions[k]! })))}
      answered={questions.flat().filter((q) => picks[q.id] !== undefined).length}
      onRetry={(q, at) => {
        clear([q.id], at.action);
        go(String(at.action));
      }}
      onAgain={() => {
        setPicks({});
        setChosen({});
        go(String(decisions[0]!.action));
      }}
    />
  ) : (
    <DecisionView
      key={d.action}
      n={i + 1}
      d={d}
      hand={hand}
      questions={questions[i]!}
      picks={picks}
      onPick={pick}
      chosen={chosen[d.action] ?? null}
      onChoose={(c) => setChosen((x) => ({ ...x, [d.action]: c }))}
      onClear={() => clear(questions[i]!.map((q) => q.id), d.action)}
    />
  );
  return (
    <div ref={top} className="flex scroll-mt-20 flex-col gap-4 pb-4" data-testid="gto-mine-hand">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h1 className="text-lg font-bold text-gold-300">{tr(T.hand, { n: hand.handNumber })}</h1>
        <Link to="/academy/gto/mine" className={link}>
          {tr(T.otherHand)}
        </Link>
      </div>
      {body}
      {!end && (
        <nav className="flex items-center justify-between gap-3">
          <Button variant="ghost" className="min-h-11" disabled={i === 0} onClick={() => go(String(decisions[i - 1]!.action))}>
            ← {tr(T.prev)}
          </Button>
          <Button variant={chosen[d.action] ? 'gold' : 'outline'} className="min-h-11" onClick={() => go(i + 1 < decisions.length ? String(decisions[i + 1]!.action) : 'end')} data-testid="gto-mine-next">
            {tr(T.next)} →
          </Button>
        </nav>
      )}
    </div>
  );
}

function Fact({ label, testid, children }: { label: string; testid?: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-400">{label}</dt>
      <dd className="min-w-0 break-words tabular-nums text-ink-100" data-testid={testid}>
        {children}
      </dd>
    </>
  );
}

function DecisionView({
  n,
  d,
  hand,
  questions,
  picks,
  onPick,
  chosen,
  onChoose,
  onClear,
}: {
  n: number;
  d: Decision;
  hand: HandDetailDto;
  questions: OwnQuestion[];
  picks: Record<string, string>;
  onPick: (q: OwnQuestion, option: string) => void;
  chosen: Choice | null;
  onChoose: (c: Choice) => void;
  onClear: () => void;
}) {
  const tr = useTr();
  const { t, locale } = useI18n();
  const a = useAmounts(hand.bigBlind ?? 0);
  const spoken = useMemo(() => spokenAmounts(hand.actions), [hand]);
  const nameOf = (seat: number) => hand.players.find((p) => p.seatIndex === seat)?.nickname ?? `#${seat + 1}`;
  const stage = (s: string) => t(`stage.${s}` as MsgKey);
  const choice = (c: Choice) => t(`action.${c}` as MsgKey);
  const cls = handClass(d.cards);
  const made = describeCurrent(d.cards, d.board, locale, t);
  // One question at a time; the choice comes once they are answered.
  const open = questions.findIndex((q) => picks[q.id] === undefined);
  const shown = open < 0 ? questions : questions.slice(0, open + 1);
  const facing = () => {
    const f = d.facing;
    const c = a.fmt(d.toCall);
    if (!f) return d.toCall > 0 ? tr(T.blind, { c }) : tr(T.noBet);
    const x = a.fmt(f.to);
    if (f.kind === 'bet') return tr(T.bet, { x, c });
    if (d.stage !== 'preflop') return tr(T.raise, { x, c });
    return f.raises === 1 ? tr(T.open, { x, c }) : tr(T.reraise, { n: f.raises + 1, x, c });
  };
  const did = [choice(d.did), d.amount > 0 && a.fmt(d.amount), d.allIn && t('action.allin'), d.timedOut && tr(T.timedOut)].filter(Boolean).join(' ');
  return (
    <>
      <section className="jc-panel flex flex-col gap-3 p-4 sm:p-6" data-testid="gto-mine-spot" data-action={d.action}>
        <h2 className="text-sm font-bold text-ivory">
          {tr(T.decision, { n })} · {stage(d.stage)}
        </h2>
        <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
          {d.cards && <CardsView cards={inHoleOrder(d.cards)} label={tr(T.mine)} size="2.75rem" />}
          {d.board.length > 0 && <CardsView cards={d.board} label={tr(T.board)} size="2.75rem" />}
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
          <Fact label={tr(T.mine)}>{d.cards ? [cls, made].filter(Boolean).join(' · ') : tr(T.noCards)}</Fact>
          <Fact label={tr(T.position)}>{tr(T.handed, { p: d.position ?? tr(T.unclear), n: d.dealt })}</Fact>
          <Fact label={tr(T.live)}>{tr(T.people, { n: d.live })}</Fact>
          <Fact label={tr(T.pot)} testid="gto-mine-pot">
            {a.fmt(d.pot)}
          </Fact>
          <Fact label={tr(T.facing)} testid="gto-mine-facing">
            {facing()}
          </Fact>
          <Fact label={tr(T.stack)}>{a.fmt(d.stack)}</Fact>
        </dl>
        <div className="flex flex-col gap-1 text-sm" data-testid="gto-mine-before">
          <h3 className="text-xs font-semibold text-ink-400">{tr(T.soFar)}</h3>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            {actionsBefore(hand, d).map((s) => (
              <Fact key={s.stage} label={stage(s.stage)}>
                {s.at.length
                  ? s.at.map((k) => t(`replay.do.${hand.actions[k]!.type}` as MsgKey, { name: nameOf(hand.actions[k]!.seatIndex), amount: a.fmt(spoken[k]!) })).join(', ')
                  : tr(T.first)}
              </Fact>
            ))}
          </dl>
        </div>
      </section>

      {shown.map((q) => (
        <Question key={q.id} q={q} d={d} picked={picks[q.id] ?? null} onPick={(o) => onPick(q, o)} fmt={a.fmt} />
      ))}

      {open < 0 && (
        <section className="jc-panel flex flex-col gap-3 p-4 sm:p-6" data-testid="gto-mine-choice">
          <div>
            <h2 className="text-base font-semibold text-ivory">{tr(T.choose)}</h2>
            <p className="text-xs text-ink-400">{tr(T.chooseSub)}</p>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label={tr(T.choose)}>
            {d.options.map((c) => (
              <button
                key={c}
                type="button"
                disabled={chosen !== null}
                aria-pressed={chosen === c}
                data-choose={c}
                onClick={() => onChoose(c)}
                className={cx(
                  'jc-tap min-h-12 min-w-24 flex-1 rounded-xl border px-4 text-sm font-semibold',
                  chosen === c ? 'border-gold-400 text-gold-300' : chosen === null ? 'border-white/10 bg-ink-850 text-ivory hover:border-gold-500/50' : 'border-white/5 bg-ink-850/50 text-ink-400',
                )}
              >
                {choice(c)}
              </button>
            ))}
          </div>
          {chosen && (
            <div className="flex flex-col gap-2" role="status" data-testid="gto-mine-did">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                <Fact label={tr(T.now)}>{choice(chosen)}</Fact>
                <Fact label={tr(T.then)}>{did}</Fact>
              </dl>
              <p className="text-sm text-ink-200">{tr(chosen === d.did ? T.same : T.other)}</p>
            </div>
          )}
          {chosen && (
            <Button variant="ghost" className="min-h-11 self-start" onClick={onClear}>
              <RotateCcwIcon />
              {tr(T.retry)}
            </Button>
          )}
        </section>
      )}
    </>
  );
}

function Question({ q, d, picked, onPick, fmt }: { q: OwnQuestion; d: Decision; picked: string | null; onPick: (option: string) => void; fmt: (n: number) => string }) {
  const tr = useTr();
  const cls = handClass(d.cards) ?? '';
  const seat = (d.position ?? '') as OpenSeat;
  const odds = d.odds;
  const bet = d.facing;
  const prompt =
    q.kind === 'price'
      ? tr(T.askPrice, { p: fmt(odds!.pot), c: fmt(odds!.toCall) })
      : q.kind === 'size'
        ? tr(T.askSize, { p: fmt(bet!.potBefore), x: fmt(bet!.to) })
        : tr(T.askOpen, { s: seat, h: cls });
  const options = q.options.map((o) => ({ id: o.id, label: q.kind === 'open' ? (o.id === 'in' ? T.inRange : T.outRange) : l(`${o.value}%`, `${o.value}%`) }));
  const ok = picked === q.answer;
  const work = (): L[] => {
    if (q.kind === 'price') {
      const [p, c] = [fmt(odds!.pot), fmt(odds!.toCall)];
      return [
        l(`콜한 뒤의 팟: ${p} + ${c} = ${fmt(odds!.pot + odds!.toCall)}`, `The pot after the call: ${p} + ${c} = ${fmt(odds!.pot + odds!.toCall)}`),
        l(`내가 내는 몫: ${c} ÷ ${fmt(odds!.pot + odds!.toCall)} ≈ ${q.answer}%`, `Your share of it: ${c} ÷ ${fmt(odds!.pot + odds!.toCall)} ≈ ${q.answer}%`),
      ];
    }
    const sum = `${fmt(bet!.to)} ÷ ${fmt(bet!.potBefore)} ≈ ${q.answer}%`;
    return [l(`베팅 ÷ 베팅 직전의 팟: ${sum}`, `The bet over the pot before it: ${sum}`)];
  };
  return (
    <section className="jc-panel flex flex-col gap-3 p-4 sm:p-6" data-testid="gto-mine-question" data-kind={q.kind}>
      <div className="text-xs font-semibold text-ink-400">{tr(KIND[q.kind])}</div>
      <p className="text-base font-semibold leading-relaxed text-ivory">{prompt}</p>
      <OptionList options={options} answer={q.answer} picked={picked} onPick={onPick} label={prompt} />
      {picked !== null && (
        <div className="flex flex-col gap-2" data-testid="gto-mine-feedback">
          <p role="status" className={cx('flex items-center gap-2 text-sm font-bold', ok ? 'text-success-soft' : 'text-danger-soft')}>
            <Mark ok={ok} className="size-5" />
            {tr(ok ? T.right : T.notRight)}
          </p>
          {q.kind === 'open' ? (
            <>
              <RangeGrid range={parseRange(OPEN_RANGES[seat])} selected={cls} label={tr(T.rangeOf, { s: seat })} testid="gto-mine-range" />
              <p className="text-center text-xs text-ink-400">
                {tr(T.rangeOf, { s: seat })} · {OPEN_SPOT.players}-max · 100BB
              </p>
              <Note accuracy="example">{T.openNote}</Note>
              <Link to="/academy/gto/position" className={cx(link, 'self-start')}>
                {tr(T.learnPosition)} →
              </Link>
            </>
          ) : (
            <>
              <Steps lines={work()} />
              <Note accuracy="exact">{q.kind === 'price' ? T.priceNote : T.sizeNote}</Note>
              <Link to="/academy/gto/math?step=0" className={cx(link, 'self-start')}>
                {tr(T.learnMath)} →
              </Link>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function End({
  hand,
  answered,
  wrong,
  onRetry,
  onAgain,
}: {
  hand: HandDetailDto;
  answered: number;
  wrong: { q: OwnQuestion; d: Decision }[];
  onRetry: (q: OwnQuestion, d: Decision) => void;
  onAgain: () => void;
}) {
  const tr = useTr();
  const { t } = useI18n();
  return (
    <section className="jc-panel flex flex-col gap-3 p-4 sm:p-6" data-testid="gto-mine-end">
      <h2 className="text-base font-bold text-ivory">{tr(T.endTitle)}</h2>
      <p role="status" className="text-sm text-ink-200">
        {answered ? tr(T.endScore, { n: answered, c: answered - wrong.length }) : tr(T.endNone)}
      </p>
      {wrong.length > 0 && (
        <ul className="flex flex-col gap-2">
          {wrong.map(({ q, d }) => (
            <li key={q.id}>
              <button type="button" className={cx(row, 'w-full text-left')} onClick={() => onRetry(q, d)} data-own={q.id}>
                <Mark ok={false} className="size-5" />
                <span className="min-w-0 flex-1 text-sm text-ivory">
                  {tr(KIND[q.kind])} · {t(`stage.${d.stage}` as MsgKey)}
                </span>
                <span className="shrink-0 text-xs font-semibold text-gold-300">{tr(T.retry)} →</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="outline" className="min-h-11" onClick={onAgain}>
          <RotateCcwIcon />
          {tr(T.again)}
        </Button>
        <Link to={`/me/hands/${encodeURIComponent(hand.id)}`} className={link}>
          {tr(T.replay)} →
        </Link>
      </div>
    </section>
  );
}
