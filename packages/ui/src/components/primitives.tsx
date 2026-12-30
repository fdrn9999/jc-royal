import { createContext, Fragment, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import logo128 from '../../assets/logo-128.webp';
import logo192 from '../../assets/logo-192.webp';
import { XIcon } from '../icons';
import { cx } from '../util';

export const LOGO_SRC = { small: logo128, medium: logo192 };

export function Logo({ size = 40, withWordmark = false, className }: { size?: number; withWordmark?: boolean; className?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-2.5 select-none', className)}>
      <img src={size > 96 ? logo192 : logo128} width={size} height={size} alt="JC ROYAL" className="drop-shadow-[0_2px_6px_rgba(0,0,0,0.6)]" />
      {withWordmark && (
        <span className="font-display font-bold tracking-[0.22em] jc-gold-text" style={{ fontSize: size * 0.42 }}>
          JC ROYAL
        </span>
      )}
    </span>
  );
}

type Variant = 'gold' | 'ghost' | 'outline' | 'danger' | 'subtle';
type Size = 'icon' | 'sm' | 'md' | 'lg';

const variants: Record<Variant, string> = {
  // The one primary action on a screen: a solid champagne fill with a lit top edge, no glow.
  gold: 'bg-gold-500 text-ink-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_1px_2px_rgba(0,0,0,0.5)] hover:bg-gold-400',
  // Secondary: a neutral edge, so the gold beside it still means "this one".
  outline: 'border border-line-strong text-ivory hover:border-white/25 hover:bg-white/5',
  ghost: 'text-ink-100 hover:bg-white/5',
  subtle: 'bg-ink-700 text-ink-100 hover:bg-ink-600 border border-line',
  danger: 'bg-danger/90 text-white hover:bg-danger',
};
// Padding is set here, not by className: cx() only joins classes, so a px-* passed in loses to the size's own.
const sizes: Record<Size, string> = {
  /** sm on wide screens; a tight 32px square on phones, for icon-only buttons in a crowded bar. */
  icon: 'h-8 min-w-8 px-1.5 text-sm sm:px-3',
  sm: 'h-8 px-3 text-sm',
  md: 'h-10 px-4 text-sm',
  lg: 'h-12 px-6 text-base',
};

/** A button's look, for a link that leads somewhere but should read as one of the buttons beside it. */
export function buttonClass(variant: Variant = 'gold', size: Size = 'md', className?: string) {
  // Colours, shadow, opacity and transform ease; size and padding never do, so a bar that changes at a breakpoint
  // (the icon size's padding) is laid out at once, not squeezing what sits beside it for a moment.
  return cx(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-semibold transition duration-150',
    'disabled:opacity-45 disabled:cursor-not-allowed active:translate-y-px',
    variants[variant],
    sizes[size],
    className,
  );
}

export function Button({
  variant = 'gold',
  size = 'md',
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={buttonClass(variant, size, className)}
    >
      {loading && <Spinner className="size-4" />}
      {children}
    </button>
  );
}

/**
 * With a `label`, it stands for something loading: an indeterminate progress bar that screen readers name (not a live
 * status, which the notes beside it use). Without one it only decorates, as in a busy button.
 */
export function Spinner({ className, label }: { className?: string; label?: string }) {
  const spin = cx('inline-block animate-spin rounded-full border-2 border-current border-r-transparent size-5', className);
  return label ? <span role="progressbar" aria-label={label} className={spin} /> : <span aria-hidden className={spin} />;
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-ink-200">
        {label}
      </label>
      {children(id)}
      {error ? <p className="text-xs text-danger">{error}</p> : hint ? <p className="text-xs text-ink-400">{hint}</p> : null}
    </div>
  );
}

/** A text field; `ref` passes through to the input (a picker places the caret). */
export function Input({ className, ...rest }: ComponentProps<'input'>) {
  return (
    <input
      {...rest}
      className={cx(
        'h-11 w-full rounded-lg border border-line-strong bg-ink-850 px-3 text-ivory placeholder:text-ink-400',
        'focus:border-gold-500/70 focus:outline-none focus:ring-2 focus:ring-gold-500/20 transition disabled:cursor-not-allowed disabled:opacity-60',
        className,
      )}
    />
  );
}

/**
 * A password field with an eye button that shows what was typed or hides it again. Hidden at first, and again each time
 * it is drawn anew (a dialog opened again). Toggling keeps the value, the focus and the caret: a click or tap on the eye
 * leaves the focus in the field (a phone keeps its keyboard), a keyboard user stays on the button. The labels name the
 * button in the page's language.
 */
