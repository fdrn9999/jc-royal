/**
 * The member's own note about another player (docs/SOCIAL.md "플레이어 메모"): a colour, saved with the press, and a memo with
 * its save button. Only its writer ever gets it from the server. On the player's card, their page and the list of notes.
 * Loaded on demand, so the text lives here.
 */
import { NOTE_COLORS, PLAYER_MEMO_MAX, type NoteColor, type PlayerNoteDto } from '@jc/types';
import { Button, createTranslator, cx, PencilIcon, Spinner } from '@jc/ui';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { conflictFound, discardDraft, keptDraft, memoSaved, noteHeard, openNote, overSeen, takeSaved, typed, unsaved, type NoteEdit } from '../lib/noteEdit';
import { draftOf, keepDraft, noteChanged, notesApi, onNoteChanged, readInTurn, readNote, saveInTurn } from '../lib/playerNotes';
import { colorName, NoteMark } from './NoteMark';

const ko = {
  title: '내 메모',
  private: '나만 볼 수 있습니다.',
  colors: '색 표시',
  write: '메모 쓰기',
  edit: '메모 고치기',
  memo: '{name}에 대한 메모',
  placeholder: '이 플레이어에 대해 적어 두세요.',
  save: '메모 저장',
  saving: '저장 중…',
  cancel: '취소',
  saved: '저장했습니다.',
  unsaved: '저장하지 않은 메모가 있습니다.',
  failed: '저장하지 못했습니다. 다시 시도해 주세요.',
  loadFailed: '메모를 불러오지 못했습니다.',
  retry: '다시 시도',
  conflict: '다른 기기나 창에서 메모가 바뀌었습니다. 작성 중인 내용은 그대로 두었습니다. 저장하면 아래 메모를 바꿉니다.',
  takeSaved: '저장된 메모 불러오기',
  noMemo: '(메모 없음)',
  limit: '메모를 남길 수 있는 플레이어 수가 가득 찼습니다. 쓰지 않는 메모를 지워 주세요.',
  gone: '이 플레이어에게는 메모를 남길 수 없습니다.',
};
const en: Record<keyof typeof ko, string> = {
  title: 'My note',
  private: 'Only you can see this.',
  colors: 'Colour mark',
  write: 'Write a memo',
  edit: 'Edit memo',
  memo: 'Memo about {name}',
  placeholder: 'Write down what you know about this player.',
  save: 'Save memo',
  saving: 'Saving…',
  cancel: 'Cancel',
  saved: 'Saved.',
  unsaved: 'You have an unsaved memo.',
  failed: 'Could not save. Please try again.',
  loadFailed: 'The note did not load.',
  retry: 'Try again',
  conflict: 'The memo changed on another device or tab. Your draft is kept. Saving replaces the memo below.',
  takeSaved: 'Load the saved memo',
  noMemo: '(no memo)',
  limit: 'You have notes about as many players as you can. Delete one you no longer need.',
  gone: 'You cannot keep a note about this player.',
};
const tr = createTranslator({ ko, en });

interface Of {
  /** The member writing. */
  me: string;
  player: { id: string; nickname: string };
}

/** With its heading (`as`: its level where it stands), read from the server when it opens (or given: `initial`). */
export function PlayerNote({ initial, as: Heading = 'h3', ...of }: Of & { initial?: PlayerNoteDto; as?: 'h2' | 'h3' }) {
  const { locale } = useI18n();
  const m = tr(locale);
  const [note, setNote] = useState<PlayerNoteDto | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const heading = useId();
  const { me } = of;
  const { id } = of.player;
  useEffect(() => {
    if (initial) return;
    const card = new AbortController();
    const { signal } = card;
    setNote(null);
    setFailed(false);
    readInTurn(me, id, () => readNote(me, id, { signal })).then(
      (n) => {
        // What a closed card had asked for may be older than what was saved since.
        if (signal.aborted) return;
        noteChanged(me, id, n);
        setNote(n);
      },
      () => {
        if (!signal.aborted) setFailed(true);
      },
    );
    return () => card.abort();
  }, [me, id, initial, attempt]);
  return (
    <section className="flex flex-col gap-2" aria-labelledby={heading} data-testid="player-note">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <Heading id={heading} className={cx('font-semibold text-ivory', Heading === 'h2' ? 'text-[15px]' : 'text-sm')}>{m('title')}</Heading>
        <p className="text-xs text-ink-400">{m('private')}</p>
      </div>
      {failed ? (
        <div className="flex items-center gap-3 text-sm text-ink-200" role="alert" data-testid="note-load-failed">
          <span>{m('loadFailed')}</span>
          <Button size="sm" variant="outline" onClick={() => setAttempt((a) => a + 1)}>{m('retry')}</Button>
        </div>
      ) : note ? (
        <PlayerNoteEditor key={id} {...of} note={note} />
      ) : (
        <div className="grid min-h-22 place-items-center"><Spinner className="size-5 text-gold-400" /></div>
      )}
    </section>
  );
}

