import { Button, Input } from '@jc/ui';
import { useI18n } from '../lib/i18n';
import { copyText, shareLink, type ShareData } from '../lib/share';
import { Outcome, useOutcome } from './Share';

/** A link shown in full, with Share and Copy: the table invite in the table settings, the referral link on My page. */
export function LinkShare({ data, label, hint, testId }: { data: ShareData; label: string; hint?: string; testId: string }) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useOutcome();
  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      <div className="text-xs font-semibold text-ink-300">{label}</div>
      <div className="flex gap-2">
        <Input readOnly value={data.url} className="min-w-0 flex-1 font-mono text-xs" aria-label={label} data-testid={`${testId}-url`} onFocus={(e) => e.target.select()} />
        <Button variant="outline" size="sm" className="min-h-10" onClick={async () => setOutcome((await copyText(data.url)) ? 'copied' : 'failed')} data-testid={`${testId}-copy`}>
          {t('share.copy')}
        </Button>
        <Button variant="outline" size="sm" className="min-h-10" onClick={async () => setOutcome(await shareLink(data))} data-testid={`${testId}-share`}>
          {t('share.share')}
        </Button>
      </div>
      <div className="flex min-h-4 flex-wrap items-center gap-x-2">
        {hint && <span className="text-xs text-ink-400">{hint}</span>}
        <Outcome outcome={outcome === 'cancelled' ? null : outcome} testId={`${testId}-status`} />
      </div>
    </div>
  );
}
