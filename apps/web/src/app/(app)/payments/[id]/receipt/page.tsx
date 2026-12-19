'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Receipt, ReceiptView } from '@/components/payments/receipt-view';
import { Alert, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const [r, setR] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ data: Receipt }>(`/payments/${id}/receipt`)
      .then((x) => setR(x.data))
      .catch((e) =>
        setError(
          e instanceof ApiError && e.problem.status === 404
            ? 'There is no receipt for this payment. A receipt is issued once the payment is confirmed.'
            : e instanceof ApiError
              ? e.message
              : 'Could not load the receipt',
        ),
      );
  }, [id]);
  if (error)
    return (
      <div className="space-y-3">
        <Alert>{error}</Alert>
        <Link href="/payments" className="text-sm underline">Back to payments</Link>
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