/**
 * The colours and the memo of a note already read. One request at a time, so no answer is older than the one shown; the
 * answers to an editor of this note closed meanwhile are heard too. `writing`: opened by a press on 'edit', so it starts
 * in the memo's box.
 */
export function PlayerNoteEditor({ me, player, note, writing: asked = false }: Of & { note: PlayerNoteDto; writing?: boolean }) {
  const { locale, err } = useI18n();
  const m = tr(locale);
  const [edit, setEdit] = useState(() => openNote(note, draftOf(me, player.id)));
  const [writing, setWriting] = useState(() => asked || unsaved(edit));
  const [busy, setBusy] = useState<'color' | 'memo' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // What an answer meets when it lands: the text of then, not of when the request went out.
  const now = useRef(edit);
  /** The note as last heard from the server: the colour a refused one goes back to. */
  const known = useRef(note);
  const picking = useRef(false);
  const live = useRef(true);
  /** The memo's box opened by a press takes the focus; closed, the press's button gets it back. */
  const focus = useRef<'box' | 'button' | null>(asked ? 'box' : null);
  const boxId = useId();
  const dirty = unsaved(edit);

  useLayoutEffect(() => {
    live.current = true;
    const stop = onNoteChanged(me, (id, n, over) => {
      if (id === player.id) hear(n, over);
    });
    return () => {
      live.current = false;
      stop();
    };
  }, [me, player.id]);
  // Read again by the card or the list around it: another device may have changed it.
  useLayoutEffect(() => {
    if (note !== known.current) hear(note);
  }, [note]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function hear(n: PlayerNoteDto, over?: number) {
    known.current = n;
    const next = noteHeard(now.current, n, over);
    // The colour just pressed stays until its own answer.
    change(picking.current ? { ...next, color: now.current.color } : next);
  }
  function change(next: NoteEdit) {
    now.current = next;
    setEdit(next);
    // A card closed meanwhile may be open again with more typed: its text is that card's to keep.
    if (live.current) keepDraft(me, player.id, keptDraft(next));
  }
  const put = (body: { color: NoteColor | null } | { memo: string; rev: number }) =>
    notesApi<PlayerNoteDto>(me, `/${encodeURIComponent(player.id)}`, { method: 'PUT', body });
  function why(x: unknown) {
    const code = x instanceof ApiError ? x.code : 'internal';
    return code === 'note_limit' ? m('limit') : code === 'player_not_found' ? m('gone') : code === 'internal' ? m('failed') : err(code);
  }

  async function pick(c: NoteColor) {
    if (busy) return;
    const color = now.current.color === c ? null : c;
    picking.current = true;
    change({ ...now.current, color });
    setBusy('color');
    setProblem(null);
    setSaved(false);
    try {
      const { answer, newer } = await saveInTurn(me, player.id, () => put({ color }), () => readNote(me, player.id));
      picking.current = false;
      noteChanged(me, player.id, newer ?? answer);
    } catch (x) {
      picking.current = false;
      change({ ...now.current, color: known.current.color });
      setProblem(why(x));
    } finally {
      setBusy(null);
    }
  }
  async function saveMemo() {
    if (busy) return;
    change(overSeen(now.current));
    const sent = now.current.draft;
    setBusy('memo');
    setProblem(null);
    setSaved(false);
    let over = 0;
    try {
      const send = () => {
        // When its turn comes: a save sent before it may have been answered since the press.
        over = (live.current ? now.current : (draftOf(me, player.id) ?? now.current)).rev;
        return put({ memo: sent, rev: over });
      };
      const { answer, newer } = await saveInTurn(me, player.id, send, () => readNote(me, player.id));
      if (live.current) change(memoSaved(now.current, sent, answer));
      noteChanged(me, player.id, answer, live.current ? undefined : over);
      // After the answer, not in its place: text written on from what was saved is in conflict with a memo that is newer.
      if (newer) noteChanged(me, player.id, newer);
      if (!unsaved(now.current)) done();
    } catch (x) {
      const there = x instanceof ApiError && x.code === 'note_conflict' ? (x.details as { note?: PlayerNoteDto } | undefined)?.note : undefined;
      if (there) {
        change(conflictFound(now.current, there));
        noteChanged(me, player.id, there);
        if (!unsaved(now.current)) done();
      } else setProblem(why(x));
    } finally {
      setBusy(null);
    }
  }
  function done() {
    setSaved(true);
    close();
  }
  function close() {
    focus.current = 'button';
    setWriting(false);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="-mx-1 flex flex-wrap" role="group" aria-label={m('colors')}>
        {NOTE_COLORS.map((c) => {
          const on = edit.color === c;
          return (
            <button
              key={c}
              type="button"
              aria-pressed={on}
              aria-label={colorName(locale, c)}
              title={colorName(locale, c)}
              aria-disabled={busy !== null || undefined}
              onClick={() => void pick(c)}
              className={cx('grid size-11 place-items-center rounded-lg border focus-visible:outline-2 focus-visible:outline-gold-400', on ? 'border-gold-500 bg-white/8' : 'border-transparent hover:bg-white/5')}
              data-testid={`note-color-${c}`}
            >
              <NoteMark color={c} className="size-5" />
            </button>
          );
        })}
      </div>
      {writing ? (
        <>
          <label htmlFor={boxId} className="sr-only">{m('memo', { name: player.nickname })}</label>
          <textarea
            id={boxId}
            ref={(el) => {
              if (!el || focus.current !== 'box') return;
              focus.current = null;
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }}
            value={edit.draft}
            maxLength={PLAYER_MEMO_MAX}
            rows={3}
            placeholder={m('placeholder')}
            onChange={(e) => {
              change(typed(now.current, e.target.value));
              setProblem(null);
            }}
            className="w-full rounded-lg border border-white/10 bg-ink-850 px-3 py-2 text-base text-ivory placeholder:text-ink-400 focus:border-gold-500/70 focus:outline-none focus:ring-2 focus:ring-gold-500/20 sm:text-sm"
            data-testid="note-memo-input"
          />
          {edit.conflict && (
            <div className="rounded-lg border border-gold-500/30 bg-gold-500/5 p-3 text-sm" role="alert" data-testid="note-conflict">
              <p className="text-gold-300">{m('conflict')}</p>
              <p className="mt-2 max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-ink-200">{edit.conflict.memo ?? m('noMemo')}</p>
              <Button size="sm" variant="outline" className="mt-2 min-h-11" onClick={() => change(takeSaved(now.current))} data-testid="note-take-saved">
                {m('takeSaved')}
              </Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" className="min-h-11" onClick={() => void saveMemo()} loading={busy === 'memo'} disabled={!dirty || busy !== null} data-testid="note-save">
              {busy === 'memo' ? m('saving') : m('save')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="min-h-11"
              disabled={busy === 'memo'}
              onClick={() => {
                change(discardDraft(now.current));
                setProblem(null);
                close();
              }}
              data-testid="note-cancel"
            >
              {m('cancel')}
            </Button>
            <span className="ml-auto font-mono text-xs text-ink-400 tabular-nums">{edit.draft.length} / {PLAYER_MEMO_MAX}</span>
          </div>
        </>
      ) : (
        <div className="flex items-start justify-between gap-3">
          {edit.memo && <p className="max-h-40 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words py-3 text-sm text-ink-100" data-testid="note-memo">{edit.memo}</p>}
          <button
            type="button"
            ref={(el) => {
              if (!el || focus.current !== 'button') return;
              focus.current = null;
              el.focus();
            }}
            onClick={() => {
              focus.current = 'box';
              setSaved(false);
              setWriting(true);
            }}
            className="jc-tap inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg text-sm font-semibold text-gold-300 hover:underline focus-visible:outline-2 focus-visible:outline-gold-400"
            data-testid="note-write"
          >
            <PencilIcon className="size-4" />
            {edit.memo ? m('edit') : m('write')}
          </button>
        </div>
      )}
      {problem && <p className="text-xs text-danger" role="alert" data-testid="note-problem">{problem}</p>}
      <p className="text-xs empty:hidden" role="status" data-testid="note-status">
        {saved ? <span className="text-[#9fd8b6]">{m('saved')}</span> : writing && dirty && !edit.conflict && busy === null ? <span className="text-ink-300">{m('unsaved')}</span> : null}
      </p>
    </div>
  );
}
