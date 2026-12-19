'use client';

import { Button } from '@/components/ui';
import { formatMoney } from '@/lib/money';
import { METHOD, PaymentMethod } from '@/lib/payments';

/** A confirmed payment's receipt as the API returns it. */
export interface Receipt {
  receipt: string;
  issuer: { name: string; organization: string; reraNumber: string | null };
  project: { name: string; reraNumber: string | null };
  unit: string;
  booking: { id: string; number: string };
  receivedFrom: string;
  amountMinor: string;
  currency: string;
  method: string;
  reference?: string | null;
  receivedOn: string;
  confirmedAt: string;
  confirmedBy?: string | null;
  timezone: string;
}

const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', dateStyle: 'long' });

/**
 * A printable receipt (fix list F-12). "Print or save as PDF" uses the browser's own print dialog, so
 * no PDF library is needed; the page's chrome is hidden when printing.
 */
export function ReceiptView({ r }: { r: Receipt }) {
  const rows: [string, string][] = [
    ['Received from', r.receivedFrom],
    ['Amount', formatMoney(r.amountMinor, r.currency)],
    ['Paid by', METHOD[r.method as PaymentMethod] ?? r.method],
    ...(r.reference ? ([['Reference', r.reference]] as [string, string][]) : []),
    ['Received on', day(r.receivedOn)],
    ['Towards', `Booking ${r.booking.number} · ${r.project.name}, unit ${r.unit}`],
    [
      'Confirmed',
      `${new Date(r.confirmedAt).toLocaleString('en-IN', { timeZone: r.timezone, dateStyle: 'long', timeStyle: 'short' })}${r.confirmedBy ? ` by ${r.confirmedBy}` : ''}`,
    ],
  ];
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex justify-end print:hidden">
        <Button onClick={() => window.print()}>Print or save as PDF</Button>
      </div>
      <article className="rounded-lg border border-slate-200 bg-white p-8 print:border-0 print:p-0" aria-labelledby="receipt-title">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <p className="text-lg font-semibold text-slate-900">{r.issuer.name}</p>
            {r.issuer.reraNumber && <p className="text-xs text-slate-500">RERA {r.issuer.reraNumber}</p>}
            {r.project.reraNumber && <p className="text-xs text-slate-500">Project RERA {r.project.reraNumber}</p>}
          </div>
          <div className="text-right">
            <h1 id="receipt-title" className="text-xl font-semibold text-slate-900">Payment receipt</h1>
            <p className="font-mono text-sm text-slate-700">{r.receipt}</p>
          </div>
        </header>
        <dl className="mt-4 grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-slate-500">{k}</dt>
              <dd className="text-slate-900">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-6 border-t border-slate-200 pt-3 text-xs text-slate-500">
          Issued for a payment confirmed against the bank statement. This is a payment receipt, not a tax invoice.
        </p>
      </article>
    </div>
  );
}
