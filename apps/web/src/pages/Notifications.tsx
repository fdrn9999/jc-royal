/**
 * /notifications: every item of the inbox, newest first, by kind (all, social, game, account, service) and unread only if
 * asked; more at the end, a page at a time. The bell in the header shows the newest; this page the rest.
 */
import { INBOX_FILTER_NAMES, type InboxFilter, type InboxItemDto } from '@jc/types';
import { Button, Empty, Tabs } from '@jc/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { InboxEntry, useInboxText, useOpenInboxItem } from '../components/Inbox';
import { LoadFailed, Loading } from '../components/Loading';
import { useAuth } from '../lib/auth';
import { fetchInbox, readAllInbox } from '../lib/inbox';
import { useMinuteNow } from '../lib/lastOnline';
import { useUnread } from '../lib/unread';

type Tab = InboxFilter | 'all';
const TABS: Tab[] = ['all', ...INBOX_FILTER_NAMES];

export function NotificationsPage() {
  const { t, tr } = useInboxText();
  const { me } = useAuth();
  const { notifications = 0 } = useUnread(me?.id ?? '');
  const [tab, setTab] = useState<Tab>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState<InboxItemDto[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState(false);
  // The next page did not load; marking all as read did not work.
  const [moreFailed, setMoreFailed] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const now = useMinuteNow();
  const asks = useRef(0);
  const filter = tab === 'all' ? undefined : tab;

  // The first page again (a tab or the toggle changed, or the count did: an item came or was read elsewhere). An answer
  // to an earlier ask than the last changes nothing, and neither does one while a later page is being read. Until the
  // first page is there, the button would ask for a page of the list before, so it waits for it.
  const load = useCallback(async () => {
    const ask = ++asks.current;
    setMore(true);
    try {
      const r = await fetchInbox({ filter, unread: unreadOnly });
      if (ask !== asks.current) return;
      setItems(r.items);
      setNext(r.next);
      setFailed(false);
      setMoreFailed(false);
    } catch {
      if (ask === asks.current) setFailed(true);
    } finally {
      if (ask === asks.current) setMore(false);
    }
  }, [filter, unreadOnly]);
  useEffect(() => {
    void load();
  }, [load, notifications]);

  async function loadMore() {
    if (!next) return;
    const ask = ++asks.current;
    setMore(true);
    setMoreFailed(false);
    try {
      const r = await fetchInbox({ filter, unread: unreadOnly, before: next });
      if (ask !== asks.current) return;
      setItems((l) => [...(l ?? []), ...r.items.filter((i) => !l?.some((x) => x.id === i.id))]);
      setNext(r.next);
    } catch {
      if (ask === asks.current) setMoreFailed(true);
    } finally {
      if (ask === asks.current) setMore(false);
    }
  }

  // The page as it is when an answer comes: a tab changed meanwhile is read, not the one the button was pressed on, and
  // a failure is said only on the one it was pressed on.
  const latestLoad = useRef(load);
  latestLoad.current = load;
  async function readAll() {
    setReadFailed(false);
    const done = await readAllInbox(setItems, filter);
    if (!done && latestLoad.current === load) setReadFailed(true);
    void latestLoad.current();
  }

  // Another tab or the toggle: the list and its cursor go with it (more of the old list would be appended to the new),
  // and so does what failed there.
  function choose(nextTab: Tab, nextUnread: boolean) {
    if (nextTab === tab && nextUnread === unreadOnly) return;
    setTab(nextTab);
    setUnreadOnly(nextUnread);
    setItems(null);
    setNext(null);
    setFailed(false);
    setMoreFailed(false);
    setReadFailed(false);
  }

  const open = useOpenInboxItem();
  const openItem = useCallback(
    (i: InboxItemDto) => {
      if (!i.readAt) setItems((l) => l?.map((x) => (x.id === i.id ? { ...x, readAt: Date.now() } : x)) ?? null);
      open(i);
    },
    [open],
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-ivory sm:text-2xl">{t('inbox.title')}</h1>
        <Button size="sm" variant="subtle" className="min-h-10" onClick={() => void readAll()} disabled={!items?.some((i) => !i.readAt)} data-testid="inbox-read-all">
          {tr('readAll')}
        </Button>
      </div>
      {readFailed && <p className="text-sm text-danger" role="alert">{t('common.error')}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {/* A phone gives the scrolling chips a line of their own, edge to edge, and the checkbox the next one: beside it, the
            row's bleed into the page margin ran under the checkbox and cut a chip there. */}
        <Tabs
          className="-mx-4 min-w-0 grow basis-[calc(100%+2rem)] px-4 sm:mx-0 sm:basis-0 sm:px-0"
          label={tr('filter')}
          value={tab}
          onChange={(k) => choose(k, unreadOnly)}
          items={TABS.map((k) => ({ key: k, testid: `inbox-tab-${k}`, label: tr(`f.${k}`) }))}
        />
        <label className="flex min-h-10 shrink-0 cursor-pointer items-center gap-2 text-xs text-ink-300">
          <input type="checkbox" className="accent-gold-500" checked={unreadOnly} onChange={(e) => choose(tab, e.target.checked)} data-testid="inbox-unread-only" />
          {tr('unreadOnly')}
        </label>
      </div>
      {!items ? (
        failed ? <LoadFailed onRetry={() => void load()} /> : <Loading />
      ) : items.length === 0 ? (
        <Empty>{tr(unreadOnly ? 'emptyUnread' : 'empty')}</Empty>
      ) : (
        <>
          <ul className="jc-panel divide-y divide-white/5 overflow-hidden" data-testid="inbox-list">
            {items.map((i) => (
              <li key={i.id}>
                <InboxEntry item={i} now={now} onOpen={openItem} />
              </li>
            ))}
          </ul>
          {next && (
            <div className="flex flex-col items-center gap-2">
              {moreFailed && <p className="text-sm text-danger" role="alert">{t('common.loadFailed')}</p>}
              <Button size="sm" variant="ghost" onClick={() => void loadMore()} disabled={more} data-testid="inbox-more">
                {moreFailed ? t('common.retry') : tr('more')}
              </Button>
            </div>
          )}
        </>
      )}
      <p className="text-xs text-ink-400">{tr('retention')}</p>
    </div>
  );
}
