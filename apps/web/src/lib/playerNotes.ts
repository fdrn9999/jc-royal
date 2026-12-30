import type { NoteColor, PlayerMarkDto, PlayerNoteDto } from '@jc/types';
import { useEffect, useSyncExternalStore } from 'react';
import { api, ApiError } from './api';
import { keptAfter } from './noteEdit';

/**
 * The member's own player notes on this device (docs/SOCIAL.md "플레이어 메모"): the marks the seats show, and memos being
 * written. The notes themselves live on the server and are read when a card opens; nothing here is kept on the device.
 */

/** Player id → the note's colour; null: a memo without a colour. */
export type PlayerMarks = ReadonlyMap<string, NoteColor | null>;
const NONE: PlayerMarks = new Map();

const subs = new Set<() => void>();
const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => subs.delete(cb);
};

let marks: PlayerMarks = NONE;
let owner: string | null = null;
/** Counts the reads, so an answer older than the one shown is dropped. */
let asked = 0;
let shown = 0;

const same = (a: PlayerMarks, b: PlayerMarks) => a.size === b.size && [...a].every(([id, c]) => b.has(id) && b.get(id) === c);

function show(next: PlayerMarks) {
  // The same marks stay the same object: no seat is drawn again for them.
  if (same(marks, next)) return;
  marks = next;
  subs.forEach((f) => f());
}

/**
 * A request about the notes of `me`. One that waited, or one from a page not yet told of a sign-in in another tab, may
 * go out when somebody else is signed in: it says for whom it is, and the server refuses it then.
 */
