'use client';

import Link from 'next/link';
import { AgreementPanel } from '@/components/bookings/agreement';
import { BookingOnboarding } from '@/components/onboarding/checklist';
import { BookingPayments } from '@/components/payments/booking-payments';
import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Booking, BOOKING_STATUS, bookingTone, unitLabel } from '@/lib/bookings';
import type { Unit } from '@/lib/inventory';
import type { LeadDetail } from '@/lib/leads';
import { formatMoney, toMinor } from '@/lib/money';
import { useOrgTime } from '@/lib/time';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Bookings for one lead: request one for an available unit, then approve, reject, withdraw or cancel it. */
export function LeadBookings({ lead, open, onChanged }: { lead: LeadDetail; open: boolean; onChanged: () => Promise<void> }) {
  const { can } = useAuth();
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ data: Booking[] }>(`/leads/${lead.id}/bookings`);
      setBookings(r.data);
      setError(null);
    } catch (e) {
      setError(message(e, 'Could not load bookings'));
    }
    // Refetch when the lead changes (stage, owner, merges).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead.id, lead.version]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const changed = async () => {
    setAdding(false);
    await load();
    await onChanged();
  };

  return (
    <Card>
      <section id="bookings" aria-labelledby="bookings-heading" className="scroll-mt-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="bookings-heading" className="font-semibold text-slate-900">
            Bookings
          </h2>
          {open && can('booking:create') && can('unit:read') && (
            <Button variant="secondary" onClick={() => setAdding((v) => !v)}>
              {adding ? 'Close' : 'Book a unit'}
            </Button>
          )}
        </div>
        {adding && <RequestForm lead={lead} onDone={changed} />}
        {error && <Alert>{error}</Alert>}
        {!bookings && !error ? (
          <Spinner />
        ) : bookings && bookings.length === 0 ? (
          <p className="text-sm text-slate-500">No bookings yet.</p>
        ) : (
          <ul className="space-y-3">
            {bookings?.map((b) => (
              <BookingItem key={b.id} booking={b} onChanged={changed} withOnboarding />
            ))}
          </ul>
        )}
      </section>
    </Card>
  );
}

