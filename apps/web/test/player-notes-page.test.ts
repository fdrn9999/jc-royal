import type { PlayerNoteDto, PlayerNoteRowDto } from '@jc/types';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '../src/lib/i18n';
import { keepDraft } from '../src/lib/playerNotes';
import { noteQuery, NoteRow, withNote } from '../src/pages/PlayerNotes';

// The provider reads ?lang= from the address on its first render.
(globalThis as { window?: unknown }).window ??= { location: { search: '' } };

const row = (id: string, note: Partial<PlayerNoteDto> = {}): PlayerNoteRowDto => ({
  user: { id, nickname: `n-${id}`, avatarUrl: null } as PlayerNoteRowDto['user'],
  note: { color: null, memo: null, rev: 1, updatedAt: 1_000, ...note },
});
const draw = (r: PlayerNoteRowDto) =>
  renderToStaticMarkup(h(I18nProvider, null, h(MemoryRouter, null, h(NoteRow, { me: 'me', row: r, onEmpty: () => {}, onDeleted: () => {} }))));
afterEach(() => keepDraft('me', 'p1', null));

describe('the filters of the list of notes', () => {
  it('asks the server for the words and the colour in the address', () => {
    expect(noteQuery(new URLSearchParams('q=%20블러프%20&color=red')).toString()).toBe(new URLSearchParams({ q: '블러프', color: 'red', limit: '20' }).toString());
  });

  it('leaves out what the server would refuse', () => {
    expect(noteQuery(new URLSearchParams('color=pink&q=%20')).toString()).toBe('limit=20');
    expect(noteQuery(new URLSearchParams({ q: '가'.repeat(80) })).get('q')).toHaveLength(50);
  });
});

describe('a note in the list', () => {
  it('leads to the player, names the colour, and shows the memo as text', () => {
    const html = draw(row('p1', { color: 'purple', memo: '<b>3벳</b>\n자주' }));
    expect(html).toContain('href="/players/p1"');
    expect(html).toContain('aria-label="내 메모: 보라"');
    expect(html).toContain('&lt;b&gt;3벳&lt;/b&gt;');
    expect(html).toContain('data-testid="note-edit"');
    expect(html).toContain('data-testid="note-delete"');
    expect(html).not.toContain('note-memo-input');
  });

  it('says so when there is only a colour', () => {
    expect(draw(row('p1', { color: 'red' }))).toContain('메모 없이 색만 표시했습니다.');
  });

  it('says that an unsaved memo is kept', () => {
    keepDraft('me', 'p1', { text: '쓰던 글', rev: 1 });
    expect(draw(row('p1', { memo: '저장된 글' }))).toContain('저장하지 않은 메모가 있습니다.');
  });
});

describe('the list when a note changed', () => {
  const list = [row('a', { memo: 'one' }), row('b', { color: 'red' })];
  const now = (over: Partial<PlayerNoteDto>): PlayerNoteDto => ({ color: null, memo: null, rev: 2, updatedAt: 2_000, ...over });
  it('shows it in its row, where the row was', () => {
    expect(withNote(list, 'a', now({ memo: 'two' })).map((r) => r.note.memo)).toEqual(['two', null]);
    expect(withNote(list, 'c', now({ memo: 'two' }))).toEqual(list);
  });
  it('keeps the row of a note with nothing left, for its editor', () => {
    expect(withNote(list, 'b', now({ rev: 0, updatedAt: null }))[1]!.note).toMatchObject({ color: null, memo: null });
  });
  it('shows the answer that came last, whatever its time says: the server’s clock may have been set back', () => {
    expect(withNote(list, 'a', now({ memo: 'late', updatedAt: 500 }))[0]!.note).toMatchObject({ memo: 'late', updatedAt: 500 });
  });
});
