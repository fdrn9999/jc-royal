// My stays at the cash tables: the list (/me/sessions) and one stay's report (/me/sessions/:id).
import { PLAY_SESSIONS_MAX, PLAY_SESSIONS_PAGE, type PlaySessionDto, type PlaySessionListDto, type PlaySessionReportDto } from '@jc/types';
import { Button, Empty } from '@jc/ui';
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigationType, useParams } from 'react-router';
import { SessionReport, SessionRow } from '../components/PlaySession';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useBack } from '../lib/back';
import { useI18n } from '../lib/i18n';
import { sessionText } from '../lib/playSessions';
import { useKeptScroll } from '../lib/scroll';

/** How many sessions were on the list, by history entry: coming back to it reads as many again. */
const shown = new Map<string, number>();

function Head({ title, back, to, onBack }: { title: string; back: string; to: string; onBack?: (e: MouseEvent) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h1 className="text-xl font-bold text-ivory">{title}</h1>
      <Link to={to} onClick={onBack} className="jc-tap -my-2.5 inline-flex min-h-11 items-center text-sm text-gold-300 hover:underline">
        ← {back}
      </Link>
    </div>
  );
}

function Failed({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-3 py-8 text-center">
      <p role="alert" className="text-sm text-ink-300">
        {children}
      </p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        {t('common.retry')}
      </Button>
    </div>
  );
}

function useFailText() {
  const { err, locale } = useI18n();
  return (x: unknown) => (x instanceof ApiError && x.code === 'rate_limited' ? err(x.code) : sessionText(locale)('loadFailed'));
}

/** Another member signed in meanwhile (another tab): their own list, and nothing of the member before. */
export function PlaySessionsPage() {
  return <SessionList key={useAuth().me?.id} />;
}

/** The newest `count` sessions; one answer of the server holds PLAY_SESSIONS_MAX at most. */
async function firstSessions(count: number, signal: AbortSignal): Promise<PlaySessionListDto> {
  const sessions: PlaySessionDto[] = [];
  let more = true;
  while (more && sessions.length < count) {
    const last = sessions.at(-1);
    const page = await api<PlaySessionListDto>(
      `/api/me/play-sessions?limit=${Math.min(PLAY_SESSIONS_MAX, count - sessions.length)}${last ? `&before=${encodeURIComponent(last.id)}` : ''}`,
      { signal },
    );
    sessions.push(...page.sessions);
    more = page.more;
  }
  return { sessions, more };
}

function SessionList() {
  const { t, locale } = useI18n();
  const m = sessionText(locale);
  const failText = useFailText();
  const { key } = useLocation();
  const back = useNavigationType() === 'POP';
  const [count] = useState(() => (back ? Math.max(PLAY_SESSIONS_PAGE, shown.get(key) ?? 0) : PLAY_SESSIONS_PAGE));
  const [list, setList] = useState<PlaySessionDto[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    setError(null);
    firstSessions(count, ac.signal).then(
      (page) => {
        setList(page.sessions);
        setMore(page.more);
      },
      (x: unknown) => {
        if (!ac.signal.aborted) setError(x);
      },
    );
    return () => ac.abort();
  }, [count, tries]);
  useEffect(() => {
    if (list) shown.set(key, list.length);
  }, [list, key]);
  useKeptScroll(list !== null);

  async function loadMore() {
    setBusy(true);
    setError(null);
    try {
      const page = await api<PlaySessionListDto>(`/api/me/play-sessions?before=${encodeURIComponent(list![list!.length - 1]!.id)}`);
      setList((l) => [...(l ?? []), ...page.sessions]);
      setMore(page.more);
    } catch (x) {
      setError(x);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Head title={m('title')} back={t('nav.me')} to="/me" />
      <p className="-mt-3 text-sm text-ink-300">{m('what')}</p>
      {list === null ? (
        error ? (
          <Failed onRetry={() => setTries((n) => n + 1)}>{failText(error)}</Failed>
        ) : (
          <Empty>{t('common.loading')}</Empty>
        )
      ) : list.length === 0 ? (
        <Empty>
          <p>{m('empty')}</p>
          <Link to="/" className="mt-2 inline-flex min-h-11 items-center text-gold-300 hover:underline">
            {m('toLobby')} →
          </Link>
        </Empty>
      ) : (
        <div>
          <ul className="divide-y divide-white/5" data-testid="session-list">
            {list.map((s) => (
              <SessionRow key={s.id} session={s} />
            ))}
          </ul>
          {error ? (
            <Failed onRetry={() => void loadMore()}>{failText(error)}</Failed>
          ) : (
            more && (
              <div className="mt-4 flex justify-center">
                <Button size="sm" variant="outline" loading={busy} onClick={() => void loadMore()} data-testid="sessions-more">
                  {m('more')}
                </Button>
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}

/** Another member, or another session (the browser's list of visited pages leads straight there): a page of its own. */
export function PlaySessionPage() {
  const { id = '' } = useParams();
  return <OneSession key={`${useAuth().me?.id} ${id}`} id={id} />;
}

function OneSession({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const m = sessionText(locale);
  const failText = useFailText();
  const toList = useBack(/^\/me\/sessions$/, '/me/sessions');
  const [report, setReport] = useState<PlaySessionReportDto | null>(null);
  const [error, setError] = useState<unknown>(null);

  const [tries, setTries] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    api<PlaySessionReportDto>(`/api/me/play-sessions/${encodeURIComponent(id)}`, { signal: ac.signal }).then(setReport, (x: unknown) => {
      if (!ac.signal.aborted) setError(x);
    });
    return () => ac.abort();
  }, [id, tries]);
  const again = () => {
    setError(null);
    setTries((n) => n + 1);
  };
  useKeptScroll(report !== null);

  return (
    <div className="flex flex-col gap-6">
      <Head title={t('me.sessionReport')} back={m('title')} to={toList.to} onBack={toList.onClick} />
      {report ? (
        <SessionReport report={report} />
      ) : !error ? (
        <Empty>{t('common.loading')}</Empty>
      ) : error instanceof ApiError && error.status === 404 ? (
        <Empty>{m('notFound')}</Empty>
      ) : (
        <Failed onRetry={again}>{failText(error)}</Failed>
      )}
    </div>
  );
}
