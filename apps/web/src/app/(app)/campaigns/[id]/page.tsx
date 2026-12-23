'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { BudgetCard } from '@/components/campaigns/budget-card';
import { CampaignForm } from '@/components/campaigns/campaign-form';
import { CampaignResultsCard } from '@/components/campaigns/campaign-results';
import { ExternalRefsCard } from '@/components/campaigns/external-refs';
import { UtmBuilder } from '@/components/campaigns/utm-builder';
import { Alert, Badge, Button, Card, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Campaign, CampaignStatus, STATUS_ACTION, STATUS_LABEL, statusTone, TYPE_LABEL } from '@/lib/campaigns';

export default function CampaignPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useAuth();
  const [c, setC] = useState<Campaign | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setC((await api<{ data: Campaign }>(`/campaigns/${id}`)).data);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.problem.status === 404) setNotFound(true);
      else setError(e instanceof ApiError ? e.message : 'Could not load the campaign');
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function act(label: string, path: string, init: RequestInit & { json?: unknown }) {
    if (!c) return;
    setBusy(label);
    setError(null);
    try {
      setC((await api<{ data: Campaign }>(path, { ...init, headers: { 'If-Match': String(c.version) } })).data);
    } catch (e) {
      setError(
        e instanceof ApiError && e.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this campaign. Reload the page and try again.'
          : e instanceof ApiError
            ? e.message
            : 'Could not save',
      );
    } finally {
      setBusy(null);
    }
  }

  if (notFound) return <Alert>This campaign does not exist, or you cannot see it.</Alert>;
  if (!c) {
    return error ? (
      <Alert>{error}</Alert>
    ) : (
      <div className="flex justify-center p-8">
        <Spinner />
      </div>
    );
  }

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/campaigns" className="underline">
          Campaigns
        </Link>
      </p>
      <PageHeader
        title={c.name}
        description={`${c.code} · ${c.company.name}${c.project ? ` · ${c.project.name}` : ''}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(c.status)}>{STATUS_LABEL[c.status]}</Badge>
            {c.allowed.statuses.map((s: CampaignStatus) => (
              <Button
                key={s}
                variant="secondary"
                busy={busy === s}
                disabled={!!busy}
                onClick={() => void act(s, `/campaigns/${c.id}`, { method: 'PATCH', json: { status: s } })}
              >
                {STATUS_ACTION[s] ?? STATUS_LABEL[s]}
              </Button>
            ))}
            {c.allowed.archive && (
              <Button
                variant="danger"
                busy={busy === 'archive'}
                disabled={!!busy}
                onClick={() => void act('archive', `/campaigns/${c.id}/archive`, { method: 'POST' })}
              >
                Archive
              </Button>
            )}
            {c.allowed.edit && !editing && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
          </div>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {c.imported && (
        <div className="mb-4">
          <Alert tone="info">
            Made from the campaign name on leads entered before campaign records existed. Check its dates, channel and status.
          </Alert>
        </div>
      )}
      {editing ? (
        <div className="mb-6">
          <CampaignForm
            campaign={c}
            onSaved={(saved) => {
              setC(saved);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : (
        <Card className="mb-6">
          <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Item label="Channel">{c.channel.label}</Item>
            <Item label="Type">{TYPE_LABEL[c.type]}</Item>
            <Item label="Objective">{c.objective?.label ?? '—'}</Item>
            <Item label="Owner">{c.owner ? `${c.owner.fullName}${c.owner.active ? '' : ' (inactive)'}` : '—'}</Item>
            <Item label="Dates">{c.startDate || c.endDate ? `${c.startDate ?? '…'} to ${c.endDate ?? 'open'}` : '—'}</Item>
            <Item label="Target location">{c.targetLocation ?? '—'}</Item>
            <Item label="Target audience">{c.targetAudience ?? '—'}</Item>
            <Item label="Landing page">{c.landingPage ? <span className="break-all">{c.landingPage}</span> : '—'}</Item>
            {c.description && <Item label="Description">{c.description}</Item>}
          </dl>
        </Card>
      )}
      <div className="space-y-6">
        <BudgetCard campaign={c} onCampaignChange={load} />
        {can('marketing_reports:read') && <CampaignResultsCard campaignId={c.id} showLeads={can('lead:read')} />}
        <UtmBuilder campaign={c} />
        <ExternalRefsCard campaign={c} canEdit={c.allowed.edit} onChange={load} />
      </div>
    </>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-slate-900">{children}</dd>
    </div>
  );
}