export function PasswordInput({ showLabel, hideLabel, id, ...rest }: Omit<ComponentProps<'input'>, 'type' | 'className' | 'ref'> & { showLabel: string; hideLabel: string }) {
  const [shown, setShown] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const caret = useRef<[number, number] | null>(null);
  const ownId = useId();
  const fieldId = id ?? ownId;
  // A new type may move the caret to the end: put it back where it was.
  useLayoutEffect(() => {
    const el = input.current;
    const at = caret.current;
    caret.current = null;
    if (el && at && document.activeElement === el) el.setSelectionRange(at[0], at[1]);
  }, [shown]);
  const toggle = () => {
    const el = input.current;
    if (el && document.activeElement === el && el.selectionStart !== null && el.selectionEnd !== null) caret.current = [el.selectionStart, el.selectionEnd];
    setShown((s) => !s);
  };
  return (
    <div className="relative">
      <Input {...rest} ref={input} id={fieldId} type={shown ? 'text' : 'password'} className="pr-11" />
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        aria-label={shown ? hideLabel : showLabel}
        aria-controls={fieldId}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-ink-400 transition hover:text-ivory focus-visible:text-gold-300 focus-visible:outline-none"
        data-testid="password-toggle"
        data-shown={shown ? '1' : '0'}
      >
        <svg aria-hidden viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {shown && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </div>
  );
}

export function Badge({ tone = 'neutral', children, className }: { tone?: 'neutral' | 'gold' | 'green' | 'red' | 'blue'; children: ReactNode; className?: string }) {
  const tones = {
    neutral: 'bg-white/5 text-ink-200 border-white/10',
    gold: 'bg-gold-500/12 text-gold-300 border-gold-500/40',
    green: 'bg-success/15 text-[#7fd3a3] border-success/40',
    red: 'bg-danger/15 text-[#f0a0a2] border-danger/40',
    blue: 'bg-info/15 text-[#a9c8ee] border-info/40',
  };
  return <span className={cx('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold', tones[tone], className)}>{children}</span>;
}

export function Panel({ className, children, title, actions, id }: { className?: string; children: ReactNode; title?: ReactNode; actions?: ReactNode; id?: string }) {
  return (
    <section id={id} className={cx('jc-panel p-5', className)}>
      {(title || actions) && (
        <header className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="text-[15px] font-semibold text-ivory">{title}</h2>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

/** The tab an arrow key, Home or End moves to from tab `i` of `n` (round the ends); -1 for any other key. */
function tabStep(key: string, i: number, n: number) {
  if (key === 'ArrowRight') return (i + 1) % n;
  if (key === 'ArrowLeft') return (i + n - 1) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return -1;
}

/**
 * A row of pill tabs that scrolls sideways when it runs out of room (`className` places the row). Each tab is a 44 px tall
 * touch target round its pill, so the row looks as before. Arrow keys, Home and End move between the tabs and choose;
 * only the chosen one is in the tab order. A tab with its own panel names it (`controls`) and gives the panel its `id`
 * to be labelled by.
 */
export function Tabs<K extends string>({
  value,
  onChange,
  items,
  label,
  className,
}: {
  value: K;
  onChange: (key: K) => void;
  items: readonly { key: K; label: ReactNode; testid?: string; id?: string; controls?: string }[];
  label?: string;
  className?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  // The chosen tab in sight, however it was chosen (the address, a button elsewhere): only the row scrolls, not the page.
  useLayoutEffect(() => {
    const r = row.current;
    const t = r?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!r || !t) return;
    const a = r.getBoundingClientRect();
    const b = t.getBoundingClientRect();
    if (b.left < a.left) r.scrollLeft -= a.left - b.left;
    else if (b.right > a.right) r.scrollLeft += b.right - a.right;
  }, [value]);
  return (
    <div ref={row} role="tablist" aria-label={label} className={cx('flex gap-2 overflow-x-auto', className)}>
      {items.map((it, i) => {
        const on = it.key === value;
        return (
          <button
            key={it.key}
            id={it.id}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={it.controls}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(it.key)}
            onKeyDown={(e) => {
              const j = tabStep(e.key, i, items.length);
              if (j < 0) return;
              e.preventDefault();
              onChange(items[j]!.key);
              row.current?.querySelectorAll<HTMLElement>('[role="tab"]')[j]?.focus();
            }}
            data-testid={it.testid}
            className="jc-tap group flex min-h-11 shrink-0 items-center outline-none"
          >
            <span
              className={cx(
                'rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors',
                'group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-gold-400',
                on ? 'border-gold-500/60 bg-ink-700 text-gold-300' : 'border-line text-ink-300 group-hover:border-white/20 group-hover:text-ivory',
              )}
            >
              {it.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The arrow keys of a radio group drawn as buttons: the next or the previous option takes the focus and is chosen by its
 * own click, round the ends unless `round` is false. A held key takes one step, for a step may be a request. Goes on the
 * role="radiogroup"; only the chosen option is in the tab order (tabIndex 0, the others -1), and none is chosen while
 * they are aria-disabled.
 */
export function radioKeys(e: ReactKeyboardEvent<HTMLElement>, round = true) {
  const step = /^Arrow(Right|Down)$/.test(e.key) ? 1 : /^Arrow(Left|Up)$/.test(e.key) ? -1 : 0;
  if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  if (e.repeat) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not([aria-disabled="true"])')];
  const i = all.indexOf(e.target as HTMLElement);
  const next = i < 0 ? undefined : all[round ? (i + step + all.length) % all.length : i + step];
  next?.focus();
  next?.click();
}

/** The open dialogs, the one on top last: only that one has the keyboard. */
const dialogs: HTMLElement[] = [];

/** Focuses the first control in the box that takes the focus (hidden and disabled ones do not), or the last. */
function focusIn(box: HTMLElement, last: boolean) {
  const all = [...box.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex]')].filter((el) => el.tabIndex >= 0);
  if (last) all.reverse();
  all.some((el) => {
    el.focus();
    return document.activeElement === el;
  });
}

/** What a dialog calls its ✕ when it is not told: an app gives the word in the page's language once, for all of them. */
export const DialogCloseLabel = createContext('close');

/**
 * Accessible modal: Escape closes, focus moves into the dialog and back, and Tab goes round inside it instead of out
 * to the page behind. `closeLabel` names the ✕ button in place of the app's own word for it (DialogCloseLabel).
 */
export function Modal({ open, onClose, title, children, footer, wide, closeLabel }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean; closeLabel?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Callers pass inline onClose functions; reading it through a ref keeps the
  // focus effect from re-running (and stealing focus) on every parent render.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const titleId = useId();
  const usual = useContext(DialogCloseLabel);
  useEffect(() => {
    const box = ref.current;
    if (!open || !box) return;
    const prev = document.activeElement as HTMLElement | null;
    let backwards = false;
    const onKey = (e: KeyboardEvent) => {
      if (dialogs.at(-1) !== box) return;
      if (e.key === 'Tab') backwards = e.shiftKey;
      if (e.key === 'Escape') closeRef.current();
    };
    const onFocus = (e: FocusEvent) => {
      if (dialogs.at(-1) === box && !box.contains(e.target as Node)) focusIn(box, backwards);
    };
    dialogs.push(box);
    focusIn(box, false);
    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
      dialogs.splice(dialogs.indexOf(box), 1);
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      {/* Tab past either end lands here, also where the page itself ends, and goes on inside (onFocus). */}
      <div tabIndex={0} />
      <div className="absolute inset-0 bg-black/75 animate-fade-in" onClick={onClose} />
      <div ref={ref} className={cx('jc-panel relative w-full animate-rise rounded-b-none sm:rounded-b-[var(--radius-card)] max-h-[92dvh] overflow-auto', wide ? 'sm:max-w-2xl' : 'sm:max-w-md')}>
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h3 id={titleId} className="text-base font-semibold text-ivory">{title}</h3>
          {/* A 40 px target for a finger, laid out as the 26 px button it was. */}
          <button onClick={onClose} className="-m-[7px] grid size-10 shrink-0 place-items-center rounded text-ink-300 hover:text-ivory" aria-label={closeLabel ?? usual}>
            <XIcon />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
      <div tabIndex={0} />
    </div>
  );
}

/**
 * A figure ("9,876,543,210") that may wrap after a comma and nowhere else: in a box too narrow for it, a long amount
 * goes on to a second line a whole digit group at a time instead of running out of the box. It reads the same.
 */
export function Figure({ children }: { children: string }) {
  return (
    <>
      {children.split(',').map((part, i) =>
        i ? (
          <Fragment key={i}>
            ,<wbr />
            {part}
          </Fragment>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function Stat({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="jc-stat rounded-lg border border-line bg-ink-850 px-4 py-3">
      <div className="text-xs font-medium text-ink-300">{label}</div>
      <div className="mt-1 font-mono text-xl font-semibold text-ivory tabular-nums">{typeof value === 'string' ? <Figure>{value}</Figure> : value}</div>
      {sub && <div className="mt-0.5 text-xs text-ink-400">{sub}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="jc-empty rounded-xl border border-dashed border-line-strong px-4 py-10 text-center text-sm text-ink-300">{children}</div>;
}
