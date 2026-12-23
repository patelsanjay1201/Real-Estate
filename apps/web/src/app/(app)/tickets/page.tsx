'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { CategorySelect, PrioritySelect } from '@/components/tickets/fields';
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  priorityTone,
  type Ticket,
  TICKET_CATEGORY,
  TICKET_PRIORITY,
  TICKET_STATUS,
  ticketTone,
  type TicketStatus,
  type TicketView,
} from '@/lib/tickets';
import { useOrgTime } from '@/lib/time';

const VIEWS: [TicketView | 'all', string][] = [
  ['open', 'Open'],
  ['mine', 'Mine'],
  ['unassigned', 'Unassigned'],
  ['overdue', 'Overdue'],
  ['all', 'All'],
];

/** The next deadline that still matters, or null once the ticket is finished or paused. */
function nextDue(t: Ticket): { text: string; at: string; late: boolean } | null {
  if (t.status === 'RESOLVED' || t.status === 'CLOSED') return null;
  if (t.firstResponseDueAt && !t.firstRespondedAt && t.raisedBy.kind === 'CUSTOMER')
    return { text: 'First answer', at: t.firstResponseDueAt, late: t.responseOverdue };
  if (t.waitingSince || !t.resolveDueAt) return null;
  return { text: 'Resolve', at: t.resolveDueAt, late: t.resolveOverdue };
}

export default function TicketsPage() {
  const { can } = useAuth();
  const time = useOrgTime();
  const [rows, setRows] = useState<Ticket[]>([]);
  const [counts, setCounts] = useState<Record<TicketView, number> | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<TicketView | 'all'>('open');
  const [filters, setFilters] = useState({ q: '', status: '', priority: '', category: '' });
  const set = (k: keyof typeof filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setFilters((f) => ({ ...f, [k]: e.target.value }));

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '25' });
        if (view !== 'all') params.set('view', view);
        for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
        if (after) params.set('cursor', after);
        const [page, summary] = await Promise.all([
          api<Page<Ticket>>(`/tickets?${params}`),
          after ? null : api<{ data: Record<TicketView, number> }>('/tickets/summary'),
        ]);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.hasMore ? page.page.nextCursor : null);
        if (summary) setCounts(summary.data);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load tickets');
      } finally {
        setLoading(false);
      }
    },
    [view, filters],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  const filtered = Object.values(filters).some(Boolean);
  return (
    <>
      <PageHeader
        title="Support tickets"
        description="Requests from customers, and what is still to be answered. Raise one for a customer from their lead."
        actions={
          can('ticket:configure') && (
            <Link
              href="/tickets/settings"
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 hover:bg-slate-50"
            >
              Settings
            </Link>
          )
        }
      />
      <div role="group" aria-label="Which tickets" className="mb-4 flex flex-wrap gap-2">
        {VIEWS.map(([key, text]) => (
          <button
            key={key}
            type="button"
            aria-pressed={view === key}
            onClick={() => setView(key)}
            className={`rounded-full border px-3 py-1 text-sm ${view === key ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
          >
            {text}
            {key !== 'all' && counts && ` (${counts[key]})`}
          </button>
        ))}
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Search" htmlFor="tk-q">
          <Input id="tk-q" type="search" value={filters.q} onChange={set('q')} placeholder="Number, subject or customer" maxLength={100} />
        </Field>
        <Field label="Status" htmlFor="tk-status">
          <Select id="tk-status" value={filters.status} onChange={set('status')}>
            <option value="">Any</option>
            {(Object.keys(TICKET_STATUS) as TicketStatus[]).map((s) => (
              <option key={s} value={s}>
                {TICKET_STATUS[s]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Priority" htmlFor="tk-priority">
          <PrioritySelect id="tk-priority" empty="Any" value={filters.priority} onChange={set('priority')} />
        </Field>
        <Field label="Category" htmlFor="tk-category">
          <CategorySelect id="tk-category" empty="Any" value={filters.category} onChange={set('category')} />
        </Field>
      </div>
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState title={filtered || view !== 'all' ? 'No tickets here' : 'No tickets yet'}>
          {filtered
            ? 'Try other filters.'
            : 'Customers with portal access raise requests under Help. You can also raise one for a customer from their lead.'}
        </EmptyState>
      ) : (
        rows.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white" aria-busy={loading}>
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <caption className="sr-only">Support tickets</caption>
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                <tr>
                  {['Ticket', 'Customer', 'Priority', 'Status', 'Next deadline', 'Assigned to'].map((h) => (
                    <th key={h} scope="col" className="px-4 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((t) => {
                  const due = nextDue(t);
                  return (
                    <tr key={t.id}>
                      <td className="px-4 py-2">
                        <Link href={`/tickets/${t.id}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">
                          {t.number} · {t.subject}
                        </Link>
                        <div className="text-xs text-slate-500">
                          {TICKET_CATEGORY[t.category]} · {time.date(t.createdAt)}
                        </div>
                      </td>
                      <td className="px-4 py-2">
                        {t.customer.name}
                        {t.booking && <div className="text-xs text-slate-500">{t.booking.number}</div>}
                      </td>
                      <td className="px-4 py-2">
                        <Badge tone={priorityTone(t.priority)}>{TICKET_PRIORITY[t.priority]}</Badge>
                      </td>
                      <td className="px-4 py-2">
                        <Badge tone={ticketTone(t.status)}>{TICKET_STATUS[t.status]}</Badge>
                        {t.needsReply && <div className="mt-1 text-xs font-medium text-amber-800">Needs a reply</div>}
                      </td>
                      <td className={`px-4 py-2 ${due?.late ? 'font-medium text-red-700' : 'text-slate-600'}`}>
                        {due ? (
                          <>
                            {due.text}: {time.dateTime(due.at)}
                            {due.late && <div className="text-xs">Overdue</div>}
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-4 py-2">{t.assignee?.fullName ?? <span className="text-slate-500">Unassigned</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}
      {cursor && (
        <Button variant="secondary" className="mt-3" busy={loading} onClick={() => void load(cursor)}>
          Show more
        </Button>
      )}
    </>
  );
}
