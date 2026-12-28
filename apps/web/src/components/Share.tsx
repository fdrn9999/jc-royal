import { Button } from '@jc/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useI18n } from '../lib/i18n';
import { shareLink, type ShareData, type ShareResult } from '../lib/share';

/** What a share or copy did, said for a few seconds next to the button (and to screen readers). */
export function useOutcome() {
  const [outcome, setOutcome] = useState<ShareResult | null>(null);
  useEffect(() => {
    if (!outcome) return;
    const h = setTimeout(() => setOutcome(null), 2_500);
    return () => clearTimeout(h);
  }, [outcome]);
  return [outcome, setOutcome] as const;
}

export function Outcome({ outcome, testId }: { outcome: ShareResult | null; testId?: string }) {
  const { t } = useI18n();
  const text = outcome === 'copied' ? t('share.copied') : outcome === 'shared' ? t('share.shared') : outcome === 'failed' ? t('share.failed') : '';
  return (
    <span role="status" aria-live="polite" className={`text-xs ${outcome === 'failed' ? 'text-[#f3b0b2]' : 'text-gold-300'}`} data-testid={testId}>
      {text}
    </span>
  );
}

/** One button: the system share sheet where there is one, otherwise a copy of the link. */
export function ShareButton({ data, label, children, testId, size = 'sm', variant = 'subtle', className }: { data: ShareData; label: string; children?: ReactNode; testId?: string; size?: 'sm' | 'md' | 'icon'; variant?: 'subtle' | 'outline' | 'ghost'; className?: string }) {
  const [outcome, setOutcome] = useOutcome();
  return (
    <span className="relative inline-flex items-center">
      <Button size={size} variant={variant} className={className} onClick={async () => setOutcome(await shareLink(data))} aria-label={label} data-testid={testId}>
        {children ?? label}
      </Button>
      {outcome && outcome !== 'cancelled' && (
        <span className="absolute right-0 top-full z-50 mt-1 whitespace-nowrap rounded-md border border-gold-500/30 bg-ink-950/95 px-2 py-1 shadow-lg">
          <Outcome outcome={outcome} testId={testId ? `${testId}-status` : undefined} />
        </span>
      )}
    </span>
  );
}
