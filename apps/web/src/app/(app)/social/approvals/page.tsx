'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, Badge, Button, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { accountLabel, SocialPost } from '@/lib/social';
import { useOrgTime } from '@/lib/time';

export default function SocialApprovalsPage() {
  const { dateTime } = useOrgTime();
  const [rows, setRows] = useState<SocialPost[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (after?: string) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: '25', waitingForMe: 'true' });
      if (after) params.set('cursor', after);
      const page = await api<Page<SocialPost>>(`/social/posts?${params}`);
      setRows((prev) => (after ? [...prev, ...page.data] : page.data));
      setCursor(page.page.hasMore ? page.page.nextCursor : null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load posts waiting for approval');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <>
      <PageHeader title="Approvals" description="Posts other people prepared that wait for your approval. You cannot approve your own posts." />
      <SocialTabs />
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <Spinner />
      ) : rows.length === 0 && !error ? (
        <EmptyState title="Nothing waiting for you">Posts that need your approval appear here.</EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {rows.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
              <div className="min-w-0">
                <Link href={`/social/posts/${p.id}`} className="font-medium text-slate-900 hover:underline">
                  {p.caption.split('\n')[0].slice(0, 90)}
                </Link>
                <p className="text-xs text-slate-500">
                  {dateTime(p.scheduledAt)} · {p.targets.map((t) => accountLabel(t.account)).join(', ')} · by {p.author?.fullName ?? '—'}
                </p>
              </div>
              {p.offerDetected && <Badge tone="amber">Price or offer</Badge>}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" busy={loading} onClick={() => void load(cursor)}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
