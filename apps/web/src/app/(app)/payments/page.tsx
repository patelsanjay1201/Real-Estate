'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { BookingPayments, day, PaymentItem, RefundItem } from '@/components/payments/booking-payments';
import { Alert, Button, EmptyState, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/money';
import { Due, Payment, PlanRow, PAYMENT_STATUS, PaymentStatus, Refund, REFUND_STATUS, RefundStatus } from '@/lib/payments';

type View = 'waiting' | 'plans' | 'payments' | 'dues' | 'refunds';

/** Money across the bookings you can see: payments to confirm, overdue installments and refunds. */
export default function PaymentsPage() {
  const { can } = useAuth();
  const approver = can('payment:approve');
  const [view, setView] = useState<View>(approver ? 'waiting' : 'dues');
  const views: { key: View; label: string }[] = [
    ...(approver
      ? [
          { key: 'waiting' as const, label: 'Payments to confirm' },
          { key: 'plans' as const, label: 'Plans to approve' },
        ]
      : []),
    { key: 'dues', label: 'Overdue installments' },
    { key: 'payments', label: 'All payments' },
    { key: 'refunds', label: 'Refunds' },
  ];
  return (
    <>
      <PageHeader
        title="Payments"
        description="Payments count once someone other than the person who recorded them confirms them. Plans waiting for approval, payments to confirm, refunds and overdue installments are all here; plans are drafted and payments recorded on each booking."
      />
      <div role="tablist" aria-label="Payments view" className="mb-4 flex flex-wrap gap-1">
        {views.map((v) => (
          <button
            key={v.key}
            type="button"
            role="tab"
            aria-selected={view === v.key}
            onClick={() => setView(v.key)}
            className={`rounded-full px-3 py-1 text-sm ${view === v.key ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}
          >
            {v.label}
          </button>
        ))}
      </div>
      {view === 'plans' ? (
        <Plans />
      ) : view === 'dues' ? (
        <Dues />
      ) : view === 'refunds' ? (
        <Refunds />
      ) : (
        <Payments key={view} waiting={view === 'waiting'} />
      )}
    </>
  );
}

function usePaged<T>(path: string, params: Record<string, string>) {
  const [rows, setRows] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(params);
  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const q = new URLSearchParams({ limit: '50', ...(JSON.parse(key) as Record<string, string>) });
        if (after) q.set('cursor', after);
        const page = await api<Page<T>>(`${path}?${q}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.nextCursor);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load');
      } finally {
        setLoading(false);
      }
    },
    [path, key],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);
  return { rows, cursor, loading, error, load };
}

function More({ cursor, loading, load }: { cursor: string | null; loading: boolean; load: (c: string) => Promise<void> }) {
  if (!cursor) return null;
  return (
    <div className="mt-4">
      <Button variant="secondary" disabled={loading} onClick={() => void load(cursor)}>
        Load more
      </Button>
    </div>
  );
}

function Payments({ waiting }: { waiting: boolean }) {
  const [status, setStatus] = useState<PaymentStatus | ''>('');
  const params: Record<string, string> = waiting ? { awaitingMyDecision: 'yes' } : status ? { status } : {};
  const { rows, cursor, loading, error, load } = usePaged<Payment>('/payments', params);
  const [confirmed, setConfirmed] = useState<Payment | null>(null);
  return (
    <>
      {confirmed && (
        <div className="mb-4" role="status">
          <Alert tone="success">
            Confirmed {confirmed.booking.customer}&apos;s payment. Receipt{' '}
            <Link href={`/payments/${confirmed.id}/receipt`} className="font-medium underline">
              {confirmed.receipt}
            </Link>{' '}
            is ready to print or share.
          </Alert>
        </div>
      )}
      {!waiting && (
        <div className="mb-4 w-60">
          <Select value={status} onChange={(e) => setStatus(e.target.value as PaymentStatus | '')} aria-label="Status">
            <option value="">Any status</option>
            {(Object.keys(PAYMENT_STATUS) as PaymentStatus[]).map((s) => (
              <option key={s} value={s}>
                {PAYMENT_STATUS[s]}
              </option>
            ))}
          </Select>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState title={waiting ? 'No payments are waiting for you' : 'No payments found'}>
          {waiting ? 'Payments that others record show up here for confirmation.' : 'Record payments on a confirmed booking.'}
        </EmptyState>
      ) : (
        <ul className="space-y-2">
          {rows.map((p) => (
            <PaymentItem key={p.id} payment={p} showBooking onChanged={() => load()} onConfirmed={setConfirmed} />
          ))}
        </ul>
      )}
      <More cursor={cursor} loading={loading} load={load} />
    </>
  );
}

function Plans() {
  const { rows, cursor, loading, error, load } = usePaged<PlanRow>('/payment-plans', { awaitingMyDecision: 'yes', limit: '20' });
  return (
    <>
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState title="No plans are waiting for you">Payment plans that others send for approval show up here.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {rows.map((p) => (
            <li key={p.id} className="rounded-md border border-slate-200 bg-white p-3">
              <div className="text-sm font-medium text-slate-900">
                {p.booking.customer} · {p.booking.number}
              </div>
              <div className="text-xs text-slate-500">
                {p.installments} installments · sent by {p.submittedBy?.fullName ?? 'someone'}
              </div>
              <BookingPayments bookingId={p.booking.id} />
            </li>
          ))}
        </ul>
      )}
      <More cursor={cursor} loading={loading} load={load} />
    </>
  );
}

