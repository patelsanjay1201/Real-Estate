'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Badge, EmptyState, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { formatMoney } from '@/lib/money';
import { portalApi, PortalBooking, unitText } from '@/lib/portal';
import { PortalFrame } from './portal-frame';

function Bookings() {
  const [rows, setRows] = useState<PortalBooking[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    portalApi<{ data: PortalBooking[] }>('/bookings')
      .then((r) => setRows(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load your bookings'));
  }, []);
  if (error) return <Alert>{error}</Alert>;
  if (!rows)
    return (
      <div className="flex justify-center p-10">
        <Spinner />
      </div>
    );
  if (rows.length === 0) return <EmptyState title="No bookings yet">Your confirmed bookings will show here.</EmptyState>;
  return (
    <ul className="space-y-3">
      {rows.map((b) => (
        <li key={b.id}>
          <Link href={`/portal/bookings/${b.id}`} className="block rounded-lg border border-slate-200 bg-white p-4 hover:border-slate-400">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium text-slate-900">
                  {b.project} · {b.number}
                </div>
                <div className="text-sm text-slate-600">{unitText(b.unit)}</div>
                <div className="text-sm text-slate-600">Agreed price {formatMoney(b.agreedPriceMinor, b.currency)}</div>
              </div>
              <Badge tone={b.status === 'CONFIRMED' ? 'green' : 'red'}>{b.status === 'CONFIRMED' ? 'Confirmed' : 'Cancelled'}</Badge>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function PortalHome() {
  return (
    <PortalFrame>
      {(me) => (
        <>
          <h1 className="mb-1 text-xl font-semibold text-slate-900">Hello, {me.name}</h1>
          <p className="mb-4 text-sm text-slate-600">Your bookings with {me.organization.name}.</p>
          <Bookings />
        </>
      )}
    </PortalFrame>
  );
}
