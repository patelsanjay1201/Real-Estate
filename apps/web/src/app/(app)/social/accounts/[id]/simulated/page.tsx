'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { PostPreview } from '@/components/social/post-editor';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, Button, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { accountLabel, SimulatedPost, SocialAccount, SocialPost } from '@/lib/social';
import { useOrgTime } from '@/lib/time';

/** What the simulator "published" to one test account: the exact text and images Meta would have received. */
export default function SimulatedFeedPage() {
  const { id } = useParams<{ id: string }>();
  const { dateTime } = useOrgTime();
  const [account, setAccount] = useState<SocialAccount | null>(null);
  const [feed, setFeed] = useState<SimulatedPost[] | null>(null);
  const [posts, setPosts] = useState<Record<string, SocialPost>>({});
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [accounts, f] = await Promise.all([
        api<{ data: SocialAccount[] }>('/social/accounts?includeDisconnected=true'),
        api<{ data: SimulatedPost[] }>(`/social/accounts/${id}/simulated-feed`),
      ]);
      setAccount(accounts.data.find((a) => a.id === id) ?? null);
      setFeed(f.data);
      // The images come from the app's own post; the simulator kept only their size and type.
      const ids = [...new Set(f.data.slice(0, 30).map((x) => x.postId))];
      const loaded = await Promise.all(ids.map((pid) => api<{ data: SocialPost }>(`/social/posts/${pid}`).then((r) => r.data).catch(() => null)));
      setPosts(Object.fromEntries(loaded.filter((p): p is SocialPost => !!p).map((p) => [p.id, p])));
    } catch (e) {
      if (e instanceof ApiError && e.problem.status === 404) setNotFound(true);
      else setError(e instanceof ApiError ? e.message : 'Could not load the simulated posts');
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <>
      <PageHeader
        title={account ? `Simulated posts: ${accountLabel(account)}` : 'Simulated posts'}
        description="What the simulator received for this test account, exactly as Meta would have. None of it is on Facebook or Instagram."
        actions={
          <Button variant="secondary" onClick={() => void load()}>
            Refresh
          </Button>
        }
      />
      <SocialTabs />
      <div className="space-y-4">
        <Alert tone="warning">
          <strong>Simulated.</strong> These posts exist only inside this app&apos;s test simulator and are kept for 30 days. Nothing here was published to
          Facebook or Instagram.
        </Alert>
        {notFound ? (
          <EmptyState title="Account not found">
            <Link href="/social/accounts" className="underline">
              Back to accounts
            </Link>
          </EmptyState>
        ) : error ? (
          <Alert>{error}</Alert>
        ) : feed === null ? (
          <Spinner />
        ) : feed.length === 0 ? (
          <EmptyState title="No simulated posts yet">Schedule a post for this test account; it appears here within a minute of its time.</EmptyState>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {feed.map((f) => {
              const p = posts[f.postId];
              return (
                <li key={f.id} className="space-y-2">
                  <PostPreview
                    platform={f.platform}
                    name={account ? `${accountLabel(account)}` : 'Test account'}
                    text={f.message ?? ''}
                    mediaIds={p ? p.media.map((m) => m.id) : []}
                  />
                  <p className="text-xs text-slate-500">
                    Simulated {dateTime(f.createdAt)} · {f.images.length} {f.images.length === 1 ? 'image' : 'images'} received ·{' '}
                    <span className="font-mono">id {f.id}</span>
                  </p>
                  <Link href={`/social/posts/${f.postId}`} className="text-xs underline">
                    Open the post in the planner
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