function Refunds() {
  const [status, setStatus] = useState<RefundStatus | ''>('');
  const { rows, cursor, loading, error, load } = usePaged<Refund>('/refunds', status ? { status } : {});
  return (
    <>
      <div className="mb-4 w-60">
        <Select value={status} onChange={(e) => setStatus(e.target.value as RefundStatus | '')} aria-label="Status">
          <option value="">Any status</option>
          {(Object.keys(REFUND_STATUS) as RefundStatus[]).map((s) => (
            <option key={s} value={s}>
              {REFUND_STATUS[s]}
            </option>
          ))}
        </Select>
      </div>
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState title="No refunds found">Refunds are requested on a cancelled booking.</EmptyState>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <RefundItem key={r.id} refund={r} showBooking onChanged={() => load()} />
          ))}
        </ul>
      )}
      <More cursor={cursor} loading={loading} load={load} />
    </>
  );
}

function Dues() {
  const [rows, setRows] = useState<Due[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ data: Due[] }>('/dues')
      .then((r) => setRows(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load overdue installments'));
  }, []);
  if (error) return <Alert>{error}</Alert>;
  if (!rows)
    return (
      <div className="flex justify-center p-10">
        <Spinner />
      </div>
    );
  if (rows.length === 0)
    return (
      <EmptyState title="Nothing is overdue">
        Installments of approved plans that are past their due date and not fully paid show up here.
      </EmptyState>
    );
  return (
    <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Overdue installments</caption>
        <thead className="bg-slate-50 text-xs text-slate-600">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              Customer
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Booking
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Installment
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Due
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Outstanding
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.installment.id} className="border-t border-slate-200">
              <td className="px-3 py-2">
                <Link href={`/leads/${r.booking.lead.id}#bookings`} className="font-medium text-slate-900 hover:underline">
                  {r.booking.lead.name}
                </Link>
                <div className="text-xs text-slate-500">{r.booking.lead.phone}</div>
              </td>
              <td className="px-3 py-2">
                {r.booking.number}
                <div className="text-xs text-slate-500">
                  {r.booking.project}, unit {r.booking.unitNumber}
                </div>
              </td>
              <td className="px-3 py-2">{r.installment.name}</td>
              <td className="px-3 py-2 text-red-700">{day(r.installment.dueDate)}</td>
              <td className="px-3 py-2 text-right">
                {formatMoney(r.outstandingMinor, r.booking.currency)}
                <div className="text-xs text-slate-500">of {formatMoney(r.installment.amountMinor, r.booking.currency)}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
