'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { LeadDetail } from '@/lib/leads';
import { type Ticket, TICKET_CATEGORY, TICKET_STATUS, ticketTone } from '@/lib/tickets';
import { useOrgTime } from '@/lib/time';
import { RaiseTicket } from './raise-ticket';

/** A customer's support tickets on their lead, with a way to raise one for them. Also for closed leads: support comes after the sale. */
export function LeadTickets({ lead }: { lead: LeadDetail }) {
  const { can } = useAuth();
  const time = useOrgTime();
  const router = useRouter();
  const [rows, setRows] = useState<Ticket[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [raising, setRaising] = useState(false);
  const canRaise = can('ticket:manage') && !lead.mergedIntoId;

  const load = useCallback(
    async (after?: string) => {
      try {
        const r = await api<Page<Ticket>>(`/tickets?leadId=${lead.id}&limit=10${after ? `&cursor=${after}` : ''}`);
        setRows((prev) => (after ? [...(prev ?? []), ...r.data] : r.data));
        setCursor(r.page.hasMore ? r.page.nextCursor : null);
        setError(null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load support tickets');
      }
    },
    [lead.id],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">Support tickets</h2>
        {canRaise && (
          <Button variant="secondary" onClick={() => setRaising((v) => !v)}>
            {raising ? 'Close' : 'Raise ticket'}
          </Button>
        )}
      </div>
      {raising && <RaiseTicket leadId={lead.id} onRaised={(t) => router.push(`/tickets/${t.id}`)} />}
      {error && <Alert>{error}</Alert>}
      {!rows && !error ? (
        <Spinner />
      ) : rows?.length === 0 ? (
        <p className="text-sm text-slate-500">No support tickets for this customer.</p>
      ) : (
        <ul className="space-y-2">
          {rows?.map((t) => (
            <li key={t.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-slate-200 p-3 text-sm">
              <div className="min-w-0">
                <Link href={`/tickets/${t.id}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">
                  {t.number} · {t.subject}
                </Link>
                <div className="text-xs text-slate-500">
                  {TICKET_CATEGORY[t.category]} · {time.date(t.createdAt)} · {t.assignee?.fullName ?? 'Unassigned'}
                </div>
              </div>
              <Badge tone={ticketTone(t.status)}>{TICKET_STATUS[t.status]}</Badge>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button variant="secondary" className="mt-3" onClick={() => void load(cursor)}>
          Show more
        </Button>
      )}
    </Card>
  );
}
