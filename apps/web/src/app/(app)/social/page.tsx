'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, Badge, Button, EmptyState, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { accountLabel, Festival, POST_STATUS_LABEL, postTone, SocialPost, SocialPostStatus } from '@/lib/social';
import { useOrgTime } from '@/lib/time';

type View = 'month' | 'week' | 'day' | 'list';
const DAY_MS = 86_400_000;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Calendar days are plain YYYY-MM-DD strings in the organization's timezone; arithmetic on them is done in UTC. */
const toDay = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => toDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS));
const weekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0

function range(view: View, anchor: string): { first: string; days: number } {
  if (view === 'day') return { first: anchor, days: 1 };
  if (view === 'week') return { first: addDays(anchor, -weekday(anchor)), days: 7 };
  const monthStart = `${anchor.slice(0, 8)}01`;
  const first = addDays(monthStart, -weekday(monthStart));
  const next = new Date(Date.parse(`${monthStart}T00:00:00Z`));
  next.setUTCMonth(next.getUTCMonth() + 1);
  const last = addDays(toDay(next), -1);
  const span = Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY_MS) + 1;
  return { first, days: Math.ceil(span / 7) * 7 };
}

function shift(view: View, anchor: string, by: number) {
  if (view === 'day') return addDays(anchor, by);
  if (view === 'week') return addDays(anchor, 7 * by);
  const d = new Date(Date.parse(`${anchor.slice(0, 8)}01T00:00:00Z`));
  d.setUTCMonth(d.getUTCMonth() + by);
  return toDay(d);
}

