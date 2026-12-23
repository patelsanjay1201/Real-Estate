'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { TicketActions } from '@/components/tickets/ticket-actions';
import { TicketDetails } from '@/components/tickets/ticket-details';
import { FileLinks } from '@/components/tickets/files';
import { Alert, Badge, Card, Spinner } from '@/components/ui';
import { api, ApiError, downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  type MessageKind,
  priorityTone,
  TICKET_CATEGORY,
  TICKET_PRIORITY,
  TICKET_STATUS,
  type TicketDetail,
  type TicketMessage,
  type TicketOptions,
  ticketTone,
} from '@/lib/tickets';
import { useOrgTime } from '@/lib/time';

export default function TicketPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useAuth();
  const manage = can('ticket:manage');
  const [t, setT] = useState<TicketDetail | null>(null);
  const [options, setOptions] = useState<TicketOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    try {
      setT((await api<{ data: TicketDetail }>(`/tickets/${id}`)).data);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.problem.status === 404) setNotFound(true);
      else setError(e instanceof ApiError ? e.message : 'Could not load the ticket');
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  useEffect(() => {
    if (!manage) return;
    api<{ data: TicketOptions }>('/tickets/options')
      .then((r) => setOptions(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load who can take tickets'));
  }, [manage]);

  if (notFound) return <Alert>This ticket does not exist, or you cannot see it.</Alert>;
  if (!t)
    return error ? (
      <Alert>{error}</Alert>
    ) : (
      <div className="flex justify-center p-8">
        <Spinner />
      </div>
    );

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-2 text-sm text-slate-500">
        <Link href="/tickets" className="hover:underline">
          Support tickets
        </Link>{' '}
        / <span className="text-slate-700">{t.number}</span>
      </nav>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words text-xl font-semibold text-slate-900">{t.subject}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {t.number} · {TICKET_CATEGORY[t.category]} ·{' '}
            {t.raisedBy.kind === 'CUSTOMER' ? 'raised by the customer' : `raised by ${t.raisedBy.fullName}`}
            {t.reopenCount > 0 && ` · reopened ${t.reopenCount === 1 ? 'once' : `${t.reopenCount} times`}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {t.needsReply && <Badge tone="amber">Needs a reply</Badge>}
          <Badge tone={priorityTone(t.priority)}>{TICKET_PRIORITY[t.priority]}</Badge>
          <Badge tone={ticketTone(t.status)}>{TICKET_STATUS[t.status]}</Badge>
        </div>
      </div>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="min-w-0 space-y-4">
          {!t.customerInPortal && t.status !== 'CLOSED' && (
            <Alert tone="warning">
              This customer has no active portal access, so they cannot read your replies and get no email about them. Call them, or give them
              access from their lead.
            </Alert>
          )}
          <Card>
            <h2 className="mb-3 font-semibold text-slate-900">Conversation</h2>
            <ol className="space-y-3">
              {t.messages.map((m) => (
                <Message key={m.id} m={m} customer={t.customer.name} />
              ))}
            </ol>
          </Card>
          <TicketActions ticket={t} files={options?.files ?? null} onChanged={load} />
        </div>
        <TicketDetails key={t.version} ticket={t} options={options} onChanged={load} />
      </div>
    </>
  );
}

const KIND: Record<MessageKind, string | null> = {
  REPLY: null,
  NOTE: 'Internal note, not shown to the customer',
  RESOLUTION: 'Resolved',
  REOPEN: 'Reopened',
  CLOSURE: 'Closed',
};

function Message({ m, customer }: { m: TicketMessage; customer: string }) {
  const time = useOrgTime();
  const look =
    m.kind === 'NOTE'
      ? 'border-amber-200 bg-amber-50'
      : m.author === 'CUSTOMER'
        ? 'mr-6 border-slate-200 bg-slate-50'
        : 'ml-6 border-slate-200 bg-white';
  return (
    <li className={`rounded-md border p-3 ${look}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-slate-500">
        <span>
          <span className="font-medium text-slate-800">
            {m.author === 'CUSTOMER' ? customer : m.author === 'SYSTEM' ? 'Automatic' : (m.by ?? 'Staff')}
          </span>
          {m.author === 'CUSTOMER' && ' (customer)'}
          {KIND[m.kind] && ` · ${KIND[m.kind]}`}
        </span>
        <span>
          {time.dateTime(m.createdAt)}
          {m.customerNotifiedAt && ' · customer emailed'}
        </span>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">{m.body}</p>
      <FileLinks files={m.files} download={downloadFile} />
    </li>
  );
}
