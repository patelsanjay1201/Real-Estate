'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { Booking } from '@/lib/bookings';
import { fileProblem, type Ticket, ticketForm, type TicketOptions } from '@/lib/tickets';
import { AssigneeSelect, CategorySelect, PrioritySelect, TextArea } from './fields';
import { FilesField } from './files';

/** Staff raise a ticket for the customer of a lead. The customer sees it too. */
export function RaiseTicket({ leadId, onRaised }: { leadId: string; onRaised: (t: Ticket) => void }) {
  const { can } = useAuth();
  const [options, setOptions] = useState<TicketOptions | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seesBookings = can('booking:read');

  useEffect(() => {
    Promise.all([
      api<{ data: TicketOptions }>('/tickets/options'),
      seesBookings ? api<{ data: Booking[] }>(`/leads/${leadId}/bookings`) : { data: [] },
    ])
      .then(([o, b]) => {
        setOptions(o.data);
        setBookings(b.data);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the form'));
  }, [leadId, seesBookings]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!options) return;
    const body = ticketForm(e.currentTarget);
    const problem = fileProblem(body, options.files);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      onRaised((await api<{ data: Ticket }>(`/leads/${leadId}/tickets`, { method: 'POST', body })).data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not raise the ticket');
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mb-3 space-y-3 rounded-md border border-slate-200 p-3">
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">The customer sees this ticket in their portal, so write it for them.</p>
      <Field label="Subject" htmlFor="rt-subject">
        <Input id="rt-subject" name="subject" required minLength={3} maxLength={150} />
      </Field>
      <Field label="What is needed?" htmlFor="rt-message">
        <TextArea id="rt-message" name="message" required minLength={3} maxLength={5000} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Category" htmlFor="rt-category">
          <CategorySelect id="rt-category" name="category" required empty="Choose" defaultValue="" />
        </Field>
        <Field label="Priority" htmlFor="rt-priority">
          <PrioritySelect id="rt-priority" name="priority" defaultValue="NORMAL" />
        </Field>
        <Field label="Assign to" htmlFor="rt-assignee">
          <AssigneeSelect id="rt-assignee" name="assigneeId" people={options?.assignees ?? []} empty="Decided by the category" />
        </Field>
        {bookings.length > 0 && (
          <Field label="Booking (optional)" htmlFor="rt-booking">
            <Select id="rt-booking" name="bookingId">
              <option value="">Not about one booking</option>
              {bookings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.number} · {b.project.name}, unit {b.unit.unitNumber}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <FilesField id="rt-files" options={options?.files ?? null} />
      <Button type="submit" busy={busy} disabled={!options}>
        Raise ticket
      </Button>
    </form>
  );
}
