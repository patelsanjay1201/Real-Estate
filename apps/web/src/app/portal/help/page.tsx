'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { CategorySelect, TextArea } from '@/components/tickets/fields';
import { FilesField } from '@/components/tickets/files';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Select, Spinner } from '@/components/ui';
import { ApiError, Page } from '@/lib/api';
import { portalApi, PortalBooking, PortalMe } from '@/lib/portal';
import {
  fileProblem,
  type FileOptions,
  PORTAL_STATUS,
  type PortalTicket,
  type PortalTicketDetail,
  TICKET_CATEGORY,
  ticketForm,
  ticketTone,
} from '@/lib/tickets';
import { PortalFrame } from '../portal-frame';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

function Requests({ me }: { me: PortalMe }) {
  const [rows, setRows] = useState<PortalTicket[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [raising, setRaising] = useState(false);
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { timeZone: me.organization.timezone, dateStyle: 'medium' });

  const load = useCallback(async (after?: string) => {
    try {
      const r = await portalApi<Page<PortalTicket>>(`/tickets?limit=20${after ? `&cursor=${after}` : ''}`);
      setRows((prev) => (after ? [...(prev ?? []), ...r.data] : r.data));
      setCursor(r.page.hasMore ? r.page.nextCursor : null);
      setError(null);
    } catch (e) {
      setError(message(e, 'Could not load your requests'));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">Help</h1>
        <Button variant={raising ? 'secondary' : 'primary'} onClick={() => setRaising((v) => !v)}>
          {raising ? 'Close' : 'New request'}
        </Button>
      </div>
      {raising && <NewRequest />}
      {error && <Alert>{error}</Alert>}
      {!rows && !error ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : rows?.length === 0 ? (
        <EmptyState title="No requests yet">Ask about payments, documents, construction, possession or anything else.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {rows?.map((t) => (
            <li key={t.id}>
              <Link href={`/portal/help/${t.id}`} className="block rounded-lg border border-slate-200 bg-white p-4 hover:border-slate-400">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="break-words font-medium text-slate-900">{t.subject}</div>
                    <div className="text-sm text-slate-600">
                      {t.number} · {TICKET_CATEGORY[t.category]} · {day(t.createdAt)}
                    </div>
                  </div>
                  <Badge tone={ticketTone(t.status)}>{PORTAL_STATUS[t.status]}</Badge>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button variant="secondary" className="mt-3" onClick={() => void load(cursor)}>
          Show more
        </Button>
      )}
    </>
  );
}

function NewRequest() {
  const router = useRouter();
  const [bookings, setBookings] = useState<PortalBooking[]>([]);
  const [files, setFiles] = useState<FileOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([portalApi<{ data: PortalBooking[] }>('/bookings'), portalApi<{ data: { files: FileOptions } }>('/tickets/options')])
      .then(([b, o]) => {
        setBookings(b.data);
        setFiles(o.data.files);
      })
      .catch((e) => setError(message(e, 'Could not load the form')));
  }, []);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = ticketForm(e.currentTarget);
    const problem = files && fileProblem(body, files);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      const r = await portalApi<{ data: PortalTicketDetail }>('/tickets', { method: 'POST', body });
      router.push(`/portal/help/${r.data.id}`);
    } catch (err) {
      setError(message(err, 'Could not send your request'));
      setBusy(false);
    }
  }

  return (
    <Card className="mb-4">
      <form onSubmit={submit} className="space-y-3">
        <h2 className="font-semibold text-slate-900">New request</h2>
        {error && <Alert>{error}</Alert>}
        <Field label="What is it about?" htmlFor="nr-category">
          <CategorySelect id="nr-category" name="category" required empty="Choose" defaultValue="" />
        </Field>
        {bookings.length > 0 && (
          <Field label="Which booking?" htmlFor="nr-booking">
            <Select id="nr-booking" name="bookingId" key={bookings.length} defaultValue={bookings.length === 1 ? bookings[0].id : ''}>
              <option value="">Not about one booking</option>
              {bookings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.project}, unit {b.unit.number} ({b.number})
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Subject" htmlFor="nr-subject">
          <Input id="nr-subject" name="subject" required minLength={3} maxLength={150} />
        </Field>
        <Field label="Tell us more" htmlFor="nr-message">
          <TextArea id="nr-message" name="message" rows={5} required minLength={3} maxLength={5000} />
        </Field>
        <FilesField id="nr-files" options={files} />
        <Button type="submit" busy={busy}>
          Send request
        </Button>
      </form>
    </Card>
  );
}

export default function PortalHelp() {
  return <PortalFrame>{(me) => <Requests me={me} />}</PortalFrame>;
}
