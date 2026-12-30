/**
 * All of the member's notes about other players (My Page → player notes), the last changed first, searched by nickname or
 * memo and narrowed by colour. The server filters and pages (GET /api/me/player-notes); the filters live in the address so
 * back and reload keep them. Loaded on demand, so the text lives here.
 */
import { NOTE_COLORS, type NoteColor, type PlayerNoteDto, type PlayerNoteListDto, type PlayerNoteRowDto } from '@jc/types';
import { Button, createTranslator, cx, Empty, Field, formatDate, Input, Panel, PencilIcon } from '@jc/ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router';
import { Loading, LoadFailed } from '../components/Loading';
import { colorName, NoteMark, noteLabel } from '../components/NoteMark';
import { PlayerNoteEditor } from '../components/PlayerNote';
import { Avatar } from '../components/Social';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { draftOf, keepDraft, noteChanged, notesApi, onNoteChanged, readNote, readSettled, saveInTurn } from '../lib/playerNotes';
import { useKeptScroll } from '../lib/scroll';

const ko = {
  title: '플레이어 메모',
  intro: '다른 플레이어에 대해 적어 둔 메모입니다. 나만 볼 수 있고, 로그인한 모든 기기에서 같습니다.',
  search: '닉네임이나 메모 검색',
  color: '색',
  all: '전체',
  reset: '초기화',
  empty: '아직 메모가 없습니다. 테이블에서 플레이어를 눌러 색을 표시하거나 메모를 남겨 보세요.',
  noMatch: '조건에 맞는 메모가 없습니다.',
  colorOnly: '메모 없이 색만 표시했습니다.',
  unsaved: '저장하지 않은 메모가 있습니다.',
  edit: '수정',
  editOf: '{name} 메모 수정',
  done: '닫기',
  remove: '삭제',
  removeOf: '{name} 메모 삭제',
  confirm: '이 플레이어에게 남긴 색과 메모를 모두 지울까요?',
  cancel: '취소',
  removeFailed: '지우지 못했습니다. 다시 시도해 주세요.',
  removed: '{name} 메모를 지웠습니다.',
  more: '더 보기',
  moreFailed: '더 불러오지 못했습니다.',
};
const en: Record<keyof typeof ko, string> = {
  title: 'Player notes',
  intro: 'What you wrote down about other players. Only you can see it, on every device you sign in to.',
  search: 'Search nicknames and memos',
  color: 'Colour',
  all: 'All',
  reset: 'Reset',
  empty: 'No notes yet. Select a player at a table to mark them with a colour or write a memo.',
  noMatch: 'No notes match.',
  colorOnly: 'Marked with a colour, no memo.',
  unsaved: 'You have an unsaved memo.',
  edit: 'Edit',
  editOf: 'Edit the note about {name}',
  done: 'Close',
  remove: 'Delete',
  removeOf: 'Delete the note about {name}',
  confirm: 'Delete the colour and the memo you left for this player?',
  cancel: 'Cancel',
  removeFailed: 'Could not delete. Please try again.',
  removed: 'Deleted the note about {name}.',
  more: 'Show more',
  moreFailed: 'Could not load more.',
};
const tr = createTranslator({ ko, en });

const PAGE = 20;
/** What the server answers at most in one page, and the longest search it takes (PlayerNoteQuerySchema). */
const PAGE_MAX = 50;
const WORDS_MAX = 50;
/** Per history entry: how many notes the list showed, so coming back shows as many. */
const shown = new Map<string, number>();

const isColor = (c: string | null): c is NoteColor => (NOTE_COLORS as readonly (string | null)[]).includes(c);

/** The API query for the filters in the address (paging left out). */
export function noteQuery(p: URLSearchParams): URLSearchParams {
  const q = new URLSearchParams();
  const words = (p.get('q') ?? '').trim().slice(0, WORDS_MAX);
  if (words) q.set('q', words);
  const color = p.get('color');
  if (isColor(color)) q.set('color', color);
  q.set('limit', String(PAGE));
  return q;
}

/** The list with the note about `id` as it is by now, where it stood; also one with nothing left (NoteRow's onEmpty). */
export const withNote = (list: PlayerNoteRowDto[], id: string, note: PlayerNoteDto) =>
  list.map((r) => (r.user.id === id ? { ...r, note } : r));

