'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Badge, Button, EmptyState, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useOrgTime } from '@/lib/time';
import { INTEREST, SiteVisit, statusTone, VISIT_STATUS, VisitStatus } from '@/lib/visits';

const DAY = 24 * 60 * 60_000;
const RANGES = [
  { key: 'week', label: 'Next 7 days', from: 0, days: 7 },
  { key: 'month', label: 'Next 30 days', from: 0, days: 30 },
  { key: 'past', label: 'Last 30 days', from: -30, days: 30 },
] as const;
type RangeKey = (typeof RANGES)[number]['key'];

/** Upcoming and recent site visits, grouped by day in the organization's timezone. */
export default function SiteVisitsPage() {
  const time = useOrgTime();
  const projects = useProjects();
  const [range, setRange] = useState<RangeKey>('week');
  const [whose, setWhose] = useState<'me' | 'all'>('me');
  const [status, setStatus] = useState<VisitStatus | ''>('');
  const [projectId, setProjectId] = useState('');
  const [rows, setRows] = useState<SiteVisit[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const r = RANGES.find((x) => x.key === range)!;
        // Whole days: from the start of today (browser time) for upcoming ranges.
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        const from = new Date(start.getTime() + r.from * DAY);
        const to = new Date(from.getTime() + r.days * DAY + (r.from < 0 ? DAY : 0));
        const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), limit: '100' });
        if (whose === 'me') params.set('host', 'me');
        if (status) params.set('status', status);
        if (projectId) params.set('projectId', projectId);
        if (after) params.set('cursor', after);
        const page = await api<Page<SiteVisit>>(`/site-visits?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.nextCursor);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load site visits');
      } finally {
        setLoading(false);
      }
    },
    [range, whose, status, projectId],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const groups = new Map<string, SiteVisit[]>();
  for (const v of rows) {
    const day = time.date(v.scheduledAt);
    groups.set(day, [...(groups.get(day) ?? []), v]);
  }
  const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: time.timeZone, timeStyle: 'short' });

  return (
    <>
      <PageHeader title="Site visits" description="Customers coming to see projects. Schedule and record visits from the lead's page." />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div role="radiogroup" aria-label="Time range" className="flex gap-1">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              role="radio"
              aria-checked={range === r.key}
              onClick={() => setRange(r.key)}
              className={`rounded-full px-3 py-1 text-sm ${range === r.key ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div className="w-52">
          <Select value={whose} onChange={(e) => setWhose(e.target.value as 'me' | 'all')} aria-label="Whose visits">
            <option value="me">I am hosting</option>
            <option value="all">Everyone I can see</option>
          </Select>
        </div>
        <div className="w-52">
          <Select value={status} onChange={(e) => setStatus(e.target.value as VisitStatus | '')} aria-label="Status">
            <option value="">Any status</option>
            {(Object.keys(VISIT_STATUS) as VisitStatus[]).map((s) => (
              <option key={s} value={s}>
                {VISIT_STATUS[s]}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-52">
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState title="No site visits in this range">Schedule one from a lead&apos;s page.</EmptyState>
      ) : (
        <div className="space-y-6">
          {[...groups.entries()].map(([day, visits]) => (
            <section key={day} aria-label={day}>
              <h2 className="mb-2 text-sm font-semibold text-slate-700">{day}</h2>
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
                {visits.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-sm text-slate-900">
                        <span className="font-medium">{clock(v.scheduledAt)}</span> ·{' '}
                        <Link href={`/leads/${v.lead.id}#site-visits`} className="font-medium hover:underline">
                          {v.lead.name}
                        </Link>{' '}
                        at {v.project.name}
                      </div>
                      <div className="text-xs text-slate-500">
                        <a href={`tel:${v.lead.phone}`} className="hover:underline">
                          {v.lead.phone}
                        </a>{' '}
                        · host {v.host.fullName} · {v.durationMinutes} min
                        {v.interest && ` · ${INTEREST[v.interest]}`}
                      </div>
                    </div>
                    <Badge tone={statusTone(v.status)}>{VISIT_STATUS[v.status]}</Badge>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {cursor && (
            <Button variant="secondary" busy={loading} onClick={() => void load(cursor)}>
              Show more
            </Button>
          )}
        </div>
      )}
    </>
  );
}
