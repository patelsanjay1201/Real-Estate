'use client';

import { useState } from 'react';
import { Alert, Button, Card, Field } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { fileProblem, type FileOptions, type Ticket, ticketForm, type TicketDetail } from '@/lib/tickets';
import { TextArea } from './fields';
import { FilesField } from './files';

type Mode = 'reply' | 'note' | 'resolve' | 'reopen' | 'close';

const TEXT: Record<Mode, { tab: string; label: string; hint: string; submit: string; done: string }> = {
  reply: { tab: 'Reply', label: 'Reply to the customer', hint: 'The customer reads this in their portal.', submit: 'Send reply', done: 'Reply added.' },
  note: { tab: 'Internal note', label: 'Internal note', hint: 'Only your team sees this.', submit: 'Add note', done: 'Note added.' },
  resolve: {
    tab: 'Resolve',
    label: 'What was done?',
    hint: 'The customer reads this, and can reopen the ticket for 7 days by replying.',
    submit: 'Mark as resolved',
    done: 'Ticket resolved.',
  },
  reopen: {
    tab: 'Reopen',
    label: 'Why is it open again?',
    hint: 'The customer reads this. The time to resolve starts again.',
    submit: 'Reopen ticket',
    done: 'Ticket reopened.',
  },
  close: {
    tab: 'Close without solving',
    label: 'Why is it closed?',
    hint: 'For duplicates and mistakes. The customer reads this, and a closed ticket cannot be reopened.',
    submit: 'Close ticket',
    done: 'Ticket closed.',
  },
};

/** Answering a ticket and moving it along. */
export function TicketActions({ ticket: t, files, onChanged }: { ticket: TicketDetail; files: FileOptions | null; onChanged: () => Promise<void> }) {
  const [chosen, setChosen] = useState<Mode>('reply');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const can: Record<Mode, boolean> = {
    reply: t.allowed.reply,
    note: t.allowed.reply,
    resolve: t.allowed.resolve,
    reopen: t.allowed.reopen,
    close: t.allowed.close,
  };
  const modes = (Object.keys(TEXT) as Mode[]).filter((m) => can[m]);
  const mode = can[chosen] ? chosen : modes[0];
  const active = t.status !== 'RESOLVED' && t.status !== 'CLOSED';

  async function run(call: () => Promise<{ data: Ticket }>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await call();
      await onChanged();
      setNotice(done);
      return true;
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.code === 'STALE_VERSION'
          ? 'This ticket changed while you were writing. The latest is shown now: check it and try again.'
          : err instanceof ApiError
            ? err.message
            : 'Could not save',
      );
      if (err instanceof ApiError && err.problem.code === 'STALE_VERSION') await onChanged();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const body = ticketForm(form);
    const problem = files && fileProblem(body, files);
    if (problem) {
      setError(problem);
      return;
    }
    if (mode === 'note') body.set('internal', 'true');
    const ok = await run(
      () =>
        mode === 'reply' || mode === 'note'
          ? api(`/tickets/${t.id}/messages`, { method: 'POST', body })
          : api(`/tickets/${t.id}/${mode}`, {
              method: 'POST',
              json: { message: body.get('message') },
              headers: { 'If-Match': String(t.version) },
            }),
      TEXT[mode].done,
    );
    if (ok) {
      form.reset();
      setChosen('reply');
    }
  }

  const setStatus = (status: 'IN_PROGRESS' | 'WAITING_ON_CUSTOMER') =>
    run(
      () => api(`/tickets/${t.id}/status`, { method: 'POST', json: { status }, headers: { 'If-Match': String(t.version) } }),
      status === 'IN_PROGRESS' ? 'Back in progress.' : 'Waiting on the customer. The deadline is paused until they reply.',
    );

  if (!modes.length) return null;
  const text = TEXT[mode];
  return (
    <Card>
      {(error || notice) && (
        <div className="mb-3">
          <Alert tone={error ? 'error' : 'success'}>{error ?? notice}</Alert>
        </div>
      )}
      <div role="group" aria-label="What to do" className="mb-3 flex flex-wrap gap-2">
        {modes.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => setChosen(m)}
            className={`rounded-full border px-3 py-1 text-sm ${mode === m ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
          >
            {TEXT[m].tab}
          </button>
        ))}
      </div>
      <form onSubmit={submit} className="space-y-3">
        <Field label={text.label} htmlFor="ta-message" hint={text.hint}>
          <TextArea id="ta-message" name="message" required minLength={mode === 'reply' || mode === 'note' ? 1 : 3} maxLength={5000} />
        </Field>
        {(mode === 'reply' || mode === 'note') && <FilesField id="ta-files" options={files} />}
        {mode === 'reply' && active && (
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" name="waitForCustomer" value="true" /> We now wait for the customer (pauses the deadline)
          </label>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant={mode === 'close' ? 'danger' : 'primary'} busy={busy}>
            {text.submit}
          </Button>
          {t.allowed.changeStatus && t.status === 'WAITING_ON_CUSTOMER' && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void setStatus('IN_PROGRESS')}>
              Stop waiting for the customer
            </Button>
          )}
          {t.allowed.changeStatus && t.status === 'OPEN' && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void setStatus('IN_PROGRESS')}>
              Start working on it
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}
