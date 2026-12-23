'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { TextArea } from '@/components/tickets/fields';
import { FileLinks, FilesField } from '@/components/tickets/files';
import { Stars } from '@/components/tickets/stars';
import { Alert, Badge, Button, Card, Field, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { portalApi, portalDownload, PortalMe } from '@/lib/portal';
import {
  fileProblem,
  type FileOptions,
  type MessageKind,
  PORTAL_STATUS,
  type PortalTicketDetail,
  TICKET_CATEGORY,
  ticketForm,
  ticketTone,
} from '@/lib/tickets';
import { PortalFrame } from '../../portal-frame';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const KIND: Record<MessageKind, string | null> = {
  REPLY: null,
  NOTE: null,
  RESOLUTION: 'Resolved',
  REOPEN: 'Reopened',
  CLOSURE: 'Closed',
};

function Request({ id, me }: { id: string; me: PortalMe }) {
  const [t, setT] = useState<PortalTicketDetail | null>(null);
  const [files, setFiles] = useState<FileOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([
      portalApi<{ data: PortalTicketDetail }>(`/tickets/${id}`),
      portalApi<{ data: { files: FileOptions } }>('/tickets/options'),
    ])
      .then(([r, o]) => {
        setT(r.data);
        setFiles(o.data.files);
      })
      .catch((e) => setError(message(e, 'Could not load this request')));
  }, [id]);

  if (error) return <Alert>{error}</Alert>;
  if (!t)
    return (
      <div className="flex justify-center p-10">
        <Spinner />
      </div>
    );
  const tz = me.organization.timezone;
  const time = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' });

  return (
    <div className="space-y-4">
      <div>
        <Link href="/portal/help" className="text-sm text-slate-600 underline">
          All requests
        </Link>
        <h1 className="mt-2 break-words text-xl font-semibold text-slate-900">{t.subject}</h1>
        <p className="text-sm text-slate-600">
          {t.number} · {TICKET_CATEGORY[t.category]}
          {t.booking && ` · ${t.booking.project}, unit ${t.booking.unit}`}
        </p>
        <div className="mt-2">
          <Badge tone={ticketTone(t.status)}>{PORTAL_STATUS[t.status]}</Badge>
        </div>
      </div>
      <ol className="space-y-3" aria-label="Messages">
        {t.messages.map((m) => (
          <li
            key={m.id}
            className={`rounded-lg border border-slate-200 p-3 ${m.mine ? 'ml-6 bg-slate-100' : 'mr-6 bg-white'}`}
          >
            <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-500">
              <span className="font-medium text-slate-800">
                {m.mine ? 'You' : me.organization.name}
                {KIND[m.kind] && ` · ${KIND[m.kind]}`}
              </span>
              <span>{time(m.createdAt)}</span>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">{m.body}</p>
            <FileLinks files={m.files} download={(path, name) => portalDownload(path, name)} />
          </li>
        ))}
      </ol>
      {t.allowed.rate && <Rate ticket={t} onDone={setT} />}
      {t.rating && (
        <Card>
          <h2 className="mb-1 font-semibold text-slate-900">Your rating</h2>
          <Stars value={t.rating.stars} />
          {t.rating.comment && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{t.rating.comment}</p>}
        </Card>
      )}
      {t.allowed.reply ? (
        <Reply key={t.messages.length} ticket={t} files={files} until={t.reopenUntil && time(t.reopenUntil)} onDone={setT} />
      ) : (
        <Alert tone="info">
          This request is closed.{' '}
          <Link href="/portal/help" className="font-medium underline">
            Raise a new one
          </Link>{' '}
          if there is more to do.
        </Alert>
      )}
    </div>
  );
}

function Reply({
  ticket,
  files,
  until,
  onDone,
}: {
  ticket: PortalTicketDetail;
  files: FileOptions | null;
  until: string | null;
  onDone: (t: PortalTicketDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = ticketForm(e.currentTarget);
    const problem = files && fileProblem(body, files);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      onDone((await portalApi<{ data: PortalTicketDetail }>(`/tickets/${ticket.id}/messages`, { method: 'POST', body })).data);
    } catch (err) {
      setError(message(err, 'Could not send your message'));
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-3">
        {error && <Alert>{error}</Alert>}
        <Field
          label={until ? 'Not solved? Tell us what is still wrong' : 'Add a message'}
          htmlFor="rp-message"
          hint={until ? `Your message opens this request again. You can do this until ${until}.` : undefined}
        >
          <TextArea id="rp-message" name="message" required maxLength={5000} />
        </Field>
        <FilesField id="rp-files" options={files} />
        <Button type="submit" variant={until ? 'secondary' : 'primary'} busy={busy}>
          {until ? 'Open it again' : 'Send'}
        </Button>
      </form>
    </Card>
  );
}

function Rate({ ticket, onDone }: { ticket: PortalTicketDetail; onDone: (t: PortalTicketDetail) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const json = { rating: Number(f.get('rating')), comment: f.get('comment') || undefined };
      onDone((await portalApi<{ data: PortalTicketDetail }>(`/tickets/${ticket.id}/rating`, { method: 'POST', json })).data);
    } catch (err) {
      setError(message(err, 'Could not save your rating'));
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-3">
        {error && <Alert>{error}</Alert>}
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-slate-700">How did we do?</legend>
          <div className="flex flex-wrap gap-2">
            {[1, 2, 3, 4, 5].map((n) => (
              <label
                key={n}
                className="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 px-3 py-2 text-sm has-[:checked]:border-slate-900 has-[:checked]:bg-slate-100"
              >
                <input type="radio" name="rating" value={n} required />
                {n}
                <span className="sr-only"> out of 5</span>
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">1 is poor, 5 is excellent.</p>
        </fieldset>
        <Field label="Comment (optional)" htmlFor="rate-comment">
          <TextArea id="rate-comment" name="comment" rows={2} maxLength={1000} />
        </Field>
        <Button type="submit" busy={busy}>
          Send rating
        </Button>
      </form>
    </Card>
  );
}

export default function PortalRequest() {
  const { id } = useParams<{ id: string }>();
  return <PortalFrame>{(me) => <Request id={id} me={me} />}</PortalFrame>;
}
