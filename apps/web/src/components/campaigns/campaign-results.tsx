'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, EmptyState, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { CampaignResults, Model, MODELS, Money } from '@/lib/campaigns';
import { SOURCES } from '@/lib/leads';
import { formatMoney } from '@/lib/money';

interface CampaignLead {
  id: string;
  fullName: string;
  source: string;
  stage: { key: string; name: string };
  owner: { id: string; fullName: string } | null;
  project: { id: string; name: string } | null;
  createdAt: string;
}

const money = (m: Money) => (m.length ? m.map((x) => formatMoney(x.amountMinor, x.currency)).join(' + ') : formatMoney('0'));

/** A campaign's results under the attribution model the viewer picks. Each figure says which model it uses. */
export function CampaignResultsCard({ campaignId, showLeads }: { campaignId: string; showLeads: boolean }) {
  const [model, setModel] = useState<Model>('first');
  const [r, setR] = useState<CampaignResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leads, setLeads] = useState<CampaignLead[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  // Clear the figures when the model changes, so old numbers are never shown under a new heading.
  const pick = (m: Model) => {
    if (m === model) return;
    setR(null);
    setLeads(null);
    setModel(m);
  };

  useEffect(() => {
    let live = true;
    api<{ data: CampaignResults }>(`/campaigns/${campaignId}/results?model=${model}`)
      .then((x) => live && (setR(x.data), setError(null)))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not load results'));
    if (showLeads) {
      api<Page<CampaignLead>>(`/campaigns/${campaignId}/leads?model=${model}&limit=25`)
        .then((p) => {
          if (!live) return;
          setLeads(p.data);
          setCursor(p.page.hasMore ? p.page.nextCursor : null);
        })
        .catch(() => live && setLeads([]));
    }
    return () => {
      live = false;
    };
  }, [campaignId, model, showLeads]);

  async function more() {
    if (!cursor) return;
    const p = await api<Page<CampaignLead>>(`/campaigns/${campaignId}/leads?model=${model}&limit=25&cursor=${cursor}`);
    setLeads((prev) => [...(prev ?? []), ...p.data]);
    setCursor(p.page.hasMore ? p.page.nextCursor : null);
  }

  const current = MODELS.find((m) => m.key === model)!;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">Results</h2>
        <div role="tablist" aria-label="Attribution model" className="flex gap-1 rounded-md bg-slate-100 p-1">
          {MODELS.map((m) => (
            <button
              key={m.key}
              role="tab"
              aria-selected={model === m.key}
              onClick={() => pick(m.key)}
              className={`rounded px-3 py-1 text-sm ${model === m.key ? 'bg-white font-medium shadow-sm' : 'text-slate-600'}`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        {current.label}: {current.help.toLowerCase()}. Only leads you can see are counted.
      </p>
      {error && <Alert>{error}</Alert>}
      {!r && !error ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : (
        r && (
          <dl className="mt-4 grid gap-3 text-center sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Leads" value={String(r.leads)} />
            <Stat label="Qualified" value={String(r.qualified)} />
            <Stat label="Site visits done" value={String(r.siteVisitsCompleted)} />
            <Stat label="Bookings" value={String(r.bookings)} note={r.cancelledBookings ? `${r.cancelledBookings} cancelled, not counted` : undefined} />
            <Stat label="Booking value" value={money(r.bookingValue)} />
            <Stat label="Collected" value={money(r.collected)} note={r.refunded.length ? `after ${money(r.refunded)} refunded` : undefined} />
          </dl>
        )
      )}
      {showLeads && (
        <div className="mt-6">
          <h3 className="text-sm font-semibold text-slate-900">Leads ({current.label.toLowerCase()})</h3>
          {!leads ? (
            <div className="flex justify-center p-4">
              <Spinner small />
            </div>
          ) : leads.length === 0 ? (
            <EmptyState title="No leads yet">Leads appear here when an inquiry is linked to this campaign.</EmptyState>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {leads.map((l) => (
                <li key={l.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <Link href={`/leads/${l.id}`} className="font-medium underline-offset-2 hover:underline">
                    {l.fullName}
                  </Link>
                  <span className="text-slate-500">
                    {SOURCES[l.source] ?? l.source} · {l.stage.name}
                    {l.owner ? ` · ${l.owner.fullName}` : ' · unassigned'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {cursor && (
            <Button variant="secondary" className="mt-2" onClick={() => void more()}>
              More leads
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded bg-slate-50 p-3">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-lg font-semibold text-slate-900">{value}</dd>
      {note && <dd className="text-xs text-slate-500">{note}</dd>}
    </div>
  );
}
