import type { NoteColor } from '@jc/types';
import { createTranslator, cx, NotebookPenIcon } from '@jc/ui';
import type { Locale } from '../lib/i18n';
import { NOTE_SHAPES } from '../lib/noteShapes';

const ko = { red: '빨강', orange: '주황', yellow: '노랑', green: '초록', blue: '파랑', purple: '보라', memo: '내 메모', marked: '내 메모: {color}' };
const en: Record<keyof typeof ko, string> = { red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple', memo: 'My note', marked: 'My note: {color}' };
const tr = createTranslator({ ko, en });

/** The mark in words: 'My note: Red', or 'My note' for a memo without a colour. */
export const noteLabel = (locale: Locale, color: NoteColor | null) => (color ? tr(locale)('marked', { color: tr(locale)(color) }) : tr(locale)('memo'));
export const colorName = (locale: Locale, color: NoteColor) => tr(locale)(color);

/** The mark of a player note: its colour's own shape, filled; a memo without a colour is a notebook. */
export function NoteMark({ color, label, className, testId }: { color: NoteColor | null; label?: string; className?: string; testId?: string }) {
  const Shape = color ? NOTE_SHAPES[color] : NotebookPenIcon;
  return (
    <Shape
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      className={cx('shrink-0', !color && 'text-ink-200', className)}
      style={color ? { color: `var(--note-${color})`, fill: 'currentColor' } : undefined}
      data-testid={testId}
    />
  );
}
