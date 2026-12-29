import type { NoteColor, PlayerNoteDto } from '@jc/types';
import type { MemoDraft } from './playerNotes';

/** A player note open in its editor: the colour, the saved memo (and its revision) and the memo being written over it. */
export interface NoteEdit {
  color: NoteColor | null;
  memo: string;
  rev: number;
  draft: string;
  /** The memo was saved elsewhere since `rev`: what is there now, until the member saves over it or takes it. */
  conflict: PlayerNoteDto | null;
}

/** An answer from before `than`: it was on its way while a later one was read. A note emptied has no time, and is never held back. */
export const isBefore = (n: PlayerNoteDto, than: PlayerNoteDto) => n.updatedAt !== null && n.updatedAt < (than.updatedAt ?? 0);

const at = (n: PlayerNoteDto, draft = n.memo ?? ''): NoteEdit => ({ color: n.color, memo: n.memo ?? '', rev: n.rev, draft, conflict: null });

export function openNote(note: PlayerNoteDto, kept: MemoDraft | null): NoteEdit {
  if (!kept || kept.text.trim() === (note.memo ?? '')) return at(note);
  return kept.rev === note.rev ? at(note, kept.text) : { ...at(note, kept.text), rev: kept.rev, conflict: note };
}

export const typed = (e: NoteEdit, draft: string): NoteEdit => ({ ...e, draft });
export const unsaved = (e: NoteEdit) => e.conflict !== null || e.draft.trim() !== e.memo;
/** What to keep while the card is closed: the text, and the revision it was written over (a change not dealt with is found again). */
export const keptDraft = (e: NoteEdit): MemoDraft | null => (unsaved(e) ? { text: e.draft, rev: e.rev } : null);
/** Saving in a conflict is a choice made knowing what is there: the memo goes over that one, and only over that one. */
export const overSeen = (e: NoteEdit): NoteEdit => (e.conflict ? { ...at(e.conflict, e.draft), color: e.color } : e);

/**
 * A memo kept while its card is closed, once the note is `n`. `over`: the revision the member's own save, sent by an editor
 * closed since, went over: text begun over that one was written on from what was saved, and goes over `n`.
 */
export function keptAfter(kept: MemoDraft | null, n: PlayerNoteDto, over?: number): MemoDraft | null {
  if (!kept || kept.text.trim() === (n.memo ?? '')) return null;
  return kept.rev === over ? { text: kept.text, rev: n.rev } : kept;
}
/** The note as the server has it by now, heard of while it is open (`over`: see keptAfter). Text being written stays. */
export const noteHeard = (e: NoteEdit, n: PlayerNoteDto, over?: number): NoteEdit =>
  e.draft.trim() === (n.memo ?? '') ? at(n, e.draft) : openNote(n, keptAfter(keptDraft(e), n, over));
/** The answer to a memo. What was typed while `sent` was on its way stays, unsaved. */
export const memoSaved = (e: NoteEdit, sent: string, n: PlayerNoteDto): NoteEdit => at(n, e.draft === sent ? undefined : e.draft);
/** Another device was first: its colour is the note's now, its memo waits for the member's decision, unless it says the same. */
export const conflictFound = (e: NoteEdit, there: PlayerNoteDto): NoteEdit =>
  e.draft.trim() === (there.memo ?? '') ? at(there, e.draft) : { ...e, color: there.color, conflict: there };
export const takeSaved = (e: NoteEdit): NoteEdit => (e.conflict ? { ...at(e.conflict), color: e.color } : e);
export const discardDraft = (e: NoteEdit): NoteEdit => (e.conflict ? takeSaved(e) : { ...e, draft: e.memo });
