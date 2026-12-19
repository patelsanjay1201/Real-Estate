'use client';

import { useState } from 'react';
import { Alert, Badge, Button, Field, Input } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AGREEMENT_STATUS, type Booking } from '@/lib/bookings';
import { useOrgTime } from '@/lib/time';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
/** A plain date (YYYY-MM-DD) shown in the Indian style without moving it across timezones. */
const plainDate = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', dateStyle: 'medium' });

/**
 * The agreement for sale on a confirmed booking: sent to the customer, signing recorded, then
 * confirmed by a second person. These steps move the lead to Agreement pending, Agreement
 * completed and, with the payments, to Payment pending and Closed won.
 */
export function AgreementPanel({ booking: b, onChanged }: { booking: Booking; onChanged: () => Promise<void> }) {
  const { can, me } = useAuth();
  const time = useOrgTime();
  const [mode, setMode] = useState<'idle' | 'sign' | 'return'>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = b.agreement;
  const manage = can('agreement:manage');
  const approver = can('booking:approve');
  const recordedByMe = a.signedRecordedBy?.id === me?.membershipId;
  const ids = { date: `agr-date-${b.id}`, ref: `agr-ref-${b.id}`, reason: `agr-reason-${b.id}` };

  async function post(path: string, json: Record<string, unknown> = {}) {
    setBusy(true);
    setError(null);
    try {
      await api(`/bookings/${b.id}/agreement/${path}`, { method: 'POST', json, headers: { 'If-Match': String(b.version) } });
      setMode('idle');
      await onChanged();
    } catch (err) {
      setError(message(err, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={`Agreement for sale, ${b.number}`} className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">Agreement for sale</h3>
        <Badge tone={a.status === 'CONFIRMED' ? 'green' : a.status === 'NOT_SENT' ? 'neutral' : 'amber'}>{AGREEMENT_STATUS[a.status]}</Badge>
      </div>
      <div className="mt-1 space-y-0.5 text-xs text-slate-600">
        {a.status === 'NOT_SENT' && <p>Not sent to the customer yet.</p>}
        {a.sentAt && (
          <p>
            Sent on {time.date(a.sentAt)}
            {a.sentBy && ` by ${a.sentBy.fullName}`}
          </p>
        )}
        {a.signedOn && (
          <p>
            Signed on {plainDate(a.signedOn)}
            {a.registrationRef && `, registration ${a.registrationRef}`}
            {a.signedRecordedBy && ` · recorded by ${a.signedRecordedBy.fullName}`}
            {a.confirmedBy && a.confirmedAt && ` · confirmed by ${a.confirmedBy.fullName} on ${time.date(a.confirmedAt)}`}
          </p>
        )}
        {a.status === 'SIGNED' && <p>Waiting for someone with approval rights, other than the person who recorded it, to confirm.</p>}
        {a.status === 'SENT' && a.returnReason && <p>Signing sent back: {a.returnReason}</p>}
      </div>
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
      {b.status === 'CONFIRMED' && mode === 'idle' && (
        <div className="mt-2 flex flex-wrap gap-2">
          {a.status === 'NOT_SENT' && manage && (
            <Button disabled={busy} onClick={() => void post('sent')}>
              Mark as sent to the customer
            </Button>
          )}
          {a.status === 'SENT' && manage && <Button onClick={() => setMode('sign')}>Record signing</Button>}
          {a.status === 'SIGNED' && approver && !recordedByMe && (
            <>
              <Button disabled={busy} onClick={() => void post('confirm')}>
                Confirm signed agreement
              </Button>
              <Button variant="secondary" onClick={() => setMode('return')}>
                Send back
              </Button>
            </>
          )}
        </div>
      )}
      {mode === 'sign' && (
        <form
          className="mt-3 grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const ref = String(f.get('ref') ?? '').trim();
            void post('signed', { signedOn: String(f.get('signedOn')), ...(ref ? { registrationRef: ref } : {}) });
          }}
        >
          <Field label="Signed on" htmlFor={ids.date}>
            <Input id={ids.date} name="signedOn" type="date" required />
          </Field>
          <Field label="Registration or document number (optional)" htmlFor={ids.ref}>
            <Input id={ids.ref} name="ref" maxLength={100} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              Save
            </Button>
            <Button variant="secondary" type="button" onClick={() => setMode('idle')}>
              Back
            </Button>
          </div>
        </form>
      )}
      {mode === 'return' && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void post('return', { reason: String(new FormData(e.currentTarget).get('reason') ?? '').trim() });
          }}
        >
          <Field label="What needs fixing?" htmlFor={ids.reason}>
            <Input id={ids.reason} name="reason" required minLength={3} maxLength={500} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              Send back
            </Button>
            <Button variant="secondary" type="button" onClick={() => setMode('idle')}>
              Back
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
