import type { PlayerNoteDto } from '@jc/types';
import { describe, expect, it } from 'vitest';
import { colorTaken, conflictFound, discardDraft, keptDraft, memoSaved, openNote, revToSend, typed, unsaved, takeSaved } from '../src/lib/noteEdit';

const note = (over: Partial<PlayerNoteDto> = {}): PlayerNoteDto => ({ color: null, memo: null, rev: 0, updatedAt: null, ...over });

describe('a player note being edited', () => {
  it('opens as the server has it, with nothing to save', () => {
    const e = openNote(note({ color: 'red', memo: '3벳에 자주 접음', rev: 5 }), null);
    expect(e).toMatchObject({ color: 'red', memo: '3벳에 자주 접음', draft: '3벳에 자주 접음', conflict: null });
    expect(unsaved(e)).toBe(false);
    expect(keptDraft(e)).toBeNull();
  });

  it('is unsaved while the text differs; blanks around it are not a change', () => {
    const e = openNote(note({ memo: 'a', rev: 5 }), null);
    expect(unsaved(typed(e, ' a '))).toBe(false);
    expect(unsaved(typed(e, 'ab'))).toBe(true);
    expect(keptDraft(typed(e, 'ab'))).toEqual({ text: 'ab', rev: 5 });
    expect(unsaved(typed(e, ''))).toBe(true);
  });

  it('comes back with a memo that was being written, over the memo it was written over', () => {
    const e = openNote(note({ memo: 'a', rev: 5 }), { text: 'ab', rev: 5 });
    expect(e).toMatchObject({ draft: 'ab', memo: 'a', conflict: null });
    expect(revToSend(e)).toBe(5);
  });

  it('says so when the memo changed elsewhere since the kept one was begun', () => {
    const now = note({ memo: 'changed on the phone', rev: 9 });
    const e = openNote(now, { text: 'ab', rev: 5 });
    expect(e.conflict).toEqual(now);
    expect(e.draft).toBe('ab');
    // Saving now is a choice made knowing what is there: it goes over that revision.
    expect(revToSend(e)).toBe(9);
    // Closed and opened again without a choice, it is still an unseen change.
    expect(keptDraft(e)).toEqual({ text: 'ab', rev: 5 });
  });

  it('drops a kept memo that says what is saved by now', () => {
    const e = openNote(note({ memo: 'ab', rev: 9 }), { text: 'ab ', rev: 5 });
    expect(e).toMatchObject({ draft: 'ab', conflict: null });
    expect(unsaved(e)).toBe(false);
  });

  it('takes a saved memo, and keeps what was typed while it was being saved', () => {
    const sent = typed(openNote(note(), null), 'first');
    expect(memoSaved(sent, 'first', note({ memo: 'first', rev: 7 }))).toMatchObject({ memo: 'first', draft: 'first', conflict: null });
    const later = memoSaved(typed(sent, 'first and more'), 'first', note({ memo: 'first', rev: 7 }));
    expect(later).toMatchObject({ memo: 'first', draft: 'first and more' });
    expect(revToSend(later)).toBe(7);
    expect(unsaved(later)).toBe(true);
  });

  it('keeps the draft when a save meets a newer memo, and saves over it or takes it as the member says', () => {
    const e = conflictFound(typed(openNote(note({ memo: 'a', rev: 5 }), null), 'mine'), note({ memo: 'theirs', rev: 8 }));
    expect(e).toMatchObject({ draft: 'mine', conflict: { memo: 'theirs' } });
    expect(revToSend(e)).toBe(8);
    expect(takeSaved(e)).toMatchObject({ memo: 'theirs', draft: 'theirs', conflict: null });
    expect(revToSend(takeSaved(e))).toBe(8);
    expect(memoSaved(e, 'mine', note({ memo: 'mine', rev: 9 }))).toMatchObject({ memo: 'mine', draft: 'mine', conflict: null });
  });

  it('takes the colour that a newer note has, and keeps what is being written', () => {
    const e = conflictFound(typed(openNote(note({ memo: 'a', color: 'red', rev: 5 }), null), 'mine'), note({ memo: 'theirs', color: 'blue', rev: 8 }));
    expect(e).toMatchObject({ color: 'blue', draft: 'mine' });
    expect(takeSaved(e)).toMatchObject({ color: 'blue', memo: 'theirs' });
  });

  it('can be saved in a conflict even when the draft reads like the old memo', () => {
    const e = conflictFound(openNote(note({ memo: 'a', rev: 5 }), null), note({ memo: 'theirs', rev: 8 }));
    expect(unsaved(e)).toBe(true);
  });

  it('a colour’s answer changes the colour, and the memo only when nothing is being written', () => {
    const e = openNote(note({ memo: 'a', rev: 5 }), null);
    const answer = note({ color: 'blue', memo: 'newer', rev: 8 });
    expect(colorTaken(e, answer)).toMatchObject({ color: 'blue', memo: 'newer', draft: 'newer' });
    const writing = colorTaken(typed(e, 'mine'), answer);
    expect(writing).toMatchObject({ color: 'blue', memo: 'a', draft: 'mine' });
    // The save that follows meets the newer memo instead of writing over it unseen.
    expect(revToSend(writing)).toBe(5);
  });

  it('discarding goes back to what is saved, the newer memo in a conflict', () => {
    const e = typed(openNote(note({ memo: 'a', rev: 5 }), null), 'mine');
    expect(discardDraft(e)).toMatchObject({ memo: 'a', draft: 'a' });
    expect(discardDraft(conflictFound(e, note({ memo: 'theirs', rev: 8 })))).toMatchObject({ memo: 'theirs', draft: 'theirs', conflict: null });
  });
});
