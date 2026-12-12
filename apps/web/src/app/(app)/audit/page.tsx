'use client';

import { useEffect, useState } from 'react';
import { Alert, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface Entry { id: string; action: string; actorType: string; entityType: string; entityId: string; occurredAt: string }

export default function AuditPage() {
  const { me } = useAuth();
  // Stored in UTC, shown in the organization's configured timezone.
  const timeZone = me?.organizations.find((o) => o.id === me.activeOrganizationId)?.timezone;
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Page<Entry>>('/audit-logs?limit=100').then((p) => setRows(p.data)).catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the audit log'));
  }, []);

  return (
    <>
      <PageHeader title="Audit log" description="Every important change, newest first. Records cannot be edited or deleted." />
      {error && <Alert>{error}</Alert>}
      {!rows && !error && <Spinner />}
      {rows && rows.length === 0 && <EmptyState title="Nothing recorded yet" />}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3">When</th>
                <th scope="col" className="px-4 py-3">Action</th>
                <th scope="col" className="px-4 py-3">Actor</th>
                <th scope="col" className="px-4 py-3">Record</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap px-4 py-2 text-slate-600">{new Date(r.occurredAt).toLocaleString('en-IN', { timeZone })}</td>
                  <td className="px-4 py-2 font-mono text-xs">{r.action}</td>
                  <td className="px-4 py-2">{r.actorType.toLowerCase()}</td>
                  <td className="px-4 py-2 text-slate-600">{r.entityType}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
