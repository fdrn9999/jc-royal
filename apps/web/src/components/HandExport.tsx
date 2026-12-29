/**
 * The hand list's export: the hands its filters show as a CSV or JSON file (GET /api/me/hands/export). A file holds a
 * limited number of hands; where there are more, the next file goes on after it.
 */
import type { HandExportDto, HandExportFormat } from '@jc/types';
import { Button, Modal } from '@jc/ui';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { saveFile } from '../lib/download';
import { useI18n } from '../lib/i18n';

/** `query`: the list's filters as the API takes them, without paging. `disabled`: the list shows no hand. */
export function HandExport({ query, disabled }: { query: string; disabled: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" className="min-h-11" disabled={disabled} onClick={() => setOpen(true)} data-testid="hands-export">
        {t('hands.export')}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('hands.export')} closeLabel={t('common.close')}>
        {/* Other filters are another export: the place to go on from belongs to the filters it came with. */}
        <ExportFiles key={query} query={query} />
      </Modal>
    </>
  );
}

function ExportFiles({ query }: { query: string }) {
  const { t, err } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ format: HandExportFormat; count: number; next: HandExportDto['next'] } | null>(null);
  // Closing the dialog gives up a file that is still being made.
  const gone = useRef<AbortController>(null);
  useEffect(() => {
    const ac = (gone.current = new AbortController());
    return () => ac.abort();
  }, []);

  async function save(format: HandExportFormat, after: HandExportDto['next'] = null) {
    const { signal } = gone.current!;
    setBusy(after ? 'next' : format);
    setError(null);
    try {
      const q = new URLSearchParams(query);
      q.set('format', format);
      if (after) {
        q.set('before', String(after.before));
        q.set('beforeId', after.beforeId);
      }
      const file = await api<HandExportDto>(`/api/me/hands/export?${q}`, { signal });
      if (signal.aborted) return;
      // The byte order mark tells spreadsheets the file is UTF-8.
      saveFile(format === 'csv' ? new Blob(['\uFEFF', file.text], { type: 'text/csv;charset=utf-8' }) : new Blob([file.text], { type: 'application/json' }), file.filename);
      setDone({ format, count: file.count, next: file.next });
    } catch (x) {
      if (!signal.aborted) setError(x instanceof ApiError && x.code === 'rate_limited' ? err(x.code) : t('hands.export.failed'));
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4 text-sm text-ink-200">
      <p>
        {t('hands.export.about')}
        {query && ` ${t('hands.export.filtered')}`}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {(['csv', 'json'] as const).map((f) => (
          <Button key={f} variant="outline" className="min-h-11" loading={busy === f} disabled={busy !== null} onClick={() => void save(f)} data-testid={`hands-export-${f}`}>
            {t(`hands.export.${f}`)}
          </Button>
        ))}
      </div>
      {/* Taken away while the next file is made: the same words again are read out only when they are put there anew. */}
      <div role="status">
        {done && busy === null && !error && (
          <p>
            {t('hands.export.done', { n: done.count.toLocaleString() })}
            {done.next && ` ${t('hands.export.more')}`}
          </p>
        )}
      </div>
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      {done?.next && (
        <Button variant="outline" className="min-h-11" loading={busy === 'next'} disabled={busy !== null} onClick={() => void save(done.format, done.next)} data-testid="hands-export-next">
          {t('hands.export.next')}
        </Button>
      )}
    </div>
  );
}
