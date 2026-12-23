'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { Budget } from '@/lib/budgets';
import { formatMoney } from '@/lib/money';
import { useOrgTime } from '@/lib/time';

/** Budget requests this member may decide now: within their role's limit and not their own (ADR 0036). */
export default function BudgetApprovalsPage() {
  const { dateTime } = useOrgTime();
  const [rows, setRows] = useState<Budget[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await api<{ data: Budget[] }>('/budgets/waiting')).data);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the requests');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <>
      <PageHeader title="Budget approvals" description="Campaign budget requests waiting for your decision, within your role's approval limit." />
      {error && <Alert>{error}</Alert>}
      {!rows ? (
        !error && (
          <div className="flex justify-center p-8">
            <Spinner />
          </div>
        )
      ) : rows.length === 0 ? (
        <EmptyState title="Nothing waiting for you">Requests above your limit go to someone whose limit covers them.</EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100 text-sm">
            {rows.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <Link href={`/campaigns/${b.campaign.id}#budget`} className="font-medium underline">
                    {b.campaign.name}
                  </Link>{' '}
                  <span className="text-slate-500">
                    {b.campaign.code} · {b.campaign.company.name}
                  </span>
                  <p className="text-slate-700">
                    {formatMoney(b.requestedTotalMinor, b.currency)} total
                    {b.type === 'DAILY' && ` (${formatMoney(b.requestedDailyMinor, b.currency)} a day)`}, {b.startDate} to {b.endDate}
                  </p>
                  <p className="text-xs text-slate-500">
                    Asked by {b.requestedBy?.fullName ?? '—'} on {dateTime(b.requestedAt)}
                    {b.requestNote && ` · “${b.requestNote}”`}
                  </p>
                </div>
                <Link href={`/campaigns/${b.campaign.id}#budget`} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50">
                  Review
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