export default function SocialPlannerPage() {
  const { can } = useAuth();
  const { timeZone, dateTime } = useOrgTime();
  const dayIn = useMemo(() => {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    return (iso: string) => f.format(new Date(iso));
  }, [timeZone]);
  const timeIn = useMemo(() => {
    const f = new Intl.DateTimeFormat('en-IN', { timeZone, hour: 'numeric', minute: '2-digit' });
    return (iso: string) => f.format(new Date(iso));
  }, [timeZone]);
  const today = useMemo(() => dayIn(new Date().toISOString()), [dayIn]);

  const [view, setView] = useState<View>('month');
  const [anchor, setAnchor] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [festivals, setFestivals] = useState<Festival[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const day = anchor ?? today;
  const { first, days } = range(view, day);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: view === 'list' ? '25' : '200' });
        if (status) params.set('status', status);
        if (view !== 'list') {
          // A day either side covers any timezone; posts are then placed by their day in the organization's timezone.
          params.set('from', new Date(Date.parse(`${first}T00:00:00Z`) - DAY_MS).toISOString());
          params.set('to', new Date(Date.parse(`${first}T00:00:00Z`) + (days + 1) * DAY_MS).toISOString());
        }
        if (after) params.set('cursor', after);
        const page = await api<Page<SocialPost>>(`/social/posts?${params}`);
        setPosts((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.hasMore ? page.page.nextCursor : null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load posts');
      } finally {
        setLoading(false);
      }
    },
    [view, status, first, days],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const year = Number(day.slice(0, 4));
  useEffect(() => {
    let live = true;
    api<{ data: Festival[] }>(`/festivals?year=${year}`)
      .then((r) => live && setFestivals(r.data))
      .catch(() => live && setFestivals([]));
    return () => {
      live = false;
    };
  }, [year]);

  const byDay = useMemo(() => {
    const m = new Map<string, SocialPost[]>();
    for (const p of posts) {
      const k = dayIn(p.scheduledAt);
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    for (const list of m.values()) list.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    return m;
  }, [posts, dayIn]);
  const festivalOn = (d: string) => festivals.filter((f) => f.date === d);

  const title =
    view === 'month'
      ? new Date(`${day.slice(0, 8)}01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
      : view === 'list'
        ? 'All posts, newest first'
        : `${new Date(`${first}T00:00:00Z`).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'UTC' })}${
            days > 1 ? ` to ${new Date(`${addDays(first, days - 1)}T00:00:00Z`).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'UTC' })}` : ''
          }`;

  const cells = Array.from({ length: days }, (_, i) => addDays(first, i));

  return (
    <>
      <PageHeader
        title="Social planner"
        description="Facebook and Instagram posts, planned on a calendar and published at their time."
        actions={
          can('social:manage') ? (
            <Link href="/social/posts/new" className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700">
              New post
            </Link>
          ) : undefined
        }
      />
      <SocialTabs />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Calendar view" className="inline-flex overflow-hidden rounded-md border border-slate-300">
          {(['month', 'week', 'day', 'list'] as View[]).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              aria-pressed={view === v}
              className={`px-3 py-1.5 text-sm capitalize ${view === v ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}
            >
              {v}
            </button>
          ))}
        </div>
        {view !== 'list' && (
          <>
            <Button variant="secondary" onClick={() => setAnchor(shift(view, day, -1))} aria-label={`Previous ${view}`}>
              ←
            </Button>
            <Button variant="secondary" onClick={() => setAnchor(null)}>
              Today
            </Button>
            <Button variant="secondary" onClick={() => setAnchor(shift(view, day, 1))} aria-label={`Next ${view}`}>
              →
            </Button>
          </>
        )}
        <h2 className="mx-2 text-base font-semibold text-slate-900" aria-live="polite">
          {title}
        </h2>
        <label className="ml-auto flex items-center gap-2 text-sm text-slate-600">
          Status
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
            <option value="">All</option>
            {(Object.keys(POST_STATUS_LABEL) as SocialPostStatus[]).map((s) => (
              <option key={s} value={s}>
                {POST_STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </label>
        {loading && <Spinner small />}
      </div>
      {error && <Alert>{error}</Alert>}

      {view === 'list' ? (
        !loading && posts.length === 0 && !error ? (
          <EmptyState title="No posts yet">{can('social:manage') ? 'Choose New post to plan the first one.' : 'Posts your team plans appear here.'}</EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <caption className="sr-only">Posts</caption>
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-2">Post</th>
                  <th scope="col" className="px-4 py-2">Publishes</th>
                  <th scope="col" className="px-4 py-2">Accounts</th>
                  <th scope="col" className="px-4 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {posts.map((p) => (
                  <tr key={p.id}>
                    <td className="max-w-md px-4 py-2">
                      <Link href={`/social/posts/${p.id}`} className="line-clamp-2 font-medium text-slate-900 hover:underline">
                        {p.caption}
                      </Link>
                      {p.project && <div className="text-xs text-slate-500">{p.project.name}</div>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">{dateTime(p.scheduledAt)}</td>
                    <td className="px-4 py-2">{p.targets.map((t) => accountLabel(t.account)).join(', ')}</td>
                    <td className="px-4 py-2">
                      <Badge tone={postTone(p.status)}>{POST_STATUS_LABEL[p.status]}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className={`grid gap-px overflow-hidden rounded-lg border border-slate-200 bg-slate-200 ${view === 'day' ? 'grid-cols-1' : 'grid-cols-7'}`}>
          {view !== 'day' &&
            WEEKDAYS.map((w) => (
              <div key={w} className="bg-slate-50 px-2 py-1 text-xs font-semibold uppercase text-slate-500" aria-hidden="true">
                {w}
              </div>
            ))}
          {cells.map((d) => {
            const list = byDay.get(d) ?? [];
            const fest = festivalOn(d);
            const outside = view === 'month' && d.slice(0, 7) !== day.slice(0, 7);
            const label = new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
            return (
              <section
                key={d}
                aria-label={`${label}: ${list.length} ${list.length === 1 ? 'post' : 'posts'}`}
                className={`bg-white p-1.5 ${view === 'month' ? 'min-h-28' : 'min-h-64'} ${outside ? 'bg-slate-50 text-slate-400' : ''}`}
              >
                <div className="mb-1 flex items-center justify-between">
                  <span className={`text-xs ${d === today ? 'rounded-full bg-slate-900 px-1.5 font-semibold text-white' : 'text-slate-600'}`}>
                    {view === 'day' ? label : Number(d.slice(8))}
                  </span>
                  {can('social:manage') && d >= today && (
                    <Link href={`/social/posts/new?day=${d}`} className="text-xs text-slate-400 hover:text-slate-900" aria-label={`New post on ${label}`}>
                      +
                    </Link>
                  )}
                </div>
                {fest.map((f) => (
                  <p key={f.id} className="mb-1 truncate rounded bg-amber-50 px-1 text-xs text-amber-800" title={f.name}>
                    {f.name}
                  </p>
                ))}
                <ul className="space-y-1">
                  {list.map((p) => (
                    <li key={p.id}>
                      <Link
                        href={`/social/posts/${p.id}`}
                        className="block truncate rounded border border-slate-200 px-1 py-0.5 text-xs text-slate-800 hover:bg-slate-50"
                        title={`${POST_STATUS_LABEL[p.status]}: ${p.caption}`}
                      >
                        <span className="text-slate-500">{timeIn(p.scheduledAt)}</span> {p.caption.split('\n')[0]}
                        <span className="sr-only"> ({POST_STATUS_LABEL[p.status]})</span>
                        <span
                          aria-hidden="true"
                          className={`ml-1 inline-block h-1.5 w-1.5 rounded-full ${
                            { green: 'bg-green-600', red: 'bg-red-600', amber: 'bg-amber-500', neutral: 'bg-slate-400' }[postTone(p.status)]
                          }`}
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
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
