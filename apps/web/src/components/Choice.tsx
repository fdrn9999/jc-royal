import { cx, radioKeys } from '@jc/ui';
import type { ReactNode } from 'react';

/**
 * A row of mutually exclusive options (a radio group drawn as buttons). Its own module so the pages that only need it
 * (quick join, the stats filters) do not pull the room dialogs into the first download.
 */
export function Choice<T extends string | number>({ label, value, options, onChange, render, testid }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; render: (v: T) => ReactNode; testid: string }) {
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={radioKeys} className="flex flex-wrap gap-2">
      {options.map((o, i) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={value === o}
          tabIndex={value === o || (!i && !options.includes(value)) ? 0 : -1}
          onClick={() => onChange(o)}
          data-testid={`${testid}-${o}`}
          className={cx('jc-tap min-h-11 rounded-lg border px-3 text-sm font-semibold transition', value === o ? 'border-gold-500 bg-gold-500/15 text-gold-300' : 'border-white/10 text-ink-300 hover:text-ivory')}
        >
          {render(o)}
        </button>
      ))}
    </div>
  );
}
