/**
 * Pre-action toggles while another player is to act: Check/Fold and Check when nothing is to call, Fold against a bet.
 * The room keeps the choice and carries it out on this player's turn only while it still fits (a bet cancels a Check,
 * with a notice); pressing the chosen one again clears it. The pressed state shown is the room's `you.preAction`; a
 * press shows at once until the next state arrives.
 */
import type { PreActionKind, TableView } from '@jc/types';
import { CheckIcon, cx } from '@jc/ui';
import { useState } from 'react';
import { useI18n } from '../lib/i18n';
import { preActionSpot } from './preAction';

/**
 * `column`: in a short screen's column (short.ts) the title takes a line and the buttons share the next. `locked`: the
 * view is not yet the room's (as the time bank's), so nothing is chosen on it. `onPick`: whether the choice went out.
 */
export function PreActions({ s, onPick, column = false, locked = false }: { s: TableView; onPick: (kind: PreActionKind | null) => boolean; column?: boolean; locked?: boolean }) {
  const { t } = useI18n();
  const [pressed, setPressed] = useState<{ version: number; kind: PreActionKind | null } | null>(null);
  const spot = preActionSpot(s);
  if (!spot) return null;
  const kept = pressed?.version === s.version ? pressed.kind : (s.you.preAction ?? null);
  const pick = (k: PreActionKind) => {
    const next = kept === k ? null : k;
    if (onPick(next)) setPressed({ version: s.version, kind: next });
  };
  return (
    <div
      role="group"
      aria-label={t('pre.title')}
      className={cx('pointer-events-auto flex items-center gap-1.5 rounded-xl border border-white/10 bg-ink-900 p-1.5', column ? 'flex-wrap' : 'sm:self-end')}
      data-testid="pre-actions"
    >
      <span className={cx('px-1.5 text-[11px] font-semibold text-ink-300', column && 'w-full')}>{t('pre.title')}</span>
      {spot.choices.map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={kept === k}
          disabled={locked}
          onClick={() => pick(k)}
          className={cx(
            'jc-tap h-10 rounded-lg border font-semibold transition disabled:opacity-60',
            column ? 'min-w-0 flex-1 px-1 text-xs' : 'min-w-[5.5rem] px-3 text-sm',
            kept === k ? 'border-gold-400 bg-gold-500/25 text-gold-300' : 'border-white/10 bg-ink-850 text-ivory hover:bg-ink-800',
          )}
          data-testid={`pre-${k}`}
        >
          {kept === k && <CheckIcon className="mr-1 inline size-3.5 align-[-2px]" />}
          {t(`pre.${k}`)}
        </button>
      ))}
    </div>
  );
}
