import type { NoteColor, PlayerMarkDto, PlayerNoteDto } from '@jc/types';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from './api';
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
/** Saves made since the oldest read still under way was asked: its answer may be from before them. */
let since = new Map<string, NoteColor | null | undefined>();
let reading = 0;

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
  since = new Map();
  show(NONE);
}

export const marksOf = (me: string | undefined): PlayerMarks => (me && me === owner ? marks : NONE);

/** Reads the marks. A failed read leaves the ones shown and is the caller's to report. */
export async function loadMarks(me: string): Promise<void> {
  belongTo(me);
  const mine = ++asked;
  reading++;
  try {
    const r = await notesApi<{ marks: PlayerMarkDto[] }>(me, '/marks');
    if (owner !== me || mine < shown) return;
    shown = mine;
    const next = new Map(r.marks.map((m) => [m.id, m.color]));
    for (const [id, color] of since) {
      if (color === undefined) next.delete(id);
      else next.set(id, color);
    }
    show(next);
  } finally {
    if (--reading === 0) since = new Map();
  }
}

type Heard = (userId: string, note: PlayerNoteDto, over?: number) => void;
const listeners = new Map<string, Set<Heard>>();
/** How often a note of that member changed here: a list read meanwhile may be from before (readSettled). */
const changes = new Map<string, number>();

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
  changes.set(me, (changes.get(me) ?? 0) + 1);
  keepDraft(me, userId, keptAfter(draftOf(me, userId), note, over));
  listeners.get(me)?.forEach((f) => f(userId, note, over));
  // Only reading the marks says whose they are: a late answer to the member before changes none, and unread ones follow nothing.
  if (owner !== me) return;
  const color = note.color ?? (note.memo ? null : undefined);
  if (reading > 0) since.set(userId, color);
  if (color === undefined ? !marks.has(userId) : marks.has(userId) && marks.get(userId) === color) return;
  const next = new Map(marks);
  if (color === undefined) next.delete(userId);
  else next.set(userId, color);
  show(next);
}

/** Reads notes, and reads them again when one changed here on the way: the answer may be from before it. */
export async function readSettled<T>(me: string, read: () => Promise<T>): Promise<T> {
  for (;;) {
    const before = changes.get(me);
    const answer = await read();
    if (changes.get(me) === before) return answer;
  }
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

const turns = new Map<string, Promise<unknown>>();
/** Requests about one note go out one after the other: none arrives before the one the member made earlier. */
export function inTurn<T>(me: string, userId: string, ask: () => Promise<T>): Promise<T> {
  const key = draftKey(me, userId);
  const before = turns.get(key);
  const mine = before ? before.then(ask, ask) : ask();
  turns.set(key, mine);
  const over = () => {
    if (turns.get(key) === mine) turns.delete(key);
  };
  mine.then(over, over);
  return mine;
}
