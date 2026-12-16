'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useOrgTime } from '@/lib/time';
import { STATUS_LABEL, STATUS_TONE, Workflow } from '@/lib/workflows';

/** Automations: when something happens to a lead, check conditions, then create tasks, add notes or email the team. */
export default function WorkflowsPage() {
  const time = useOrgTime();
  const [rows, setRows] = useState<Workflow[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<{ data: Workflow[] }>(`/workflows${archived ? '?archived=true' : ''}`)
      .then((r) => live && setRows(r.data))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not load the workflows'));
    return () => {
      live = false;
    };
  }, [archived]);

  return (
    <div>
      <PageHeader
        title="Workflows"
        description="Automations that run when something happens to a lead: a new lead arrives, it changes stage or owner, or a site visit is completed. They can check conditions, wait, create tasks, add notes and email your team."
        actions={
          <Link href="/workflows/new">
            <Button>New workflow</Button>
          </Link>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <Card>
        <div className="mb-3 flex justify-end">
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
          </label>
        </div>
        {!rows ? (
          <div className="flex justify-center p-8">
            <Spinner />
          </div>
        ) : rows.length === 0 ? (
          <EmptyState title="No workflows yet">Create one to automate follow-ups, reminders and notes.</EmptyState>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                <th className="py-2 font-medium">Workflow</th>
                <th className="py-2 font-medium">Runs when</th>
                <th className="py-2 font-medium">Status</th>
                <th className="py-2 font-medium">Runs</th>
                <th className="py-2 font-medium">Last changed</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => (
                <tr key={w.id} className="border-b border-slate-100 align-top">
                  <td className="py-2">
                    <Link className="font-medium text-indigo-700 underline hover:text-indigo-900" href={`/workflows/${w.id}`}>
                      {w.name}
                    </Link>
                    {w.description && <p className="text-xs text-slate-500">{w.description}</p>}
                  </td>
                  <td className="py-2 text-slate-700">{w.triggerLabel}</td>
                  <td className="py-2">
                    <Badge tone={STATUS_TONE[w.status]}>{STATUS_LABEL[w.status]}</Badge>
                  </td>
                  <td className="py-2 text-xs text-slate-600">
                    {w.runs?.SUCCEEDED ?? 0} finished
                    {w.runs?.RUNNING ? `, ${w.runs.RUNNING} running` : ''}
                    {w.runs?.FAILED ? <span className="text-red-700">, {w.runs.FAILED} failed</span> : ''}
                  </td>
                  <td className="py-2 text-xs text-slate-500">
                    {time.dateTime(w.updatedAt)} · version {w.definitionVersion}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
