'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { CATEGORY, DOC_STATUS, docTone } from '@/lib/documents';
import { formatMoney } from '@/lib/money';
import { INSTALLMENT_STATE, installmentTone, METHOD, PaymentMethod } from '@/lib/payments';
import { portalApi, PortalBookingDetail, portalDownload, PortalMe, unitText } from '@/lib/portal';
import { PortalFrame } from '../../portal-frame';

const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', dateStyle: 'medium' });

function Detail({ id, me }: { id: string; me: PortalMe }) {
  const [d, setD] = useState<PortalBookingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  useEffect(() => {
    portalApi<{ data: PortalBookingDetail }>(`/bookings/${id}`)
      .then((r) => setD(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this booking'));
  }, [id]);
  if (error) return <Alert>{error}</Alert>;
  if (!d)
    return (
      <div className="flex justify-center p-10">
        <Spinner />
      </div>
    );
  const c = d.booking.currency;
  const tz = me.organization.timezone;
  const when = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { timeZone: tz, dateStyle: 'medium' });
  const steps = d.onboarding?.steps ?? [];
  const done = steps.filter((s) => s.status !== 'PENDING').length;

  return (
    <div className="space-y-4">
      <div>
        <Link href="/portal" className="text-sm text-slate-600 underline">
          All bookings
        </Link>
        <h1 className="mt-2 text-xl font-semibold text-slate-900">
          {d.booking.project} · {d.booking.number}
        </h1>
        <p className="text-sm text-slate-600">{unitText(d.booking.unit)}</p>
        {d.booking.status === 'CANCELLED' && (
          <div className="mt-2">
            <Badge tone="red">Cancelled</Badge>
          </div>
        )}
      </div>

      <Card>
        <h2 className="mb-2 font-semibold text-slate-900">Payments</h2>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {[
            ['Agreed price', d.totals.agreedMinor],
            ['Paid', d.totals.paidMinor],
            ['Still to pay', d.totals.outstandingMinor],
            ['Overdue', d.totals.overdueMinor],
          ].map(([label, v]) => (
            <div key={label}>
              <dt className="text-slate-500">{label}</dt>
              <dd className={`font-medium ${label === 'Overdue' && BigInt(v) > BigInt(0) ? 'text-red-700' : 'text-slate-900'}`}>
                {formatMoney(v, c)}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-xs text-slate-500">Only payments our accounts team has confirmed are counted.</p>
        {d.installments.length > 0 ? (
          <table className="mt-4 w-full text-left text-sm">
            <caption className="sr-only">Payment schedule</caption>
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
                <th scope="col" className="py-1 text-right font-medium">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {d.installments.map((i) => (
                <tr key={i.name} className="border-t border-slate-200">
                  <td className="py-2">{i.name}</td>
                  <td className="py-2">{day(i.dueDate)}</td>
                  <td className="py-2 text-right">{formatMoney(i.amountMinor, c)}</td>
                  <td className="py-2 text-right">
                    <Badge tone={installmentTone(i.state)}>
                      {i.state === 'PAID' || i.paidMinor === '0'
                        ? INSTALLMENT_STATE[i.state]
                        : `${INSTALLMENT_STATE[i.state]} · ${formatMoney(i.outstandingMinor, c)} left`}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="mt-3 text-sm text-slate-500">Your payment schedule will show here once it is approved.</p>
        )}
        <h3 className="mt-4 text-sm font-semibold text-slate-900">Receipts</h3>
        {d.payments.length === 0 ? (
          <p className="text-sm text-slate-500">No confirmed payments yet.</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {d.payments.map((p) => (
              <li key={p.receipt} className="flex justify-between gap-2 border-t border-slate-100 pt-1">
                <span>
                  <Link href={`/portal/receipts/${p.id}`} className="underline">
                    {p.receipt}
                  </Link>{' '}
                  · {day(p.receivedOn)} · {METHOD[p.method as PaymentMethod] ?? p.method}
                </span>
                <span className="font-medium">{formatMoney(p.amountMinor, c)}</span>
              </li>
            ))}
          </ul>
        )}
        {d.refunds.length > 0 && (
          <>
            <h3 className="mt-4 text-sm font-semibold text-slate-900">Refunds</h3>
            <ul className="mt-1 space-y-1 text-sm">
              {d.refunds.map((r, n) => (
                <li key={n} className="flex justify-between gap-2 border-t border-slate-100 pt-1">
                  <span>{r.status === 'PAID' && r.paidAt ? `Paid on ${when(r.paidAt)}` : 'Approved, being paid'}</span>
                  <span className="font-medium">{formatMoney(r.amountMinor, c)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      {d.onboarding && (
        <Card>
          <h2 className="mb-1 font-semibold text-slate-900">Your next steps</h2>
          <p className="mb-2 text-sm text-slate-600">
            {done} of {steps.length} done
          </p>
          <ol className="space-y-1 text-sm">
            {steps.map((s) => (
              <li key={s.name} className="flex items-center justify-between gap-2 border-t border-slate-100 pt-1">
                <span>
                  {s.name}
                  {!s.required && <span className="text-slate-500"> (optional)</span>}
                </span>
                {s.status === 'PENDING' ? (
                  <span className="text-xs text-slate-500">by {when(s.dueAt)}</span>
                ) : (
                  <Badge tone={s.status === 'DONE' ? 'green' : 'neutral'}>{s.status === 'DONE' ? 'Done' : 'Not needed'}</Badge>
                )}
              </li>
            ))}
          </ol>
        </Card>
      )}

      <Card>
        <h2 className="mb-2 font-semibold text-slate-900">Documents</h2>
        {downloadError && <Alert>{downloadError}</Alert>}
        {d.documents.length === 0 ? (
          <p className="text-sm text-slate-500">No documents yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {d.documents.map((doc) => (
              <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                <div>
                  <div className="font-medium text-slate-900">{doc.fileName}</div>
                  <div className="text-xs text-slate-500">
                    {CATEGORY[doc.category as keyof typeof CATEGORY] ?? doc.category} · {when(doc.uploadedAt)}
                    {doc.rejectionReason && ` · ${doc.rejectionReason}`}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={docTone(doc.status)}>{DOC_STATUS[doc.status]}</Badge>
                  <Button
                    variant="secondary"
                    aria-label={`Download ${doc.fileName}`}
                    onClick={() => {
                      setDownloadError(null);
                      portalDownload(`/documents/${doc.id}/content`, doc.fileName).catch((e) =>
                        setDownloadError(e instanceof ApiError ? e.message : 'Could not download the file'),
                      );
                    }}
                  >
                    Download
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

export default function PortalBookingPage() {
  const { id } = useParams<{ id: string }>();
  return <PortalFrame>{(me) => <Detail id={id} me={me} />}</PortalFrame>;
}
