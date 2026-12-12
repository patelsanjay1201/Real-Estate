'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { NewLeadForm } from '@/components/leads/new-lead-form';
import { Alert, Badge, Button, EmptyState, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ago, Lead, SOURCES, Stage, stageTone } from '@/lib/leads';
import { useOrgTime } from '@/lib/time';

export default function LeadsPage() {
  const { can } = useAuth();
  const router = useRouter();
  const time = useOrgTime();
  const [rows, setRows] = useState<Lead[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('open');
  const [stage, setStage] = useState('');
  const [source, setSource] = useState('');
  const [mine, setMine] = useState(false);
  const [due, setDue] = useState(false);
  const [overdue, setOverdue] = useState(false);
  const [showNew, setShowNew] = useState(false);

  useEffect(() => {
    api<{ data: Stage[] }>('/pipeline/stages')
      .then((r) => setStages(r.data))
      .catch(() => setStages([]));
  }, []);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '50', status });
        if (q) params.set('q', q);
        if (stage) params.set('stage', stage);
        if (source) params.set('source', source);
        if (mine) params.set('owner', 'me');
        if (due) params.set('followUpDue', 'true');
        if (overdue) params.set('responseOverdue', 'true');
        if (after) params.set('cursor', after);
        const page = await api<Page<Lead>>(`/leads?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.hasMore ? page.page.nextCursor : null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load leads');
      } finally {
        setLoading(false);
      }
    },
    [q, status, stage, source, mine, due, overdue],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      <PageHeader
        title="Leads"
        description="Every inquiry, from every source, in one place."
        actions={
          <div className="flex gap-2">
            {can('lead:import') && (
              <Link href="/leads/import" className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2">
                Import
              </Link>
            )}
            {can('lead:create') && <Button onClick={() => setShowNew((v) => !v)}>{showNew ? 'Close' : 'New lead'}</Button>}
          </div>
        }
      />
      {showNew && <NewLeadForm onCreated={(l) => router.push(`/leads/${l.id}`)} />}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="w-64">
          <label htmlFor="q" className="sr-only">Search</label>
          <Input id="q" placeholder="Name, phone or email" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="w-36">
          <label htmlFor="status" className="sr-only">Status</label>
          <Select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="open">Open</option>
            <option value="won">Won</option>
            <option value="lost">Lost</option>
            <option value="all">All</option>
          </Select>
        </div>
        <div className="w-48">
          <label htmlFor="stage" className="sr-only">Stage</label>
          <Select id="stage" value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">All stages</option>
            {stages.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
          </Select>
        </div>
        <div className="w-44">
          <label htmlFor="source" className="sr-only">Source</label>
          <Select id="source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">All sources</option>
            {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> My leads
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={due} onChange={(e) => setDue(e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> Follow-up due
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> First call overdue
        </label>
      </div>

      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      {!loading && rows.length === 0 && !error ? (
        <EmptyState title="No leads match">{can('lead:create') ? 'Change the filters, or enter a new lead.' : 'Change the filters.'}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3">Customer</th>
                <th scope="col" className="px-4 py-3">Stage</th>
                <th scope="col" className="px-4 py-3">Project</th>
                <th scope="col" className="px-4 py-3">Source</th>
                <th scope="col" className="px-4 py-3">Owner</th>
                <th scope="col" className="px-4 py-3">Next follow-up</th>
                <th scope="col" className="px-4 py-3" title="Time since the lead came in">Age</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((l) => {
                const overdue = l.nextFollowUpAt && new Date(l.nextFollowUpAt) <= new Date() && l.stage.category === 'OPEN';
                return (
                  <tr key={l.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link href={`/leads/${l.id}`} className="font-medium text-slate-900 hover:underline">{l.contact.fullName}</Link>
                      <div className="text-slate-500">{l.contact.phone}</div>
                      {l.responseSla?.overdue && l.stage.category === 'OPEN' && (
                        <div className="mt-1"><Badge tone="red">First call overdue</Badge></div>
                      )}
                    </td>
                    <td className="px-4 py-3"><Badge tone={stageTone(l.stage.category)}>{l.stage.name}</Badge></td>
                    <td className="px-4 py-3">{l.project?.name ?? <span className="text-slate-400">—</span>}</td>
                    <td className="px-4 py-3">{SOURCES[l.source] ?? l.source}{l.campaign && <div className="text-xs text-slate-500">{l.campaign}</div>}</td>
                    <td className="px-4 py-3">{l.owner?.fullName ?? <span className="text-slate-400">Unassigned</span>}</td>
                    <td className={`px-4 py-3 ${overdue ? 'font-medium text-red-700' : ''}`}>{l.nextFollowUpAt ? time.dateTime(l.nextFollowUpAt) : '—'}{overdue && ' (due)'}</td>
                    <td className="px-4 py-3 text-slate-500">{ago(l.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-4 flex justify-center">
        {loading ? <Spinner /> : cursor && <Button variant="secondary" onClick={() => void load(cursor)}>Load more</Button>}
      </div>
    </>
  );
}
