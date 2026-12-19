'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney, toMinor } from '@/lib/money';
import {
  BookingMoney,
  INSTALLMENT_STATE,
  installmentTone,
  METHOD,
  Payment,
  PAYMENT_STATUS,
  PaymentMethod,
  paymentTone,
  PLAN_STATUS,
  Refund,
  REFUND_STATUS,
  refundTone,
  toMajorInput,
} from '@/lib/payments';
import { useOrgTime } from '@/lib/time';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** A calendar date such as a due date, shown as typed (no timezone shift). */
export const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', dateStyle: 'medium' });

/** Today in the organization's timezone, as YYYY-MM-DD. */
const todayIn = (timeZone?: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

async function send(path: string, version: number | undefined, json: Record<string, unknown> = {}, method = 'POST') {
  return api(path, { method, json, headers: version === undefined ? undefined : { 'If-Match': String(version) } });
}

/** Money for one confirmed or cancelled booking: the payment plan, payments received and refunds. */
export function BookingPayments({ bookingId }: { bookingId: string }) {
  const [data, setData] = useState<BookingMoney | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData((await api<{ data: BookingMoney }>(`/bookings/${bookingId}/payments`)).data);
      setError(null);
    } catch (e) {
      setError(message(e, 'Could not load payments'));
    }
  }, [bookingId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Spinner small />;
  const c = data.booking.currency;
  const t = data.totals;
  return (
    <section aria-label={`Payments for ${data.booking.number}`} className="mt-3 rounded-md bg-slate-50 p-3">
      <h3 className="text-sm font-semibold text-slate-900">Payments</h3>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
        <Total label="Agreed price" value={formatMoney(t.agreedMinor, c)} />
        <Total label="Received (confirmed)" value={formatMoney(t.confirmedMinor, c)} />
        <Total label="Outstanding" value={formatMoney(t.outstandingMinor, c)} />
        <Total label="Overdue" value={formatMoney(t.overdueMinor, c)} warn={BigInt(t.overdueMinor) > BigInt(0)} />
        {BigInt(t.awaitingConfirmationMinor) > BigInt(0) && (
          <Total label="Waiting for confirmation" value={formatMoney(t.awaitingConfirmationMinor, c)} />
        )}
        {(BigInt(t.refundedMinor) > BigInt(0) || BigInt(t.refundPendingMinor) > BigInt(0)) && (
          <>
            <Total label="Refunded" value={formatMoney(t.refundedMinor, c)} />
            <Total label="Refunds in progress" value={formatMoney(t.refundPendingMinor, c)} />
          </>
        )}
      </dl>
      <Plan data={data} onChanged={load} />
      <Payments data={data} onChanged={load} />
      <Refunds data={data} onChanged={load} />
    </section>
  );
}

function Total({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className={`font-medium ${warn ? 'text-red-700' : 'text-slate-900'}`}>{value}</dd>
    </div>
  );
}

// ─── Plan ────────────────────────────────────────────────────────────────────