function RequestForm({ lead, onDone }: { lead: LeadDetail; onDone: () => Promise<void> }) {
  const projects = useProjects();
  const [projectId, setProjectId] = useState(lead.project?.id ?? '');
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [unitId, setUnitId] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api<{ data: { currency: string } }>('/organization')
      .then((r) => setCurrency(r.data.currency))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let live = true;
    // Only units that can be booked now: available, with an approved price.
    api<Page<Unit>>(`/units?projectId=${projectId}&status=AVAILABLE&limit=200`)
      .then((r) => {
        if (!live) return;
        setUnits(r.data.filter((u) => u.listPriceMinor));
        setUnitId('');
      })
      .catch((e) => live && setError(message(e, 'Could not load units')));
    return () => {
      live = false;
    };
  }, [projectId]);

  const unit = units?.find((u) => u.id === unitId);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const agreed = toMinor(String(f.get('agreed') ?? ''));
    if (!agreed) {
      setError('Enter the agreed price, for example 75,00,000');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${lead.id}/bookings`, {
        method: 'POST',
        json: { unitId, agreedPriceMinor: agreed, notes: ((f.get('notes') as string) || '').trim() || undefined },
      });
      await onDone();
    } catch (err) {
      setError(message(err, 'Could not request the booking'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mb-4 space-y-3 rounded-md border border-slate-200 p-3">
      <p className="text-xs text-slate-600">
        The unit is reserved for this customer while someone else with approval rights reviews the booking.
      </p>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Project" htmlFor="bk-project">
          <Select
            id="bk-project"
            required
            value={projectId}
            onChange={(e) => {
              // Choosing the same project again must not clear the list: the loader runs only on a change (F-28).
              const next = e.target.value;
              if (next === projectId) return;
              setUnits(null);
              setUnitId('');
              setProjectId(next);
            }}
          >
            <option value="" disabled>
              Choose a project
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Unit" htmlFor="bk-unit" hint={units && units.length === 0 ? 'No available units with an approved price.' : undefined}>
          <Select id="bk-unit" required value={unitId} onChange={(e) => setUnitId(e.target.value)} disabled={!units?.length}>
            <option value="" disabled>
              {projectId ? (units ? 'Choose a unit' : 'Loading units…') : 'Choose a project first'}
            </option>
            {units?.map((u) => (
              <option key={u.id} value={u.id}>
                {u.unitNumber}
                {u.floor != null ? `, floor ${u.floor}` : ''} · {formatMoney(u.listPriceMinor, currency)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={`Agreed price (${currency})`}
          htmlFor="bk-agreed"
          hint={unit ? `List price ${formatMoney(unit.listPriceMinor, currency)}. It cannot be higher.` : undefined}
        >
          <Input id="bk-agreed" name="agreed" inputMode="decimal" required placeholder="75,00,000" />
        </Field>
        <Field label="Notes (optional)" htmlFor="bk-notes">
          <Input id="bk-notes" name="notes" maxLength={1000} />
        </Field>
      </div>
      <Button type="submit" disabled={busy || !unitId}>
        {busy ? 'Sending…' : 'Request booking'}
      </Button>
    </form>
  );
}

type Mode = 'idle' | 'reject' | 'withdraw' | 'cancellation' | 'cancellation/reject';
const REASON: Record<Exclude<Mode, 'idle'>, { label: string; button: string }> = {
  reject: { label: 'Why is it rejected?', button: 'Reject booking' },
  withdraw: { label: 'Why is it withdrawn?', button: 'Withdraw request' },
  cancellation: { label: 'Why should it be cancelled?', button: 'Ask to cancel' },
  'cancellation/reject': { label: 'Why does the booking stand?', button: 'Keep the booking' },
};

export function BookingItem({
  booking: b,
  onChanged,
  showLead,
  withOnboarding,
  withPayments,
}: {
  booking: Booking;
  onChanged: () => Promise<void>;
  showLead?: boolean;
  withOnboarding?: boolean;
  withPayments?: boolean;
}) {
  const { can, me } = useAuth();
  const time = useOrgTime();
  const [mode, setMode] = useState<Mode>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = b.requestedBy?.id === me?.membershipId;
  const approver = can('booking:approve');
  const pending = b.status === 'PENDING_APPROVAL';
  const cancelPending = b.status === 'CONFIRMED' && !!b.cancellation?.pending;
  const cancelMine = b.cancellation?.requestedById === me?.membershipId;

  async function post(path: string, json?: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await api(`/bookings/${b.id}/${path}`, { method: 'POST', json: json ?? {}, headers: { 'If-Match': String(b.version) } });
      setMode('idle');
      await onChanged();
    } catch (err) {
      setError(message(err, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  const discount = BigInt(b.discountMinor) > BigInt(0);

  return (
    <li className="rounded-md border border-slate-200 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-sm font-medium text-slate-900">
            {b.number} ·{' '}
            {showLead && (
              <>
                <Link href={`/leads/${b.lead.id}#bookings`} className="hover:underline">
                  {b.lead.name}
                </Link>{' '}
                ·{' '}
              </>
            )}
            {b.project.name}, {unitLabel(b.unit)}
          </div>
          <div className="text-xs text-slate-600">
            Agreed {formatMoney(b.agreedPriceMinor, b.currency)}
            {discount
              ? ` (list ${formatMoney(b.listPriceMinor, b.currency)}, discount ${formatMoney(b.discountMinor, b.currency)})`
              : ' at list price'}
          </div>
          <div className="text-xs text-slate-500">
            Requested by {b.requestedBy?.fullName ?? 'someone'} on {time.dateTime(b.requestedAt)}
            {b.decidedBy &&
              b.decidedAt &&
              ` · ${b.status === 'REJECTED' ? 'rejected' : 'approved'} by ${b.decidedBy.fullName} on ${time.dateTime(b.decidedAt)}`}
          </div>
        </div>
        <Badge tone={bookingTone(b)}>{cancelPending ? 'Cancellation requested' : BOOKING_STATUS[b.status]}</Badge>
      </div>
      {b.notes && <p className="mt-2 text-sm text-slate-700">{b.notes}</p>}
      {b.rejectionReason && <p className="mt-2 text-sm text-slate-700">Rejected: {b.rejectionReason}</p>}
      {b.withdrawReason && <p className="mt-2 text-sm text-slate-700">Withdrawn: {b.withdrawReason}</p>}
      {b.cancellation && b.status !== 'WITHDRAWN' && (
        <p className="mt-2 text-sm text-slate-700">
          Cancellation {b.cancellation.pending ? 'requested' : b.status === 'CANCELLED' ? 'approved' : 'turned down'}:{' '}
          {b.cancellation.reason}
          {b.cancellation.rejectionReason && ` · kept because: ${b.cancellation.rejectionReason}`}
        </p>
      )}
      {(b.status === 'CONFIRMED' || (b.status === 'CANCELLED' && b.agreement.status !== 'NOT_SENT')) && (
        <AgreementPanel booking={b} onChanged={onChanged} />
      )}
      {withOnboarding && can('onboarding:read') && (b.status === 'CONFIRMED' || b.status === 'CANCELLED') && (
        <BookingOnboarding key={b.version} bookingId={b.id} />
      )}
      {(withOnboarding || withPayments) && can('payment:read') && (b.status === 'CONFIRMED' || b.status === 'CANCELLED') && (
        <BookingPayments key={`pay-${b.version}`} bookingId={b.id} />
      )}
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
      {mode === 'idle' ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {pending && approver && !mine && (
            <>
              <Button disabled={busy} onClick={() => void post('approve')}>
                Approve
              </Button>
              <Button variant="secondary" onClick={() => setMode('reject')}>
                Reject
              </Button>
            </>
          )}
          {pending && mine && (
            <Button variant="secondary" onClick={() => setMode('withdraw')}>
              Withdraw
            </Button>
          )}
          {pending && mine && approver && (
            <span className="self-center text-xs text-slate-500">Someone else must approve your own request.</span>
          )}
          {b.status === 'CONFIRMED' && !cancelPending && can('booking:create') && (
            <Button variant="secondary" onClick={() => setMode('cancellation')}>
              Ask to cancel
            </Button>
          )}
          {cancelPending && approver && !cancelMine && (
            <>
              <Button disabled={busy} onClick={() => void post('cancellation/approve')}>
                Approve cancellation
              </Button>
              <Button variant="secondary" onClick={() => setMode('cancellation/reject')}>
                Keep the booking
              </Button>
            </>
          )}
        </div>
      ) : (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void post(mode, { reason: String(new FormData(e.currentTarget).get('reason') ?? '').trim() });
          }}
        >
          <Field label={REASON[mode].label} htmlFor={`bk-reason-${b.id}`}>
            <Input id={`bk-reason-${b.id}`} name="reason" required minLength={3} maxLength={500} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              {REASON[mode].button}
            </Button>
            <Button variant="secondary" type="button" onClick={() => setMode('idle')}>
              Back
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}
