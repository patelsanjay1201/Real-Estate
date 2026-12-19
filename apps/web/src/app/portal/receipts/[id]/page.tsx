'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Receipt, ReceiptView } from '@/components/payments/receipt-view';
import { Alert, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { portalApi } from '@/lib/portal';
import { PortalFrame } from '../../portal-frame';

function Load({ id }: { id: string }) {
  const [r, setR] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    portalApi<{ data: Receipt }>(`/payments/${id}/receipt`)
      .then((x) => setR(x.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the receipt'));
  }, [id]);
  if (error)
    return (
      <div className="space-y-3">
        <Alert>{error}</Alert>
        <Link href="/portal" className="text-sm underline">Back to your bookings</Link>
      </div>
    );
  if (!r)
    return (
      <div className="flex justify-center p-10">
        <Spinner />
      </div>
    );
  return <ReceiptView r={r} />;
}

export default function PortalReceiptPage() {
  const { id } = useParams<{ id: string }>();
  return <PortalFrame>{() => <Load id={id} />}</PortalFrame>;
}
