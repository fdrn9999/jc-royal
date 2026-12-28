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

const at = (n: PlayerNoteDto, draft = n.memo ?? ''): NoteEdit => ({ color: n.color, memo: n.memo ?? '', rev: n.rev, draft, conflict: null });

export function openNote(note: PlayerNoteDto, kept: MemoDraft | null): NoteEdit {
  if (!kept || kept.text.trim() === (note.memo ?? '')) return at(note);
  return kept.rev === note.rev ? at(note, kept.text) : { ...at(note, kept.text), rev: kept.rev, conflict: note };
}

export const typed = (e: NoteEdit, draft: string): NoteEdit => ({ ...e, draft });
export const unsaved = (e: NoteEdit) => e.conflict !== null || e.draft.trim() !== e.memo;
/** What to keep while the card is closed: the text, and the revision it was written over (a change not dealt with is found again). */
export const keptDraft = (e: NoteEdit): MemoDraft | null => (unsaved(e) ? { text: e.draft, rev: e.rev } : null);
/** Saving in a conflict goes over the memo the member was shown, and only over that one. */
export const revToSend = (e: NoteEdit) => e.conflict?.rev ?? e.rev;

/** The answer to a colour. While a memo is being written, a newer one in it waits for the save to meet it (note_conflict). */
export const colorTaken = (e: NoteEdit, n: PlayerNoteDto): NoteEdit => (unsaved(e) ? { ...e, color: n.color } : at(n));
/** The answer to a memo. What was typed while `sent` was on its way stays, unsaved. */
export const memoSaved = (e: NoteEdit, sent: string, n: PlayerNoteDto): NoteEdit => at(n, e.draft === sent ? undefined : e.draft);
/** Another device was first: its colour is the note's now, its memo waits for the member's decision. */
export const conflictFound = (e: NoteEdit, there: PlayerNoteDto): NoteEdit => ({ ...e, color: there.color, conflict: there });
export const takeSaved = (e: NoteEdit): NoteEdit => (e.conflict ? { ...at(e.conflict), color: e.color } : e);
export const discardDraft = (e: NoteEdit): NoteEdit => (e.conflict ? takeSaved(e) : { ...e, draft: e.memo });
