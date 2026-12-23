'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { PartnerForm } from '@/components/partners/partner-form';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/money';
import { Partner, PARTNER_STATUS, PartnerStatus, partnerTone, percentText } from '@/lib/partners';

export default function PartnersPage() {
  const { can } = useAuth();
  const router = useRouter();
  const [rows, setRows] = useState<Partner[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [adding, setAdding] = useState(false);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '25' });
        if (q) params.set('q', q);
        if (status) params.set('status', status);
        if (after) params.set('cursor', after);
        const page = await api<Page<Partner>>(`/partners?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.hasMore ? page.page.nextCursor : null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load partners');
      } finally {
        setLoading(false);
      }
    },
    [q, status],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      <PageHeader
        title="Channel partners"
        description="Brokers who bring customers: who they are, the customers they registered and what they earn."
        actions={
          <div className="flex gap-2">
            {can('booking:read') && (
              <Link
                href="/partners/commissions"
                className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 hover:bg-slate-50"
              >
                Commissions
              </Link>
            )}
            {can('partner:manage') && <Button onClick={() => setAdding((v) => !v)}>{adding ? 'Close' : 'New partner'}</Button>}
          </div>
        }
      />
      {adding && (
        <div className="mb-6">
          <PartnerForm onSaved={(p) => router.push(`/partners/${p.id}`)} onCancel={() => setAdding(false)} />
        </div>
      )}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field label="Search" htmlFor="pf-q">
          <Input id="pf-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Firm, contact or RERA number" />
        </Field>
        <Field label="Status" htmlFor="pf-status">
          <Select id="pf-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {(Object.keys(PARTNER_STATUS) as PartnerStatus[]).map((s) => (
              <option key={s} value={s}>
                {PARTNER_STATUS[s]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState title={q || status ? 'No partners match' : 'No partners yet'}>
          {q || status ? 'Try other filters.' : 'Add a broker firm, set its commission and activate it. Then register the customers it brings.'}
        </EmptyState>
      ) : (
        rows.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <caption className="sr-only">Channel partners</caption>
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                <tr>
                  {['Firm', 'Contact', 'Commission', 'Looked after by', 'Status'].map((h) => (
                    <th key={h} scope="col" className="px-4 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2">
                      <Link href={`/partners/${p.id}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">
                        {p.firmName}
                      </Link>
                      <div className="text-xs text-slate-500">{p.reraNumber ? `RERA ${p.reraNumber}` : 'No RERA number yet'}</div>
                    </td>
                    <td className="px-4 py-2">
                      {p.contactName}
                      <div className="text-xs text-slate-500">{p.phone}</div>
                    </td>
                    <td className="px-4 py-2">
                      {!p.commission
                        ? 'Not set'
                        : p.commission.type === 'PERCENT'
                          ? percentText(p.commission.rateBps!)
                          : `${formatMoney(p.commission.fixedMinor)} per booking`}
                    </td>
                    <td className="px-4 py-2">{p.manager?.fullName ?? '—'}</td>
                    <td className="px-4 py-2">
                      <Badge tone={partnerTone(p.status)}>{PARTNER_STATUS[p.status]}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
      {cursor && (
        <Button variant="secondary" className="mt-3" busy={loading} onClick={() => void load(cursor)}>
          Show more
        </Button>
      )}
      <ProtectionSetting />
    </>
  );
}

/** How long a registered customer stays protected for the partner. */
function ProtectionSetting() {
  const { can } = useAuth();
  const [days, setDays] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  useEffect(() => {
    api<{ data: { protectionDays: number } }>('/partners/settings')
      .then((r) => setDays(r.data.protectionDays))
      .catch((e) => setMessage({ tone: 'error', text: e instanceof ApiError ? e.message : 'Could not load the protection setting' }));
  }, []);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const protectionDays = Number(new FormData(e.currentTarget).get('days'));
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ data: { protectionDays: number } }>('/partners/settings', { method: 'PUT', json: { protectionDays } });
      setDays(r.data.protectionDays);
      setMessage({ tone: 'success', text: 'Saved. Customers registered earlier keep their dates.' });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof ApiError ? err.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-6">
      <h2 className="font-semibold text-slate-900">Customer protection</h2>
      <p className="mt-1 text-sm text-slate-600">
        A new customer registered by a partner is credited to that partner for {days ?? '…'} days, even if the customer comes back directly. A
        customer you already have an open lead for is not protected.
      </p>
      {message && (
        <div className="mt-2">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      )}
      {can('partner:manage') && days !== null && (
        <form onSubmit={save} className="mt-3 flex items-end gap-2">
          <Field label="Days" htmlFor="pp-days">
            <Input key={days} id="pp-days" name="days" type="number" min={1} max={730} required defaultValue={days} />
          </Field>
          <Button type="submit" variant="secondary" busy={busy}>
            Save
          </Button>
        </form>
      )}
    </Card>
  );
}
