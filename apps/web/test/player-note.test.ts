import type { NoteColor, PlayerNoteDto } from '@jc/types';
import { NOTE_COLORS } from '@jc/types';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { NoteMark } from '../src/components/NoteMark';
import { PlayerNote, PlayerNoteEditor } from '../src/components/PlayerNote';
import { I18nProvider } from '../src/lib/i18n';
import { keepDraft } from '../src/lib/playerNotes';

// The provider reads ?lang= from the address on its first render.
(globalThis as { window?: unknown }).window ??= { location: { search: '' } };

const note = (over: Partial<PlayerNoteDto> = {}): PlayerNoteDto => ({ color: null, memo: null, rev: 0, updatedAt: null, ...over });
const draw = (n: PlayerNoteDto) => renderToStaticMarkup(h(I18nProvider, null, h(PlayerNote, { me: 'me', player: { id: 'p1', nickname: 'Rival' }, initial: n })));
const tag = (html: string, id: string) => {
  const i = html.indexOf(`data-testid="${id}"`);
  return i < 0 ? null : html.slice(html.lastIndexOf('<', i), html.indexOf('>', i) + 1);
};
afterEach(() => keepDraft('me', 'p1', null));

describe('the mark of a player note', () => {
  it('draws each colour in its own token and says the colour in words', () => {
    const svgs = NOTE_COLORS.map((c: NoteColor) => {
      const html = renderToStaticMarkup(h(NoteMark, { color: c, label: `mark ${c}` }));
      expect(html).toContain(`var(--note-${c})`);
      expect(html).toContain(`aria-label="mark ${c}"`);
      return html.replaceAll(c, '');
    });
    expect(new Set(svgs).size).toBe(NOTE_COLORS.length);
  });
  it('a memo without a colour has a mark of its own', () => {
    expect(renderToStaticMarkup(h(NoteMark, { color: null, label: 'memo' }))).not.toContain('--note-');
  });
});

describe('a player note on the card', () => {
  it('with nothing written: every colour to choose, and the memo a press away', () => {
    const html = draw(note());
    for (const c of NOTE_COLORS) expect(tag(html, `note-color-${c}`)).toContain('aria-pressed="false"');
    expect(tag(html, 'note-write')).not.toBeNull();
    expect(tag(html, 'note-memo-input')).toBeNull();
  });
  it('shows the chosen colour as pressed and the memo as text', () => {
    const html = draw(note({ color: 'blue', memo: 'folds to 3-bets', rev: 5 }));
    expect(tag(html, 'note-color-blue')).toContain('aria-pressed="true"');
    expect(tag(html, 'note-color-red')).toContain('aria-pressed="false"');
    expect(html).toContain('folds to 3-bets');
    expect(tag(html, 'note-memo-input')).toBeNull();
  });
  it('opens on a memo left half written', () => {
    keepDraft('me', 'p1', { text: 'half a tho', rev: 0 });
    const html = draw(note());
    expect(tag(html, 'note-memo-input')).not.toBeNull();
    expect(html).toContain('half a tho');
    expect(tag(html, 'note-conflict')).toBeNull();
  });
  it('opened to be edited, it starts in the memo', () => {
    const html = renderToStaticMarkup(h(I18nProvider, null, h(PlayerNoteEditor, { me: 'me', player: { id: 'p1', nickname: 'Rival' }, note: note({ memo: 'folds to 3-bets', rev: 5 }), writing: true })));
    expect(tag(html, 'note-memo-input')).not.toBeNull();
    expect(html).toContain('folds to 3-bets</textarea>');
  });
  it('and says when the saved one changed meanwhile', () => {
    keepDraft('me', 'p1', { text: 'half a tho', rev: 3 });
    const html = draw(note({ memo: 'from the phone', rev: 9 }));
    expect(tag(html, 'note-conflict')).toContain('role="alert"');
    expect(html).toContain('from the phone');
  });
});
