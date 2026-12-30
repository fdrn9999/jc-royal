import type { NoteColor, SeatView } from '@jc/types';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Seat } from '../src/game/Seat';
import { amounts } from '../src/lib/amount';
import { I18nProvider } from '../src/lib/i18n';
import { markOf } from '../src/lib/playerNotes';

// The provider reads ?lang= from the address on its first render.
(globalThis as { window?: unknown }).window ??= { location: { search: '' } };

const seat = { seatIndex: 3, state: 'active', userId: 'u2', nickname: '강물', stack: 1_000, streetBet: 0, committed: 0, connected: true, hasCards: false, holeCards: null, lastAction: null } as unknown as SeatView;
const draw = (note: NoteColor | 'memo' | null | undefined, more: object = {}) =>
  renderToStaticMarkup(
    h(I18nProvider, null, h(Seat, {
      seat, isMe: false, isActor: false, deadline: null, turnMs: 0, isDealer: false, isHost: false, blind: null, winAmount: null, handLabel: null, bestFive: null, newHandKey: null,
      canSit: false, onSit: () => {}, onPick: () => {}, density: 'full', amounts: amounts('chips', 100), style: {}, note, ...more,
    })),
  );
/** The seat's button and its mark. */
const pick = (html: string) => /<button[^>]*data-testid="seat-pick-3"[^>]*>/.exec(html)![0];
const mark = (html: string) => /<svg[^>]*data-testid="seat-note-3"[^>]*>/.exec(html)?.[0];

describe('the mark of my note on a seat', () => {
  it('shows the colour and its shape, and the seat’s button names it', () => {
    const html = draw('red');
    expect(mark(html)).toContain('var(--note-red)');
    expect(pick(html)).toContain('aria-label="강물, 내 메모: 빨강"');
    expect(pick(html)).toContain('title="내 메모: 빨강"');
  });

  it('shows a memo without a colour as a notebook', () => {
    const html = draw('memo');
    expect(mark(html)).toBeDefined();
    expect(mark(html)).not.toContain('--note-');
    expect(pick(html)).toContain('aria-label="강물, 내 메모"');
  });

  it('leaves a seat without a note as it was', () => {
    for (const none of [null, undefined]) {
      expect(mark(draw(none))).toBeUndefined();
      expect(pick(draw(none))).toContain('aria-label="강물"');
      expect(pick(draw(none))).not.toContain('title=');
    }
  });

  it('stands after the name where the table’s edge cuts off the avatar', () => {
    // The last one: the avatar says the same two letters.
    const at = (html: string) => [html.indexOf('seat-note-3'), html.lastIndexOf('>강물<')] as const;
    const [whole, name] = at(draw('blue'));
    expect(whole).toBeLessThan(name);
    const [cut, after] = at(draw('blue', { startCut: true }));
    expect(cut).toBeGreaterThan(after);
  });
});

describe('the mark of a player', () => {
  it('is the colour, a memo without one, or none', () => {
    const marks = new Map<string, NoteColor | null>([['a', 'green'], ['b', null]]);
    expect(markOf(marks, 'a')).toBe('green');
    expect(markOf(marks, 'b')).toBe('memo');
    expect(markOf(marks, 'c')).toBeNull();
    expect(markOf(marks, undefined)).toBeNull();
    expect(markOf(undefined, 'a')).toBeNull();
  });
});
