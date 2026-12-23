'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Alert, Button, Card, Field, Input } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { TICKET_CATEGORY, TICKET_PRIORITY, type Ticket, type TicketOptions } from '@/lib/tickets';
import { useOrgTime } from '@/lib/time';
import { AssigneeSelect, CategorySelect, PrioritySelect } from './fields';
import { Stars } from './stars';

/** Who handles the ticket, its deadlines and the customer. */
export function TicketDetails({ ticket: t, options, onChanged }: { ticket: Ticket; options: TicketOptions | null; onChanged: () => Promise<void> }) {
  const time = useOrgTime();
  const finished = t.status === 'RESOLVED' || t.status === 'CLOSED';
  const facts: [string, React.ReactNode, boolean?][] = [
    ['Raised', time.dateTime(t.createdAt)],
    ...(t.raisedBy.kind === 'CUSTOMER'
      ? ([
          t.firstRespondedAt
            ? ['First answered', `${time.dateTime(t.firstRespondedAt)}${t.responseOverdue ? ' (late)' : ''}`, t.responseOverdue]
            : ['First answer due', t.firstResponseDueAt ? time.dateTime(t.firstResponseDueAt) : 'No deadline', t.responseOverdue],
        ] as [string, string, boolean][])
      : []),
    ...(finished
      ? []
      : ([
          t.waitingSince
            ? ['Resolve by', `Paused since ${time.dateTime(t.waitingSince)}`]
            : ['Resolve by', t.resolveDueAt ? time.dateTime(t.resolveDueAt) : 'No deadline', t.resolveOverdue],
        ] as [string, string, boolean?][])),
    ...(t.resolvedAt
      ? ([['Resolved', `${time.dateTime(t.resolvedAt)}${t.resolvedBy ? ` by ${t.resolvedBy.fullName}` : ''}`]] as [string, string][])
      : []),
    ...(t.closedAt ? ([['Closed', time.dateTime(t.closedAt)]] as [string, string][]) : []),
  ];

  return (
    <div className="space-y-4">
      <Card>
        <h2 className="mb-2 font-semibold text-slate-900">Customer</h2>
        <p className="text-sm">
          <Link href={`/leads/${t.leadId}`} className="font-medium underline">
            {t.customer.name}
          </Link>
        </p>
        <p className="text-sm text-slate-600">{t.customer.phone}</p>
        {t.customer.email && <p className="break-all text-sm text-slate-600">{t.customer.email}</p>}
        {t.booking && (
          <p className="mt-2 text-sm text-slate-600">
            {t.booking.number} · {t.booking.project}, unit {t.booking.unit}
          </p>
        )}
      </Card>
      <Card>
        <h2 className="mb-2 font-semibold text-slate-900">Times</h2>
        <dl className="space-y-2 text-sm">
          {facts.map(([name, value, late]) => (
            <div key={name}>
              <dt className="text-xs text-slate-500">{name}</dt>
              <dd className={late ? 'font-medium text-red-700' : 'text-slate-800'}>
                {value}
                {late && name !== 'First answered' && ' (overdue)'}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
      {t.rating && (
        <Card>
          <h2 className="mb-1 font-semibold text-slate-900">Customer rating</h2>
          <Stars value={t.rating.stars} />
          {t.rating.comment && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{t.rating.comment}</p>}
        </Card>
      )}
      <Card>
        <h2 className="mb-2 font-semibold text-slate-900">Handling</h2>
        {t.allowed.edit && options ? (
          <EditTicket ticket={t} options={options} onChanged={onChanged} />
        ) : (
          <dl className="space-y-2 text-sm">
            {[
              ['Assigned to', t.assignee?.fullName ?? 'Nobody'],
              ['Priority', TICKET_PRIORITY[t.priority]],
              ['Category', TICKET_CATEGORY[t.category]],
            ].map(([name, value]) => (
              <div key={name}>
                <dt className="text-xs text-slate-500">{name}</dt>
                <dd className="text-slate-800">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </Card>
    </div>
  );
}

function EditTicket({ ticket: t, options, onChanged }: { ticket: Ticket; options: TicketOptions; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api(`/tickets/${t.id}`, {
        method: 'PATCH',
        json: { subject: f.get('subject'), category: f.get('category'), priority: f.get('priority'), assigneeId: f.get('assigneeId') || null },
        headers: { 'If-Match': String(t.version) },
      });
      await onChanged();
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this ticket. Reload the page and try again.'
          : err instanceof ApiError
            ? err.message
            : 'Could not save',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      {error && <Alert>{error}</Alert>}
      <Field label="Assigned to" htmlFor="td-assignee">
        <AssigneeSelect
          id="td-assignee"
          name="assigneeId"
          people={options.assignees}
          current={t.assignee}
          empty="Nobody"
          defaultValue={t.assignee?.id ?? ''}
        />
      </Field>
      <Field label="Priority" htmlFor="td-priority" hint="Changing it sets the deadlines again, counted from when it was raised.">
        <PrioritySelect id="td-priority" name="priority" defaultValue={t.priority} />
      </Field>
      <Field label="Category" htmlFor="td-category">
        <CategorySelect id="td-category" name="category" defaultValue={t.category} />
      </Field>
      <Field label="Subject" htmlFor="td-subject" hint="The customer sees it.">
        <Input id="td-subject" name="subject" required minLength={3} maxLength={150} defaultValue={t.subject} />
      </Field>
      <Button type="submit" variant="secondary" busy={busy}>
        Save
      </Button>
    </form>
  );
}
