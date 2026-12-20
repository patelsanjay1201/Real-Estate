'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { Notice, notificationsChanged } from '@/lib/notifications';
import { useOrgTime } from '@/lib/time';

const PAGE = 30;

export default function NotificationsPage() {
  const time = useOrgTime();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [rows, setRows] = useState<Notice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const q = new URLSearchParams({ limit: String(PAGE), ...(unreadOnly ? { unread: 'true' } : {}), ...(after ? { cursor: after } : {}) });
        const r = await api<Page<Notice>>(`/notifications?${q}`);
        setRows((prev) => (after ? [...prev, ...r.data] : r.data));
        setCursor(r.page.nextCursor);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load your notifications');
      } finally {
        setLoading(false);
      }
    },
    [unreadOnly],
  );

  useEffect(() => {
    // Fetch on mount and when the filter changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function markRead(n: Notice) {
    if (n.readAt) return;
    setBusy(n.id);
    try {
      const r = await api<{ data: Notice }>(`/notifications/${n.id}/read`, { method: 'POST' });
      setRows((prev) => (unreadOnly ? prev.filter((x) => x.id !== n.id) : prev.map((x) => (x.id === n.id ? r.data : x))));
      notificationsChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not mark it read');
    } finally {
      setBusy(null);
    }
  }

  async function markAll() {
    setBusy('all');
    try {
      await api('/notifications/read-all', { method: 'POST' });
      notificationsChanged();
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not mark them read');
    } finally {
      setBusy(null);
    }
  }

  const anyUnread = rows.some((r) => !r.readAt);
  return (
    <>
      <PageHeader
        title="Notifications"
        description="Alerts for you, such as leads waiting for a first call. Each one is also emailed to you when email is connected."
        actions={
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
              Unread only
            </label>
            <Button variant="secondary" onClick={() => void markAll()} busy={busy === 'all'} disabled={!anyUnread}>
              Mark all read
            </Button>
          </div>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {loading && !rows.length && <Spinner />}
      {!loading && !error && !rows.length && (
        <EmptyState title={unreadOnly ? 'Nothing unread' : 'No notifications yet'}>You will see alerts here when something needs you.</EmptyState>
      )}
      {rows.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white" aria-label="Your notifications">
          {rows.map((n) => (
            <li key={n.id} className={`flex flex-wrap items-start gap-3 p-4 ${n.readAt ? '' : 'bg-indigo-50/40'}`}>
              <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.readAt ? 'bg-transparent' : 'bg-indigo-600'}`} />
              <div className="min-w-0 flex-1">
                <p className={`text-sm ${n.readAt ? 'text-slate-700' : 'font-semibold text-slate-900'}`}>
                  {n.link ? (
                    <Link href={n.link} className="underline-offset-2 hover:underline" onClick={() => void markRead(n)}>
                      {n.title}
                    </Link>
                  ) : (
                    n.title
                  )}
                  {!n.readAt && <span className="sr-only"> (unread)</span>}
                </p>
                {n.body && <p className="mt-0.5 text-sm text-slate-600">{n.body}</p>}
                <p className="mt-1 text-xs text-slate-500">{time.dateTime(n.createdAt)}</p>
              </div>
              {!n.readAt && (
                <Button variant="secondary" className="py-1 text-xs" onClick={() => void markRead(n)} busy={busy === n.id}>
                  Mark read
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <div className="mt-4">
          <Button variant="secondary" onClick={() => void load(cursor)} busy={loading}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