export const notesApi = <T>(me: string, path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> =>
  api<T>(`/api/me/player-notes${path}`, { ...init, member: me });

function belongTo(me: string) {
  if (owner === me) return;
  owner = me;
  show(NONE);
}

export const marksOf = (me: string | undefined): PlayerMarks => (me && me === owner ? marks : NONE);

/** Reads the marks. A failed read leaves the ones shown and is the caller's to report. */
export async function loadMarks(me: string): Promise<void> {
  belongTo(me);
  const mine = ++asked;
  const r = await readSettled(me, () => notesApi<{ marks: PlayerMarkDto[] }>(me, '/marks'));
  if (owner !== me || mine < shown) return;
  shown = mine;
  show(new Map(r.marks.map((m) => [m.id, m.color])));
}

type Heard = (userId: string, note: PlayerNoteDto, over?: number) => void;
const listeners = new Map<string, Set<Heard>>();

/** Hears of every note of `me` that changes here, whichever editor or card asked for it. Returns the way to stop. */
export function onNoteChanged(me: string, f: Heard): () => void {
  const of = listeners.get(me) ?? new Set();
  listeners.set(me, of.add(f));
  return () => void of.delete(f);
}

/**
 * A note as the server just saved or read it, for everything that shows it: the memo kept for it, the open editor, the
 * list, its mark on the seat. `over`: the revision a memo went over that an editor closed since had sent (keptAfter).
 */
export function noteChanged(me: string, userId: string, note: PlayerNoteDto, over?: number) {
  keepDraft(me, userId, keptAfter(draftOf(me, userId), note, over));
  listeners.get(me)?.forEach((f) => f(userId, note, over));
  // Only reading the marks says whose they are: a late answer to the member before changes none, and unread ones follow nothing.
  if (owner !== me) return;
  const color = note.color ?? (note.memo ? null : undefined);
  if (color === undefined ? !marks.has(userId) : marks.has(userId) && marks.get(userId) === color) return;
  const next = new Map(marks);
  if (color === undefined) next.delete(userId);
  else next.set(userId, color);
  show(next);
}

/** The marks for a table's seats, read once per visit. Without them (a failed read) the seats show none; the cards still open the notes. */
export function usePlayerMarks(me: string | undefined): PlayerMarks {
  useEffect(() => {
    if (me) loadMarks(me).catch((x: unknown) => console.warn('player marks not loaded', x));
  }, [me]);
  return useSyncExternalStore(subscribe, () => marksOf(me));
}

/** What a seat or a name shows: the colour, 'memo' for a memo without one, null for none (a primitive: memo'd parts compare it). */
export function markOf(of: PlayerMarks | undefined, userId: string | undefined): NoteColor | 'memo' | null {
  const color = userId ? of?.get(userId) : undefined;
  return color === undefined ? null : (color ?? 'memo');
}

/** A memo being written and the revision it is written over, kept while its card is closed (until the page is left). */
export interface MemoDraft {
  text: string;
  rev: number;
}
const drafts = new Map<string, MemoDraft>();
const draftKey = (me: string, userId: string) => `${me} ${userId}`;
export const draftOf = (me: string, userId: string): MemoDraft | null => drafts.get(draftKey(me, userId)) ?? null;
export function keepDraft(me: string, userId: string, draft: MemoDraft | null) {
  if (draft) drafts.set(draftKey(me, userId), draft);
  else drafts.delete(draftKey(me, userId));
}

/** How long a read waits for a request that has no answer yet: a save may stay without one (lib/api gives a write no limit). */
const WAIT_MS = 5_000;

/** The requests about the notes of one member. */
interface Turns {
  /** Per note, until every request about it is answered: what the next save of it waits for, however long it takes. */
  unanswered: Map<string, Promise<unknown>>;
  /** What a read waits for: `over` once the request is answered, or WAIT_MS after it was made. */
  awaited: Set<{ userId: string; over: Promise<void> }>;
  /** Per note, how many answers came. */
  answers: Map<string, number>;
  /** How many requests were made and how many answers came, about any note. */
  moves: number;
  /** How often what was read was given to a page to show: per note, and with every note in it (the list, the marks). */
  shown: Map<string, number>;
  lists: number;
}
const turns = new Map<string, Turns>();
function turnsOf(me: string): Turns {
  const of = turns.get(me) ?? { unanswered: new Map(), awaited: new Set(), answers: new Map(), moves: 0, shown: new Map(), lists: 0 };
  turns.set(me, of);
  return of;
}

function made<T>(of: Turns, userId: string, request: Promise<T>): Promise<T> {
  of.moves++;
  const all = Promise.allSettled([of.unanswered.get(userId), request]);
  of.unanswered.set(userId, all);
  void all.then(() => {
    if (of.unanswered.get(userId) === all) of.unanswered.delete(userId);
  });
  const over = new Promise<void>((go) => {
    const timer = setTimeout(go, WAIT_MS);
    const answered = () => {
      of.moves++;
      of.answers.set(userId, (of.answers.get(userId) ?? 0) + 1);
      clearTimeout(timer);
      go();
    };
    request.then(answered, answered);
  });
  const one = { userId, over };
  of.awaited.add(one);
  void over.then(() => of.awaited.delete(one));
  return request;
}

/** Requests about one note go out one after the other: none arrives before the one the member made earlier. */
export function inTurn<T>(me: string, userId: string, ask: () => Promise<T>): Promise<T> {
  const of = turnsOf(me);
  const earlier = of.unanswered.get(userId);
  return made(of, userId, earlier ? earlier.then(ask) : ask());
}

/** Reads one note in its turn, too, but waits no longer than WAIT_MS for a request without an answer, and reads again when
 * that answer comes on the way after all. When it comes later still, the note is read once more (saveInTurn). */
export function readInTurn<T>(me: string, userId: string, read: () => Promise<T>): Promise<T> {
  const of = turnsOf(me);
  const earlier = [...of.awaited].filter((r) => r.userId === userId).map((r) => r.over);
  const ask = async () => {
    if (earlier.length) await Promise.all(earlier);
    for (;;) {
      const before = of.answers.get(userId);
      const answer = await read();
      if (of.answers.get(userId) === before) {
        of.shown.set(userId, (of.shown.get(userId) ?? 0) + 1);
        return answer;
      }
    }
  };
  return made(of, userId, ask());
}

/** Reads several notes at once while no request about one of them is under way, and reads them again when one went out or
 * was answered meanwhile. Nothing in two answers that crossed tells which is newer (a note emptied has no time, and the
 * server's clock may be set back); this way the one that arrives last is. A request without an answer is waited for
 * WAIT_MS at most: when its answer comes after all, the note is read once more (saveInTurn). */
export async function readSettled<T>(me: string, read: () => Promise<T>): Promise<T> {
  const of = turnsOf(me);
  for (;;) {
    while (of.awaited.size) await Promise.all([...of.awaited].map((r) => r.over));
    const before = of.moves;
    const answer = await read();
    if (of.moves === before) {
      of.lists++;
      return answer;
    }
  }
}

/**
 * A save of a note (inTurn) and, once it is answered, the note as it is by then: `newer`, asked for with `read`. Null when
 * no page was shown the note since the save went out: then nothing newer than the answer is on the screen. A read waits only
 * so long for a save, and what it gave may have been written elsewhere after this save; nothing in the two tells which is
 * the newer. A conflict is told with the note as it is by then, too.
 */
export function saveInTurn<A, N>(me: string, userId: string, save: () => Promise<A>, read: () => Promise<N>): Promise<{ answer: A; newer: N | null }> {
  const of = turnsOf(me);
  const shown = () => (of.shown.get(userId) ?? 0) + of.lists;
  return inTurn(me, userId, async () => {
    const before = shown();
    const asItIs = async () => {
      for (;;) {
        const then = shown();
        const note = await read();
        if (shown() === then) return note;
      }
    };
    try {
      const answer = await save();
      return { answer, newer: shown() === before ? null : await asItIs() };
    } catch (x) {
      if (!(x instanceof ApiError) || x.code !== 'note_conflict' || shown() === before) throw x;
      throw new ApiError(x.status, x.code, x.message, { note: await asItIs() });
    }
  });
}

/** One note as the server has it. */
export const readNote = (me: string, userId: string, init?: { signal: AbortSignal }) => notesApi<PlayerNoteDto>(me, `/${encodeURIComponent(userId)}`, init);
