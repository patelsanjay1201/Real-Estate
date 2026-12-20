'use client';

import { useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Button, Card, Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { Campaign, ListItem, TYPE_LABEL } from '@/lib/campaigns';

/** Active channels and objectives, plus the ones a campaign already uses (they stay selectable for it). */
export function useCampaignLists() {
  const [lists, setLists] = useState<{ channels: ListItem[]; objectives: ListItem[] } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([api<{ data: ListItem[] }>('/marketing/channels'), api<{ data: ListItem[] }>('/marketing/objectives')])
      .then(([c, o]) => live && setLists({ channels: c.data, objectives: o.data }))
      .catch(() => live && setLists({ channels: [], objectives: [] }));
    return () => {
      live = false;
    };
  }, []);
  return lists;
}

function useCompanies() {
  const [companies, setCompanies] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    api<{ data: { id: string; name: string }[] }>('/companies')
      .then((r) => setCompanies(r.data))
      .catch(() => setCompanies([]));
  }, []);
  return companies;
}

/** Creates a campaign, or edits one when `campaign` is given. Status changes have their own buttons. */
export function CampaignForm({
  campaign,
  onSaved,
  onCancel,
}: {
  campaign?: Campaign;
  onSaved: (c: Campaign) => void | Promise<void>;
  onCancel?: () => void;
}) {
  const lists = useCampaignLists();
  const companies = useCompanies();
  const projects = useProjects();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = campaign ? 'ec' : 'nc';
  const draft = !campaign || campaign.status === 'DRAFT';

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => ((f.get(k) as string | null) ?? '').trim();
    // An emptied field is cleared when editing, and left out when creating.
    const opt = (k: string) => text(k) || (campaign ? null : undefined);
    const body: Record<string, unknown> = {
      name: text('name'),
      channel: text('channel'),
      type: text('type') || undefined,
      objective: opt('objective'),
      projectId: opt('projectId'),
      description: opt('description'),
      startDate: opt('startDate'),
      endDate: opt('endDate'),
      targetLocation: opt('targetLocation'),
      targetAudience: opt('targetAudience'),
      landingPage: opt('landingPage'),
      utmSource: opt('utmSource'),
      utmMedium: opt('utmMedium'),
    };
    if (draft) {
      body.companyId = text('companyId');
      if (text('code')) body.code = text('code');
    }
    setBusy(true);
    setError(null);
    try {
      const r = campaign
        ? await api<{ data: Campaign }>(`/campaigns/${campaign.id}`, {
            method: 'PATCH',
            headers: { 'If-Match': String(campaign.version) },
            json: body,
          })
        : await api<{ data: Campaign }>('/campaigns', { method: 'POST', json: body });
      await onSaved(r.data);
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this campaign. Reload the page and try again.'
          : err instanceof ApiError
            ? err.message
            : 'Could not save',
      );
    } finally {
      setBusy(false);
    }
  }

  const channels = lists?.channels.filter((c) => c.active || c.key === campaign?.channel.key) ?? [];
  const objectives = lists?.objectives.filter((o) => o.active || o.key === campaign?.objective?.key) ?? [];

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-4" aria-label={campaign ? 'Edit campaign' : 'New campaign'}>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Name" htmlFor={`${p}-name`}>
            <Input id={`${p}-name`} name="name" required maxLength={200} defaultValue={campaign?.name} />
          </Field>
          <Field
            label="Code"
            htmlFor={`${p}-code`}
            hint={draft ? 'Letters, digits and dashes; also the utm_campaign tag. Made from the name if empty.' : 'Fixed once the campaign leaves draft, because links use it.'}
          >
            <Input id={`${p}-code`} name="code" maxLength={40} defaultValue={campaign?.code} disabled={!draft} placeholder="DIWALI-SKYVILLA" />
          </Field>
          <Field label="Company" htmlFor={`${p}-companyId`}>
            <Select id={`${p}-companyId`} name="companyId" required defaultValue={campaign?.company.id ?? ''} disabled={!draft}>
              <option value="" disabled>
                Choose…
              </option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Project (optional)" htmlFor={`${p}-projectId`}>
            <Select id={`${p}-projectId`} name="projectId" defaultValue={campaign?.project?.id ?? ''}>
              <option value="">All projects of the company</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Channel" htmlFor={`${p}-channel`}>
            <Select id={`${p}-channel`} name="channel" required defaultValue={campaign?.channel.key ?? ''}>
              <option value="" disabled>
                Choose…
              </option>
              {channels.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Type" htmlFor={`${p}-type`} hint="Left empty, it follows the channel">
            <Select id={`${p}-type`} name="type" defaultValue={campaign?.type ?? ''}>
              {!campaign && <option value="">From the channel</option>}
              {Object.entries(TYPE_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Objective (optional)" htmlFor={`${p}-objective`}>
            <Select id={`${p}-objective`} name="objective" defaultValue={campaign?.objective?.key ?? ''}>
              <option value="">None</option>
              {objectives.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Start date" htmlFor={`${p}-startDate`}>
            <Input id={`${p}-startDate`} name="startDate" type="date" defaultValue={campaign?.startDate ?? ''} />
          </Field>
          <Field label="End date" htmlFor={`${p}-endDate`}>
            <Input id={`${p}-endDate`} name="endDate" type="date" defaultValue={campaign?.endDate ?? ''} />
          </Field>
          <Field label="Landing page (optional)" htmlFor={`${p}-landingPage`}>
            <Input id={`${p}-landingPage`} name="landingPage" type="url" maxLength={1000} defaultValue={campaign?.landingPage ?? ''} placeholder="https://" />
          </Field>
          <Field label="utm_source (optional)" htmlFor={`${p}-utmSource`}>
            <Input id={`${p}-utmSource`} name="utmSource" maxLength={100} defaultValue={campaign?.utmSource ?? ''} placeholder="facebook" />
          </Field>
          <Field label="utm_medium (optional)" htmlFor={`${p}-utmMedium`}>
            <Input id={`${p}-utmMedium`} name="utmMedium" maxLength={100} defaultValue={campaign?.utmMedium ?? ''} placeholder="paid_social" />
          </Field>
          <Field label="Target location (optional)" htmlFor={`${p}-targetLocation`}>
            <Input id={`${p}-targetLocation`} name="targetLocation" maxLength={500} defaultValue={campaign?.targetLocation ?? ''} />
          </Field>
          <Field label="Target audience (optional)" htmlFor={`${p}-targetAudience`}>
            <Input id={`${p}-targetAudience`} name="targetAudience" maxLength={1000} defaultValue={campaign?.targetAudience ?? ''} />
          </Field>
          <Field label="Description (optional)" htmlFor={`${p}-description`}>
            <Input id={`${p}-description`} name="description" maxLength={2000} defaultValue={campaign?.description ?? ''} />
          </Field>
        </div>
        <div className="flex gap-2">
          <Button type="submit" busy={busy}>
            {campaign ? 'Save' : 'Create campaign'}
          </Button>
          {onCancel && (
            <Button type="button" variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}
