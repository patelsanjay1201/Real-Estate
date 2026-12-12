'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Badge, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ago, Lead, SOURCES, Stage } from '@/lib/leads';
import { formatMoney } from '@/lib/money';

interface Column {
  stage: Stage;
  count: number;
  leads: Lead[];
}

/**
 * Pipeline board. Leads are moved from the lead page, where the allowed moves and
 * each stage's required fields are shown, so every move goes through the same rules.
 */
export default function PipelinePage() {
  const { me } = useAuth();
  const projects = useProjects();
  const [cols, setCols] = useState<Column[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState('');
  const [mine, setMine] = useState(false);
  const [showClosed, setShowClosed] = useState(false);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ perStage: '25' });
      if (projectId) params.set('projectId', projectId);
      if (mine) params.set('owner', 'me');
      setCols((await api<{ data: Column[] }>(`/leads/board?${params}`)).data);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the pipeline');
    }
  }, [projectId, mine]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 100);
    return () => clearTimeout(t);
  }, [load]);

  const visible = cols?.filter((c) => showClosed || (c.stage.category === 'OPEN' && !c.stage.systemControlled) || c.count > 0);
  const scopeNote = me && ['BRANCH', 'COMPANY', 'TEAM', 'OWN'].includes(me.scope) ? `You see leads within your ${me.scope.toLowerCase()} scope.` : undefined;

  return (
    <>
      <PageHeader title="Pipeline" description={['Where every open lead stands.', scopeNote].filter(Boolean).join(' ')} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="w-56">
          <label htmlFor="project" className="sr-only">Project</label>
          <Select id="project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> My leads
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> Show empty booking and closed stages
        </label>
      </div>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {!visible ? (
        <div className="flex justify-center p-10"><Spinner /></div>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-4" role="list" aria-label="Pipeline stages">
          {visible.map((c) => (
            <section key={c.stage.key} role="listitem" aria-labelledby={`col-${c.stage.key}`} className="flex w-64 shrink-0 flex-col rounded-lg border border-slate-200 bg-slate-100">
              <header className="flex items-center justify-between px-3 py-2">
                <h2 id={`col-${c.stage.key}`} className="text-sm font-semibold text-slate-800">{c.stage.name}</h2>
                <Badge tone={c.stage.category === 'WON' ? 'green' : c.stage.category === 'LOST' ? 'red' : 'neutral'}>{c.count}</Badge>
              </header>
              {c.stage.systemControlled && <p className="px-3 pb-2 text-xs text-slate-500">Set by the booking process</p>}
              <ul className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto px-2 pb-2">
                {c.leads.map((l) => (
                  <li key={l.id}>
                    <Link href={`/leads/${l.id}`} className="block rounded-md border border-slate-200 bg-white p-2.5 text-sm shadow-sm transition hover:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">
                      <div className="font-medium text-slate-900">{l.contact.fullName}</div>
                      <div className="text-xs text-slate-500">{[l.project?.name, SOURCES[l.source]].filter(Boolean).join(' · ')}</div>
                      {l.budgetMaxMinor && <div className="mt-1 text-xs text-slate-600">Up to {formatMoney(l.budgetMaxMinor)}</div>}
                      <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
                        <span>{l.owner?.fullName ?? 'Unassigned'}</span>
                        <span title="Time in this stage">{ago(l.stageChangedAt)} here</span>
                      </div>
                    </Link>
                  </li>
                ))}
                {c.count > c.leads.length && (
                  <li className="px-1 text-xs text-slate-500">and {c.count - c.leads.length} more (filter the Leads list by this stage)</li>
                )}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
