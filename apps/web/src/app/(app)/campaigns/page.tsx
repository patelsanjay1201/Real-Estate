'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { CampaignForm, useCampaignLists } from '@/components/campaigns/campaign-form';
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Campaign, CampaignStatus, STATUS_LABEL, statusTone } from '@/lib/campaigns';

export default function CampaignsPage() {
  const { can } = useAuth();
  const router = useRouter();
  const lists = useCampaignLists();
  const [rows, setRows] = useState<Campaign[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [showNew, setShowNew] = useState(false);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '25' });
        if (q) params.set('q', q);
        if (status) params.set('status', status);
        if (channel) params.set('channel', channel);
        if (after) params.set('cursor', after);
        const page = await api<Page<Campaign>>(`/campaigns?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.hasMore ? page.page.nextCursor : null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load campaigns');
      } finally {
        setLoading(false);
      }
    },
    [q, status, channel],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Marketing campaigns and the leads, site visits, bookings and payments they brought in."
        actions={
          <div className="flex gap-2">
            <Link href="/campaigns/settings" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 hover:bg-slate-50">
              Settings
            </Link>
            {can('campaign:manage') && <Button onClick={() => setShowNew((v) => !v)}>{showNew ? 'Close' : 'New campaign'}</Button>}
          </div>
        }
      />
      {showNew && (
        <div className="mb-6">
          <CampaignForm onSaved={(c) => router.push(`/campaigns/${c.id}`)} onCancel={() => setShowNew(false)} />
        </div>
      )}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field label="Search" htmlFor="cf-q">
          <Input id="cf-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or code" />
        </Field>
        <Field label="Status" htmlFor="cf-status">
          <Select id="cf-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All but archived</option>
            {(Object.keys(STATUS_LABEL) as CampaignStatus[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Channel" htmlFor="cf-channel">
          <Select id="cf-channel" value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">All channels</option>
            {lists?.channels.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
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
        <EmptyState title={q || status || channel ? 'No campaigns match' : 'No campaigns yet'}>
          {q || status || channel
            ? 'Try other filters.'
            : 'Create a campaign, then use its code as the utm_campaign tag or pick it on a lead source, and its leads are counted here.'}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <caption className="sr-only">Campaigns</caption>
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-2">
                  Campaign
                </th>
                <th scope="col" className="px-4 py-2">
                  Channel
                </th>
                <th scope="col" className="px-4 py-2">
                  Company and project
                </th>
                <th scope="col" className="px-4 py-2">
                  Dates
                </th>
                <th scope="col" className="px-4 py-2">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-2">
                    <Link href={`/campaigns/${c.id}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">
                      {c.name}
                    </Link>
                    <div className="font-mono text-xs text-slate-500">
                      {c.code}
                      {c.imported && ' · imported'}
                    </div>
                  </td>
                  <td className="px-4 py-2">{c.channel.label}</td>
                  <td className="px-4 py-2">
                    {c.company.name}
                    {c.project && <span className="text-slate-500"> · {c.project.name}</span>}
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">{c.startDate || c.endDate ? `${c.startDate ?? '…'} to ${c.endDate ?? 'open'}` : '—'}</td>
                  <td className="px-4 py-2">
                    <Badge tone={statusTone(c.status)}>{STATUS_LABEL[c.status]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor && (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" busy={loading} onClick={() => void load(cursor)}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