interface Listed {
  query: string;
  rows: PlayerNoteRowDto[];
  /** Where the next page starts: the last row as the server sent it, since an edit here gives a row a new time. */
  next: { before: string; beforeId: string } | null;
}

/** One member's list: when another signs in, in another tab, nothing of it stays. */
export function PlayerNotesPage() {
  const { me } = useAuth();
  return me && <NotesOf key={me.id} me={me.id} />;
}

function NotesOf({ me }: { me: string }) {
  const { t, err, locale } = useI18n();
  const m = tr(locale);
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => noteQuery(params).toString(), [params]);
  const { key } = useLocation();
  const back = useNavigationType() === 'POP';
  const [again] = useState(() => ({ query, n: back ? Math.max(PAGE, shown.get(key) ?? PAGE) : PAGE }));
  /** Ends when the list is asked for anew: what was still on its way to the one before is dropped. */
  const asked = useRef<AbortSignal>(undefined);
  const [list, setList] = useState<Listed | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  /** A new search box: words typed a moment before the reset are not searched for after it. */
  const [resets, setResets] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const filtered = query !== `limit=${PAGE}`;
  const color = params.get('color');
  const rows = useCallback((change: (r: PlayerNoteRowDto[]) => PlayerNoteRowDto[]) => setList((l) => l && { ...l, rows: change(l.rows) }), []);
  useEffect(() => onNoteChanged(me, (id, note) => rows((l) => withNote(l, id, note))), [me, rows]);

  /** The next `n` notes after `after`, in as many requests as the server's longest page asks for. */
  const load = useCallback(
    (after: Listed['next'], n: number, signal?: AbortSignal): Promise<Listed> => readSettled(me, async () => {
      const found: PlayerNoteRowDto[] = [];
      let next = after;
      do {
        const q = new URLSearchParams(query);
        q.set('limit', String(Math.min(PAGE_MAX, n - found.length)));
        if (next) for (const [k, v] of Object.entries(next)) q.set(k, v);
        const page = await notesApi<PlayerNoteListDto>(me, `?${q}`, { signal });
        found.push(...page.notes);
        const last = page.notes[page.notes.length - 1];
        next = page.more && last ? { before: String(last.note.updatedAt), beforeId: last.user.id } : null;
      } while (next && found.length < n);
      return { query, rows: found, next };
    }),
    [me, query],
  );
  // The list stays while the next words are searched, so typing does not make it flash.
  useEffect(() => {
    const ac = new AbortController();
    asked.current = ac.signal;
    setFailed(false);
    setProblem(null);
    load(null, query === again.query ? again.n : PAGE, ac.signal).then(
      (l) => !ac.signal.aborted && setList(l),
      () => !ac.signal.aborted && setFailed(true),
    );
    return () => ac.abort();
  }, [load, query, again, attempt]);
  useEffect(() => {
    if (list) shown.set(key, list.rows.length);
  }, [list, key]);
  useKeptScroll(list !== null);

  async function loadMore() {
    if (!list?.next) return;
    const signal = asked.current;
    setLoadingMore(true);
    setProblem(null);
    try {
      const page = await load(list.next, PAGE, signal);
      if (signal?.aborted) return;
      setList((l) => l && { ...page, rows: [...l.rows, ...page.rows.filter((r) => !l.rows.some((x) => x.user.id === r.user.id))] });
    } catch (x) {
      if (!signal?.aborted) setProblem(x instanceof ApiError && x.code === 'rate_limited' ? err(x.code) : m('moreFailed'));
    } finally {
      setLoadingMore(false);
    }
  }

  const set = useCallback(
    (k: 'q' | 'color', v: string | null) =>
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          if (v) n.set(k, v);
          else n.delete(k);
          return n;
        },
        // Not in a transition: the controls show the new value at once instead of the old one for a moment.
        { replace: true, flushSync: true },
      ),
    [setParams],
  );

  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h1 ref={heading} tabIndex={-1} className="text-xl font-bold text-ivory focus:outline-none">{m('title')}</h1>
          <Link to="/me" className="jc-tap -my-2.5 inline-flex min-h-11 items-center text-sm text-gold-300 hover:underline">
            ← {t('nav.me')}
          </Link>
        </div>
        <p className="mt-1 text-sm text-ink-300">{m('intro')}</p>
      </div>
      <Panel>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
          <Words key={resets} value={params.get('q') ?? ''} label={m('search')} onChange={(v) => set('q', v)} />
          <div role="group" aria-label={m('color')} className="-mx-1 flex flex-wrap">
            {[null, ...NOTE_COLORS].map((c) => {
              const on = c === (isColor(color) ? color : null);
              return (
                <button
                  key={c ?? 'all'}
                  type="button"
                  aria-pressed={on}
                  aria-label={c ? colorName(locale, c) : undefined}
                  title={c ? colorName(locale, c) : undefined}
                  onClick={() => set('color', c)}
                  className={cx(
                    'grid h-11 min-w-11 place-items-center rounded-lg border text-xs font-semibold focus-visible:outline-2 focus-visible:outline-gold-400',
                    on ? 'border-gold-500 bg-white/8 text-gold-300' : 'border-transparent text-ink-200 hover:bg-white/5',
                  )}
                  data-testid={`notes-color-${c ?? 'all'}`}
                >
                  {c ? <NoteMark color={c} className="size-5" /> : m('all')}
                </button>
              );
            })}
          </div>
          {filtered && (
            <button
              type="button"
              className="jc-tap inline-flex min-h-11 items-center self-start text-xs text-gold-300 hover:underline sm:self-end"
              onClick={() => {
                setParams(new URLSearchParams(), { replace: true, flushSync: true });
                setResets((n) => n + 1);
                // The button goes away with the filters.
                heading.current?.focus();
              }}
              data-testid="notes-reset"
            >
              {m('reset')}
            </button>
          )}
        </div>
      </Panel>
      <Panel>
        <p className="sr-only" role="status">{said}</p>
        {failed ? (
          <LoadFailed onRetry={() => setAttempt((a) => a + 1)} testId="notes-failed" />
        ) : !list ? (
          <Loading />
        ) : (
          <div aria-busy={list.query !== query} className={cx(list.query !== query && 'opacity-60')}>
            {list.rows.length === 0 ? (
              <div data-testid="notes-empty">
                <Empty>{filtered ? m('noMatch') : m('empty')}</Empty>
              </div>
            ) : (
              <ul className="divide-y divide-white/5" aria-label={m('title')} data-testid="notes-list">
                {list.rows.map((r) => (
                  <NoteRow
                    key={r.user.id}
                    me={me}
                    row={r}
                    onEmpty={(here) => {
                      if (here) heading.current?.focus();
                      rows((l) => l.filter((x) => x.user.id !== r.user.id));
                    }}
                    onDeleted={() => {
                      rows((l) => l.filter((x) => x.user.id !== r.user.id));
                      setSaid(m('removed', { name: r.user.nickname }));
                      heading.current?.focus();
                    }}
                  />
                ))}
              </ul>
            )}
            {problem && <p className="mt-3 text-center text-sm text-danger" role="alert">{problem}</p>}
            {list.next && (
              <div className="mt-3 flex justify-center">
                <Button size="sm" variant="outline" className="min-h-11" loading={loadingMore} disabled={list.query !== query} onClick={() => void loadMore()} data-testid="notes-more">
                  {problem ? t('common.retry') : m('more')}
                </Button>
              </div>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}

/** The search box: the address (and so the server) follows a moment after the last key. */
function Words({ value, label, onChange }: { value: string; label: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  // Changed from outside (the reset, back and forward): the box follows.
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);
  useEffect(() => {
    const words = text.trim();
    if (words === sent.current.trim()) return;
    const h = setTimeout(() => {
      sent.current = words;
      onChange(words);
    }, 350);
    return () => clearTimeout(h);
  }, [text, onChange]);
  return (
    <div className="min-w-0 sm:flex-1">
      <Field label={label}>
        {(id) => <Input id={id} type="search" value={text} maxLength={WORDS_MAX} onChange={(e) => setText(e.target.value)} data-testid="notes-search" />}
      </Field>
    </div>
  );
}

/** One note: the player, the colour and the memo; edited in place, deleted after a second press. */
export function NoteRow({ me, row, onEmpty, onDeleted }: {
  me: string;
  row: PlayerNoteRowDto;
  /** Nothing is left in the note, and its editor is closed. `here`: the focus is in the row. */
  onEmpty: (here: boolean) => void;
  onDeleted: () => void;
}) {
  const { locale } = useI18n();
  const m = tr(locale);
  const { user, note } = row;
  // The list as it is asked for now: where the profile's back leads.
  const { pathname, search } = useLocation();
  const [mode, setMode] = useState<'read' | 'edit' | 'delete'>('read');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // The button that closes the editor or the question goes away with it: the focus returns to the one that opened it.
  const editClosed = useRef(false);
  const item = useRef<HTMLLIElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);

  // With text not saved yet the row stays, also with nothing left in the note: it is where that text is found again.
  useLayoutEffect(() => {
    if (mode !== 'edit' && note.color === null && note.memo === null && !draftOf(me, user.id)) onEmpty(!!item.current?.contains(document.activeElement));
  }, [mode, note]);
  async function remove() {
    setBusy(true);
    setFailed(false);
    try {
      const { newer } = await saveInTurn(me, user.id, () => notesApi(me, `/${encodeURIComponent(user.id)}`, { method: 'DELETE' }), () => readNote(me, user.id));
      keepDraft(me, user.id, null);
      noteChanged(me, user.id, newer ?? { color: null, memo: null, rev: 0, updatedAt: null });
      if (!newer || (newer.color === null && newer.memo === null)) return onDeleted();
      // Written again elsewhere since: that note stays, as it is.
      setBusy(false);
      setMode('read');
      removeButton.current?.focus();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <li ref={item} className="flex flex-col gap-2 py-3" data-testid="note-row">
      <div className="flex items-center gap-3">
        <Avatar user={user} size="size-9" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Link to={`/players/${encodeURIComponent(user.id)}`} state={{ from: pathname + search }} className="jc-tap -my-3 min-w-11 truncate py-3 font-semibold text-ivory hover:underline">{user.nickname}</Link>
            {note.color && <NoteMark color={note.color} label={noteLabel(locale, note.color)} className="size-3.5" />}
          </div>
          {note.updatedAt !== null && <p className="text-xs text-ink-400">{formatDate(note.updatedAt, locale)}</p>}
        </div>
        {mode === 'edit' ? (
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11"
            onClick={() => {
              editClosed.current = true;
              setMode('read');
            }}
            data-testid="note-done"
          >
            {m('done')}
          </Button>
        ) : (
          <div className="flex shrink-0 gap-1">
            <Button
              ref={(el) => {
                if (!el || !editClosed.current) return;
                editClosed.current = false;
                el.focus();
              }}
              size="sm"
              variant="ghost"
              className="min-h-11"
              aria-label={m('editOf', { name: user.nickname })}
              onClick={() => setMode('edit')}
              data-testid="note-edit"
            >
              <PencilIcon className="size-4" />
              {m('edit')}
            </Button>
            <Button ref={removeButton} size="sm" variant="ghost" className="min-h-11" aria-label={m('removeOf', { name: user.nickname })} aria-expanded={mode === 'delete'} onClick={() => setMode(mode === 'delete' ? 'read' : 'delete')} data-testid="note-delete">
              {m('remove')}
            </Button>
          </div>
        )}
      </div>
      {mode === 'edit' ? (
        <PlayerNoteEditor me={me} player={user} note={note} writing />
      ) : (
        <>
          <p className={cx('max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm', note.memo ? 'text-ink-100' : 'text-ink-400')} data-testid="note-text">{note.memo ?? m('colorOnly')}</p>
          {draftOf(me, user.id) && <p className="text-xs text-gold-300">{m('unsaved')}</p>}
        </>
      )}
      {mode === 'delete' && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={m('removeOf', { name: user.nickname })}>
          <p className="min-w-0 basis-full text-sm text-ink-200">{m('confirm')}</p>
          <Button size="sm" variant="danger" className="min-h-11" loading={busy} onClick={() => void remove()} data-testid="note-delete-confirm">
            {m('remove')}
          </Button>
          <Button size="sm" variant="ghost" className="min-h-11" disabled={busy} onClick={() => { setMode('read'); removeButton.current?.focus(); }} data-testid="note-delete-cancel">
            {m('cancel')}
          </Button>
          {failed && <p className="text-xs text-danger" role="alert">{m('removeFailed')}</p>}
        </div>
      )}
    </li>
  );
}
