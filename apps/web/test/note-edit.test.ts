import type { PlayerNoteDto } from '@jc/types';
import { describe, expect, it } from 'vitest';
import { conflictFound, discardDraft, isBefore, keptAfter, keptDraft, memoSaved, noteHeard, openNote, overSeen, takeSaved, typed, unsaved } from '../src/lib/noteEdit';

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
    expect(e).toMatchObject({ draft: 'ab', memo: 'a', rev: 5, conflict: null });
  });

  it('says so when the memo changed elsewhere since the kept one was begun', () => {
    const now = note({ memo: 'changed on the phone', rev: 9 });
    const e = openNote(now, { text: 'ab', rev: 5 });
    expect(e.conflict).toEqual(now);
    expect(e.draft).toBe('ab');
    // Saving now is a choice made knowing what is there: it goes over that revision.
    expect(overSeen(e)).toMatchObject({ draft: 'ab', memo: 'changed on the phone', rev: 9, conflict: null });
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
    expect(later).toMatchObject({ memo: 'first', draft: 'first and more', rev: 7 });
    expect(unsaved(later)).toBe(true);
  });

  it('keeps the draft when a save meets a newer memo, and saves over it or takes it as the member says', () => {
    const e = conflictFound(typed(openNote(note({ memo: 'a', rev: 5 }), null), 'mine'), note({ memo: 'theirs', rev: 8 }));
    expect(e).toMatchObject({ draft: 'mine', conflict: { memo: 'theirs' } });
    expect(overSeen(e)).toMatchObject({ draft: 'mine', rev: 8 });
    expect(takeSaved(e)).toMatchObject({ memo: 'theirs', draft: 'theirs', rev: 8, conflict: null });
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
    expect(unsaved(overSeen(e))).toBe(true);
  });

  it('is no conflict when what is there says the same: a save that arrived though its answer did not', () => {
    const e = conflictFound(typed(openNote(note({ memo: 'a', rev: 5 }), null), 'mine '), note({ memo: 'mine', rev: 8 }));
    expect(e).toMatchObject({ memo: 'mine', rev: 8, conflict: null });
    expect(unsaved(e)).toBe(false);
  });

  it('discarding goes back to what is saved, the newer memo in a conflict', () => {
    const e = typed(openNote(note({ memo: 'a', rev: 5 }), null), 'mine');
    expect(discardDraft(e)).toMatchObject({ memo: 'a', draft: 'a' });
    expect(discardDraft(conflictFound(e, note({ memo: 'theirs', rev: 8 })))).toMatchObject({ memo: 'theirs', draft: 'theirs', conflict: null });
  });
});

describe('a note heard of while it is open', () => {
  const open = openNote(note({ color: 'red', memo: 'a', rev: 5 }), null);

  it('is shown as it is by now: a colour pressed before the editor was closed and opened again', () => {
    expect(noteHeard(open, note({ color: 'blue', memo: 'a', rev: 5 }))).toMatchObject({ color: 'blue', memo: 'a', draft: 'a' });
    expect(noteHeard(open, note())).toMatchObject({ color: null, memo: '', draft: '', rev: 0 });
  });

  it('leaves the text being written alone, also the blank just typed after a saved one', () => {
    expect(noteHeard(typed(open, 'mine'), note({ color: 'blue', memo: 'a', rev: 5 }))).toMatchObject({ color: 'blue', draft: 'mine', rev: 5, conflict: null });
    expect(noteHeard(typed(open, 'a '), note({ color: 'blue', memo: 'a', rev: 5 })).draft).toBe('a ');
  });

  it('shows a memo changed elsewhere next to the text being written', () => {
    const there = note({ memo: 'theirs', rev: 8 });
    expect(noteHeard(typed(open, 'mine'), there)).toMatchObject({ draft: 'mine', conflict: there });
  });

  it('is no conflict with the member’s own save that the editor closed before had sent', () => {
    // Saved 'first' over 5, closed, opened again: the draft is that text, and more of it.
    const own = note({ color: 'red', memo: 'first', rev: 8 });
    expect(noteHeard(typed(open, 'first'), own, 5)).toMatchObject({ memo: 'first', draft: 'first', rev: 8, conflict: null });
    const more = noteHeard(typed(open, 'first and more'), own, 5);
    expect(more).toMatchObject({ memo: 'first', draft: 'first and more', rev: 8, conflict: null });
    expect(unsaved(more)).toBe(true);
    // Text begun over another memo than that save was is not known to have seen it.
    expect(noteHeard(typed(open, 'first and more'), own, 4).conflict).toEqual(own);
  });
});

describe('two answers about the same note', () => {
  it('tells the one that was overtaken on its way', () => {
    const phone = note({ memo: 'from the phone', rev: 9, updatedAt: 2_000 });
    expect(isBefore(note({ memo: 'mine', rev: 5, updatedAt: 1_000 }), phone)).toBe(true);
    expect(isBefore(phone, note({ memo: 'mine', rev: 5, updatedAt: 1_000 }))).toBe(false);
    // The same moment twice: the same note, read again.
    expect(isBefore(phone, { ...phone })).toBe(false);
  });

  it('never holds back a note that was emptied: it has no time to compare', () => {
    expect(isBefore(note(), note({ memo: 'a', rev: 5, updatedAt: 1_000 }))).toBe(false);
    expect(isBefore(note({ memo: 'a', rev: 5, updatedAt: 1_000 }), note())).toBe(false);
  });
});

describe('a memo kept while its card is closed, when a save is answered', () => {
  const saved = note({ memo: 'first', rev: 8 });
  it('is done with once it is what was saved', () => {
    expect(keptAfter({ text: 'first ', rev: 5 }, saved, 5)).toBeNull();
    expect(keptAfter(null, saved, 5)).toBeNull();
  });
  it('goes on over the save it was written on from, and only over that', () => {
    expect(keptAfter({ text: 'first and more', rev: 5 }, saved, 5)).toEqual({ text: 'first and more', rev: 8 });
    expect(keptAfter({ text: 'first and more', rev: 4 }, saved, 5)).toEqual({ text: 'first and more', rev: 4 });
    expect(keptAfter({ text: 'first and more', rev: 5 }, saved)).toEqual({ text: 'first and more', rev: 5 });
  });
});