function Plan({ data, onChanged }: { data: BookingMoney; onChanged: () => Promise<void> }) {
  const { can, me } = useAuth();
  const time = useOrgTime();
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = data.plan;
  const c = data.booking.currency;
  const confirmed = data.booking.status === 'CONFIRMED';
  const recorder = can('payment:record') && confirmed;
  const approver = can('payment:approve');

  async function act(path: string, json?: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await send(`/bookings/${data.booking.id}/payment-plan/${path}`, p?.version, json);
      setRejecting(false);
      await onChanged();
    } catch (e) {
      setError(message(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <PlanEditor
        data={data}
        onDone={async () => {
          setEditing(false);
          await onChanged();
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">Payment plan</h4>
        {p && (
          <Badge tone={p.status === 'APPROVED' ? 'green' : p.status === 'PENDING_APPROVAL' ? 'amber' : 'neutral'}>
            {PLAN_STATUS[p.status]}
          </Badge>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {!p ? (
        <div className="mt-1 flex items-center gap-2">
          <p className="text-sm text-slate-500">No payment plan yet.</p>
          {recorder && (
            <Button variant="secondary" onClick={() => setEditing(true)}>
              Set up a plan
            </Button>
          )}
        </div>
      ) : (
        <>
          {p.rejectionReason && p.status === 'DRAFT' && (
            <p className="mt-1 text-sm text-slate-700">
              Sent back by {p.decidedBy?.fullName ?? 'an approver'}: {p.rejectionReason}
            </p>
          )}
          <table className="mt-2 w-full text-left text-sm">
            <caption className="sr-only">Installments</caption>
            <thead className="text-xs text-slate-500">
              <tr>
                <th scope="col" className="py-1 font-medium">
                  Installment
                </th>
                <th scope="col" className="py-1 font-medium">
                  Due
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Amount
                </th>
                {p.status === 'APPROVED' && (
                  <th scope="col" className="py-1 text-right font-medium">
                    Status
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {p.installments.map((i) => (
                <tr key={i.id} className="border-t border-slate-200">
                  <td className="py-1">{i.name}</td>
                  <td className="py-1">{day(i.dueDate)}</td>
                  <td className="py-1 text-right">{formatMoney(i.amountMinor, c)}</td>
                  {p.status === 'APPROVED' && (
                    <td className="py-1 text-right">
                      {i.state && (
                        <Badge tone={installmentTone(i.state)}>
                          {i.state === 'PART_PAID' || (i.state === 'OVERDUE' && i.paidMinor !== '0')
                            ? `${INSTALLMENT_STATE[i.state]} · ${formatMoney(i.outstandingMinor, c)} left`
                            : INSTALLMENT_STATE[i.state]}
                        </Badge>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {p.status !== 'DRAFT' && p.submittedBy && (
            <p className="mt-1 text-xs text-slate-500">
              Submitted by {p.submittedBy.fullName} on {time.dateTime(p.submittedAt)}
              {p.status === 'APPROVED' && p.decidedBy && ` · approved by ${p.decidedBy.fullName} on ${time.dateTime(p.decidedAt)}`}
            </p>
          )}
          {rejecting ? (
            <ReasonForm
              id={`plan-${p.id}`}
              label="What should change in the plan?"
              button="Send back"
              busy={busy}
              onSubmit={(reason) => void act('reject', { reason })}
              onCancel={() => setRejecting(false)}
            />
          ) : (
            <div className="mt-2 flex flex-wrap gap-2">
              {p.status === 'DRAFT' && recorder && (
                <>
                  <Button variant="secondary" onClick={() => setEditing(true)}>
                    Edit plan
                  </Button>
                  <Button disabled={busy} onClick={() => void act('submit')}>
                    Send for approval
                  </Button>
                </>
              )}
              {p.status === 'PENDING_APPROVAL' && approver && p.submittedBy?.id !== me?.membershipId && (
                <>
                  <Button disabled={busy} onClick={() => void act('approve')}>
                    Approve plan
                  </Button>
                  <Button variant="secondary" onClick={() => setRejecting(true)}>
                    Send back
                  </Button>
                </>
              )}
              {p.status === 'PENDING_APPROVAL' && p.submittedBy?.id === me?.membershipId && (
                <span className="text-xs text-slate-500">Someone else with approval rights must approve the plan you sent.</span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

type Row = { key: number; name: string; dueDate: string; amount: string };

function PlanEditor({ data, onDone, onCancel }: { data: BookingMoney; onDone: () => Promise<void>; onCancel: () => void }) {
  const c = data.booking.currency;
  const [rows, setRows] = useState<Row[]>(() =>
    data.plan
      ? data.plan.installments.map((i, n) => ({ key: n, name: i.name, dueDate: i.dueDate, amount: toMajorInput(i.amountMinor) }))
      : [{ key: 0, name: 'On booking', dueDate: '', amount: toMajorInput(data.totals.agreedMinor) }],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const minor = rows.map((r) => toMinor(r.amount));
  const total = minor.reduce((s, m) => s + BigInt(m ?? '0'), BigInt(0));
  const agreed = BigInt(data.totals.agreedMinor);
  const diff = agreed - total;

  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (minor.some((m) => !m)) {
      setError('Enter every amount, for example 15,00,000');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await send(
        `/bookings/${data.booking.id}/payment-plan`,
        data.plan?.version,
        { installments: rows.map((r, n) => ({ name: r.name.trim(), dueDate: r.dueDate, amountMinor: minor[n] })) },
        'PUT',
      );
      await onDone();
    } catch (err) {
      setError(message(err, 'Could not save the plan'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="mt-3 space-y-2 rounded-md border border-slate-200 bg-white p-3">
      <h4 className="text-sm font-semibold text-slate-900">Payment plan</h4>
      <p className="text-xs text-slate-600">
        The installments must add up to the agreed price of {formatMoney(data.totals.agreedMinor, c)}. Once sent, someone else with approval
        rights approves the plan before it is used.
      </p>
      {error && <Alert>{error}</Alert>}
      <ol className="space-y-2">
        {rows.map((r, n) => (
          <li key={r.key} className="grid gap-2 sm:grid-cols-[1fr_10rem_10rem_auto] sm:items-end">
            <Field label={`Installment ${n + 1}`} htmlFor={`in-name-${r.key}`}>
              <Input
                id={`in-name-${r.key}`}
                required
                minLength={2}
                maxLength={120}
                value={r.name}
                onChange={(e) => update(r.key, { name: e.target.value })}
              />
            </Field>
            <Field label="Due date" htmlFor={`in-due-${r.key}`}>
              <Input
                id={`in-due-${r.key}`}
                type="date"
                required
                value={r.dueDate}
                onChange={(e) => update(r.key, { dueDate: e.target.value })}
              />
            </Field>
            <Field label={`Amount (${c})`} htmlFor={`in-amt-${r.key}`}>
              <Input
                id={`in-amt-${r.key}`}
                inputMode="decimal"
                required
                value={r.amount}
                onChange={(e) => update(r.key, { amount: e.target.value })}
              />
            </Field>
            <Button
              type="button"
              variant="secondary"
              disabled={rows.length === 1}
              aria-label={`Remove installment ${n + 1}`}
              onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
            >
              Remove
            </Button>
          </li>
        ))}
      </ol>
      <p className={`text-sm ${diff === BigInt(0) ? 'text-green-700' : 'text-amber-700'}`} role="status">
        Total {formatMoney(total.toString(), c)}
        {diff === BigInt(0)
          ? ' matches the agreed price.'
          : diff > BigInt(0)
            ? `: ${formatMoney(diff.toString(), c)} still to place.`
            : `: ${formatMoney((-diff).toString(), c)} more than the agreed price.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          disabled={rows.length >= 60}
          onClick={() =>
            setRows((rs) => [
              ...rs,
              {
                key: Math.max(...rs.map((x) => x.key)) + 1,
                name: '',
                dueDate: '',
                amount: diff > BigInt(0) ? toMajorInput(diff.toString()) : '',
              },
            ])
          }
        >
          Add installment
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save draft'}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ─── Payments ────────────────────────────────────────────────────────────────

function Payments({ data, onChanged }: { data: BookingMoney; onChanged: () => Promise<void> }) {
  const { can } = useAuth();
  const [adding, setAdding] = useState(false);
  const recorder = can('payment:record') && data.booking.status === 'CONFIRMED';
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">Payments received</h4>
        {recorder && (
          <Button variant="secondary" onClick={() => setAdding((v) => !v)}>
            {adding ? 'Close' : 'Record a payment'}
          </Button>
        )}
      </div>
      {adding && (
        <RecordForm
          data={data}
          onDone={async () => {
            setAdding(false);
            await onChanged();
          }}
        />
      )}
      {data.payments.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500">No payments recorded.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {data.payments.map((p) => (
            <PaymentItem key={p.id} payment={p} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </div>
  );
}

function RecordForm({ data, onDone }: { data: BookingMoney; onDone: () => Promise<void> }) {
  const time = useOrgTime();
  const c = data.booking.currency;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const amount = toMinor(String(f.get('amount') ?? ''));
    if (!amount) {
      setError('Enter the amount received, for example 5,00,000');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/bookings/${data.booking.id}/payments`, {
        method: 'POST',
        json: {
          amountMinor: amount,
          receivedOn: f.get('receivedOn'),
          method: f.get('method'),
          reference: String(f.get('reference') ?? '').trim() || undefined,
          note: String(f.get('note') ?? '').trim() || undefined,
        },
      });
      await onDone();
    } catch (err) {
      setError(message(err, 'Could not record the payment'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-2 space-y-2 rounded-md border border-slate-200 bg-white p-3">
      <p className="text-xs text-slate-600">
        A recorded payment counts only after someone else with approval rights confirms it against the bank statement. A receipt number is
        given on confirmation.
      </p>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label={`Amount (${c})`} htmlFor={`pay-amt-${data.booking.id}`}>
          <Input id={`pay-amt-${data.booking.id}`} name="amount" inputMode="decimal" required placeholder="5,00,000" />
        </Field>
        <Field label="Received on" htmlFor={`pay-on-${data.booking.id}`}>
          <Input
            id={`pay-on-${data.booking.id}`}
            name="receivedOn"
            type="date"
            required
            max={todayIn(time.timeZone)}
            defaultValue={todayIn(time.timeZone)}
          />
        </Field>
        <Field label="Method" htmlFor={`pay-method-${data.booking.id}`}>
          <Select id={`pay-method-${data.booking.id}`} name="method" required defaultValue="BANK_TRANSFER">
            {(Object.keys(METHOD) as PaymentMethod[]).map((m) => (
              <option key={m} value={m}>
                {METHOD[m]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reference (optional)" htmlFor={`pay-ref-${data.booking.id}`} hint="UTR, cheque or transaction number">
          <Input id={`pay-ref-${data.booking.id}`} name="reference" maxLength={100} />
        </Field>
        <Field label="Note (optional)" htmlFor={`pay-note-${data.booking.id}`}>
          <Input id={`pay-note-${data.booking.id}`} name="note" maxLength={500} />
        </Field>
      </div>
      <Button type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Record payment'}
      </Button>
    </form>
  );
}

export function PaymentItem({
  payment: p,
  onChanged,
  showBooking,
  onConfirmed,
}: {
  payment: Payment;
  onChanged: () => Promise<void>;
  showBooking?: boolean;
  /** Told about a confirmation before the list reloads, so a list that drops the payment can still show its receipt. */
  onConfirmed?: (p: Payment) => void;
}) {
  const { can, me } = useAuth();
  const time = useOrgTime();
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = p.recordedBy?.id === me?.membershipId;
  const canDecide = p.status === 'RECORDED' && can('payment:approve') && !mine;

  async function act(path: string, json?: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = (await send(`/payments/${p.id}/${path}`, p.version, json)) as { data: Payment };
      if (path === 'confirm') onConfirmed?.(res.data);
      setRejecting(false);
      await onChanged();
    } catch (e) {
      setError(message(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-md border border-slate-200 bg-white p-2 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-medium text-slate-900">
            {formatMoney(p.amountMinor, p.currency)} · {METHOD[p.method]}
            {p.receipt && (
              <>
                {' · '}
                <Link href={`/payments/${p.id}/receipt`} className="underline">
                  {p.receipt}
                </Link>
              </>
            )}
          </div>
          {showBooking && (
            <div className="text-xs text-slate-700">
              <Link href={`/leads/${p.booking.leadId}#bookings`} className="hover:underline">
                {p.booking.customer}
              </Link>{' '}
              · {p.booking.number}
            </div>
          )}
          <div className="text-xs text-slate-500">
            Received {day(p.receivedOn)}
            {p.reference && ` · ref ${p.reference}`} · recorded by {p.recordedBy?.fullName ?? 'someone'} on {time.dateTime(p.recordedAt)}
            {p.decidedBy &&
              ` · ${p.status === 'CONFIRMED' ? 'confirmed' : 'rejected'} by ${p.decidedBy.fullName} on ${time.dateTime(p.decidedAt)}`}
          </div>
          {p.note && <p className="text-xs text-slate-700">{p.note}</p>}
          {p.rejectionReason && <p className="text-xs text-slate-700">Rejected: {p.rejectionReason}</p>}
        </div>
        <Badge tone={paymentTone(p.status)}>{PAYMENT_STATUS[p.status]}</Badge>
      </div>
      {error && <Alert>{error}</Alert>}
      {rejecting ? (
        <ReasonForm
          id={`pay-${p.id}`}
          label="Why is it rejected? (for example, the cheque bounced)"
          button="Reject payment"
          busy={busy}
          onSubmit={(reason) => void act('reject', { reason })}
          onCancel={() => setRejecting(false)}
        />
      ) : canDecide ? (
        <div className="mt-2 flex gap-2">
          <Button disabled={busy} onClick={() => void act('confirm')}>
            Confirm received
          </Button>
          <Button variant="secondary" onClick={() => setRejecting(true)}>
            Reject
          </Button>
        </div>
      ) : p.status === 'RECORDED' && mine && can('payment:approve') ? (
        <p className="mt-1 text-xs text-slate-500">Someone else must confirm a payment you recorded.</p>
      ) : null}
    </li>
  );
}

// ─── Refunds ─────────────────────────────────────────────────────────────────

function Refunds({ data, onChanged }: { data: BookingMoney; onChanged: () => Promise<void> }) {
  const { can } = useAuth();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelled = data.booking.status === 'CANCELLED';
  if (!cancelled && data.refunds.length === 0) return null;
  const c = data.booking.currency;
  const left = BigInt(data.totals.confirmedMinor) - BigInt(data.totals.refundedMinor) - BigInt(data.totals.refundPendingMinor);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const amount = toMinor(String(f.get('amount') ?? ''));
    if (!amount) {
      setError('Enter the refund amount');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/bookings/${data.booking.id}/refunds`, {
        method: 'POST',
        json: { amountMinor: amount, reason: String(f.get('reason') ?? '').trim() },
      });
      setAdding(false);
      await onChanged();
    } catch (err) {
      setError(message(err, 'Could not request the refund'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">Refunds</h4>
        {cancelled && can('payment:record') && left > BigInt(0) && (
          <Button variant="secondary" onClick={() => setAdding((v) => !v)}>
            {adding ? 'Close' : 'Request a refund'}
          </Button>
        )}
      </div>
      {adding && (
        <form onSubmit={submit} className="mt-2 space-y-2 rounded-md border border-slate-200 bg-white p-3">
          <p className="text-xs text-slate-600">
            Up to {formatMoney(left.toString(), c)} can be refunded (confirmed payments not already refunded). Someone else approves it.
          </p>
          {error && <Alert>{error}</Alert>}
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label={`Amount (${c})`} htmlFor={`rf-amt-${data.booking.id}`}>
              <Input
                id={`rf-amt-${data.booking.id}`}
                name="amount"
                inputMode="decimal"
                required
                defaultValue={toMajorInput(left.toString())}
              />
            </Field>
            <Field label="Reason" htmlFor={`rf-reason-${data.booking.id}`}>
              <Input id={`rf-reason-${data.booking.id}`} name="reason" required minLength={3} maxLength={500} />
            </Field>
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Sending…' : 'Request refund'}
          </Button>
        </form>
      )}
      {data.refunds.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500">No refunds.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {data.refunds.map((r) => (
            <RefundItem key={r.id} refund={r} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function RefundItem({
  refund: r,
  onChanged,
  showBooking,
}: {
  refund: Refund;
  onChanged: () => Promise<void>;
  showBooking?: boolean;
}) {
  const { can, me } = useAuth();
  const time = useOrgTime();
  const [mode, setMode] = useState<'idle' | 'reject' | 'paid'>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approver = can('payment:approve');
  const mine = r.requestedBy?.id === me?.membershipId;

  async function act(path: string, json?: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await send(`/refunds/${r.id}/${path}`, r.version, json);
      setMode('idle');
      await onChanged();
    } catch (e) {
      setError(message(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-md border border-slate-200 bg-white p-2 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-medium text-slate-900">{formatMoney(r.amountMinor, r.currency)}</div>
          {showBooking && (
            <div className="text-xs text-slate-700">
              <Link href={`/leads/${r.booking.leadId}#bookings`} className="hover:underline">
                {r.booking.customer}
              </Link>{' '}
              · {r.booking.number}
            </div>
          )}
          <div className="text-xs text-slate-500">
            {r.reason} · requested by {r.requestedBy?.fullName ?? 'someone'} on {time.dateTime(r.requestedAt)}
            {r.decidedBy && ` · ${r.status === 'REJECTED' ? 'rejected' : 'approved'} by ${r.decidedBy.fullName}`}
            {r.paidAt && ` · paid on ${time.dateTime(r.paidAt)}, ref ${r.paidReference}`}
          </div>
          {r.rejectionReason && <p className="text-xs text-slate-700">Rejected: {r.rejectionReason}</p>}
        </div>
        <Badge tone={refundTone(r.status)}>{REFUND_STATUS[r.status]}</Badge>
      </div>
      {error && <Alert>{error}</Alert>}
      {mode === 'reject' ? (
        <ReasonForm
          id={`rf-${r.id}`}
          label="Why is the refund rejected?"
          button="Reject refund"
          busy={busy}
          onSubmit={(reason) => void act('reject', { reason })}
          onCancel={() => setMode('idle')}
        />
      ) : mode === 'paid' ? (
        <ReasonForm
          id={`rfp-${r.id}`}
          label="Bank reference of the refund transfer"
          button="Mark as paid"
          busy={busy}
          onSubmit={(reference) => void act('paid', { reference })}
          onCancel={() => setMode('idle')}
        />
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {r.status === 'REQUESTED' && approver && !mine && (
            <>
              <Button disabled={busy} onClick={() => void act('approve')}>
                Approve refund
              </Button>
              <Button variant="secondary" onClick={() => setMode('reject')}>
                Reject
              </Button>
            </>
          )}
          {r.status === 'REQUESTED' && approver && mine && (
            <span className="text-xs text-slate-500">Someone else must approve a refund you requested.</span>
          )}
          {r.status === 'APPROVED' && approver && (
            <Button variant="secondary" onClick={() => setMode('paid')}>
              Mark as paid
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function ReasonForm({
  id,
  label,
  button,
  busy,
  onSubmit,
  onCancel,
}: {
  id: string;
  label: string;
  button: string;
  busy: boolean;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="mt-2 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(String(new FormData(e.currentTarget).get('text') ?? '').trim());
      }}
    >
      <Field label={label} htmlFor={`reason-${id}`}>
        <Input id={`reason-${id}`} name="text" required minLength={3} maxLength={500} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {button}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Back
        </Button>
      </div>
    </form>
  );
}
