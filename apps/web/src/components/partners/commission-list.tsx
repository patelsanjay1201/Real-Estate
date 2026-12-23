'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, EmptyState, Field, Input, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { formatMoney, toMinor } from '@/lib/money';
import { Commission, COMMISSION_STATUS, commissionTone, percentText } from '@/lib/partners';
import { useOrgTime } from '@/lib/time';

type Action = 'submit' | 'reject' | 'paid';

/** Commissions with the next step each person may take: send, approve or send back, mark paid. */
export function CommissionList({ query, empty }: { query: string; empty: string }) {
  const [rows, setRows] = useState<Commission[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      try {
        const p = await api<Page<Commission>>(`/partner-commissions?limit=25${query}${after ? `&cursor=${after}` : ''}`);
        setRows((prev) => (after ? [...(prev ?? []), ...p.data] : p.data));
        setCursor(p.page.hasMore ? p.page.nextCursor : null);
        setError(null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load commissions');
      }
    },
    [query],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  if (error) return <Alert>{error}</Alert>;
  if (!rows)
    return (
      <div className="flex justify-center p-6">
        <Spinner />
      </div>
    );
  if (!rows.length) return <EmptyState title="Nothing here">{empty}</EmptyState>;
  return (
    <>
      <ul className="space-y-3">
        {rows.map((c) => (
          <CommissionItem key={c.id} c={c} onChanged={() => load()} />
        ))}
      </ul>
      {cursor && (
        <Button variant="secondary" className="mt-3" onClick={() => void load(cursor)}>
          Show more
        </Button>
      )}
    </>
  );
}

function CommissionItem({ c, onChanged }: { c: Commission; onChanged: () => Promise<void> }) {
  const time = useOrgTime();
  const [open, setOpen] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const money = (v: string) => formatMoney(v, c.currency);

  async function run(path: string, json: Record<string, unknown> = {}) {
    setBusy(true);
    setError(null);
    try {
      await api(`/partner-commissions/${c.id}/${path}`, { method: 'POST', json, headers: { 'If-Match': String(c.version) } });
      setOpen(null);
      await onChanged();
    } catch (e) {
      setError(
        e instanceof ApiError && e.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this commission. Reload the page and try again.'
          : e instanceof ApiError
            ? e.message
            : 'Could not save',
      );
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const str = (k: string) => ((f.get(k) as string) || '').trim();
    if (open === 'reject') return void run('reject', { reason: str('reason') });
    if (open === 'paid') return void run('mark-paid', { reference: str('reference') });
    const typed = str('amount');
    const amount = typed ? toMinor(typed) : null;
    if (typed && (!amount || amount === '0')) return setError('Enter a valid amount in rupees');
    void run('submit', amount && amount !== c.computedMinor ? { amountMinor: amount, adjustReason: str('adjustReason') || undefined } : {});
  }

  return (
    <li className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href={`/partners/${c.partner.id}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">
            {c.partner.firmName}
          </Link>
          <div className="text-slate-600">
            <Link href={`/leads/${c.booking.leadId}`} className="underline">
              {c.booking.number}
            </Link>{' '}
            · {c.booking.customer} · {c.booking.project}, unit {c.booking.unit}
          </div>
          <div className="text-xs text-slate-500">
            {c.terms.type === 'PERCENT' && c.terms.rateBps
              ? `${percentText(c.terms.rateBps)} of the agreed price ${money(c.basisMinor)}`
              : `Fixed amount on the agreed price ${money(c.basisMinor)}`}
          </div>
        </div>
        <div className="text-right">
          <div className="font-semibold text-slate-900">{money(c.amountMinor)}</div>
          <Badge tone={commissionTone(c.status)}>{COMMISSION_STATUS[c.status]}</Badge>
        </div>
      </div>
      <div className="mt-2 space-y-1 text-xs text-slate-600">
        {c.adjustReason && (
          <p>
            Changed from {money(c.computedMinor)}: {c.adjustReason}
          </p>
        )}
        {c.returnReason && c.status === 'DRAFT' && (
          <p className="text-amber-800">
            Sent back by {c.decidedBy?.fullName}: {c.returnReason}
          </p>
        )}
        {c.submittedBy && (
          <p>
            Sent by {c.submittedBy.fullName} on {time.date(c.submittedAt)}
            {c.decidedBy && c.status !== 'PENDING_APPROVAL' && ` · approved by ${c.decidedBy.fullName} on ${time.date(c.decidedAt)}`}
          </p>
        )}
        {c.paid && (
          <p>
            Marked paid by {c.paid.by?.fullName} on {time.date(c.paid.at)}, reference {c.paid.reference}
          </p>
        )}
        {c.bookingCancelledAt && (
          <p className={c.status === 'PAID' ? 'font-medium text-red-700' : ''}>
            The booking was cancelled on {time.date(c.bookingCancelledAt)}
            {c.status === 'PAID' && '. This commission was already paid, so agree with the partner how it comes back.'}
          </p>
        )}
      </div>
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
      {!open && (c.allowed.submit || c.allowed.decide || c.allowed.markPaid) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {c.allowed.submit && <Button onClick={() => setOpen('submit')}>Check and send for approval</Button>}
          {c.allowed.decide && (
            <>
              <Button busy={busy} onClick={() => void run('approve')}>
                Approve
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => setOpen('reject')}>
                Send back
              </Button>
            </>
          )}
          {c.allowed.markPaid && <Button onClick={() => setOpen('paid')}>Mark as paid</Button>}
        </div>
      )}
      {open && (
        <form onSubmit={onSubmit} className="mt-3 flex flex-wrap items-end gap-2">
          {open === 'submit' && (
            <>
              <Field label="Amount in rupees" htmlFor={`am-${c.id}`} hint={`Worked out: ${money(c.computedMinor)}. Leave empty to use it.`}>
                <Input id={`am-${c.id}`} name="amount" inputMode="decimal" />
              </Field>
              <Field label="Reason, if you change it" htmlFor={`ar-${c.id}`} hint="The approver sees this">
                <Input id={`ar-${c.id}`} name="adjustReason" maxLength={500} />
              </Field>
            </>
          )}
          {open === 'reject' && (
            <Field label="What needs correcting?" htmlFor={`re-${c.id}`}>
              <Input id={`re-${c.id}`} name="reason" required minLength={3} maxLength={500} autoFocus />
            </Field>
          )}
          {open === 'paid' && (
            <Field label="Bank reference" htmlFor={`pr-${c.id}`} hint="The app only records it; pay from your bank">
              <Input id={`pr-${c.id}`} name="reference" required minLength={3} maxLength={100} autoFocus />
            </Field>
          )}
          <Button type="submit" busy={busy}>
            {open === 'submit' ? 'Send for approval' : open === 'reject' ? 'Send back' : 'Mark as paid'}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setOpen(null)}>
            Cancel
          </Button>
        </form>
      )}
    </li>
  );
}
