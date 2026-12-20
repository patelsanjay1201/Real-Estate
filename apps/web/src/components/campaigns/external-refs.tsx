'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { Campaign, ExternalRef, LEVEL_LABEL } from '@/lib/campaigns';

/**
 * Ad ids from Meta Ads Manager or Google Ads, typed in by hand, so leads that carry them are linked to this
 * campaign. One id belongs to one campaign. Leads that came in before an id was added keep their campaign.
 */
export function ExternalRefsCard({ campaign, canEdit, onChange }: { campaign: Campaign; canEdit: boolean; onChange: () => void }) {
  const [refs, setRefs] = useState<ExternalRef[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRefs((await api<{ data: ExternalRef[] }>(`/campaigns/${campaign.id}/external-refs`)).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load ad ids');
    }
  }, [campaign.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(true);
    setError(null);
    try {
      await api(`/campaigns/${campaign.id}/external-refs`, {
        method: 'POST',
        json: { platform: f.get('platform'), level: f.get('level'), externalId: String(f.get('externalId')).trim(), label: String(f.get('label')).trim() || undefined },
      });
      form.reset();
      await load();
      onChange();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the id');
    } finally {
      setBusy(false);
    }
  }

  async function remove(r: ExternalRef) {
    setError(null);
    try {
      await api(`/campaigns/${campaign.id}/external-refs/${r.id}`, { method: 'DELETE' });
      await load();
      onChange();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove the id');
    }
  }

  return (
    <Card>
      <h2 className="font-semibold text-slate-900">Ad ids</h2>
      <p className="mt-1 text-xs text-slate-500">
        Copy the campaign, ad set, ad or lead form id from Ads Manager. Lead ads that carry it are linked to this campaign before any UTM tag.
      </p>
      {error && <Alert>{error}</Alert>}
      {!refs ? (
        <div className="flex justify-center p-4">
          <Spinner small />
        </div>
      ) : refs.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">No ad ids yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {refs.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 py-2">
              <span>
                {r.platform === 'META' ? 'Meta' : 'Google'} {LEVEL_LABEL[r.level].toLowerCase()} <span className="font-mono">{r.externalId}</span>
                {r.label && <span className="text-slate-500"> · {r.label}</span>}
              </span>
              {canEdit && (
                <Button variant="secondary" onClick={() => void remove(r)} aria-label={`Remove ad id ${r.externalId}`}>
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form onSubmit={add} className="mt-4 grid items-end gap-3 sm:grid-cols-5" aria-label="Add an ad id">
          <Field label="Platform" htmlFor="ref-platform">
            <Select id="ref-platform" name="platform" defaultValue="META">
              <option value="META">Meta</option>
              <option value="GOOGLE">Google</option>
            </Select>
          </Field>
          <Field label="Level" htmlFor="ref-level">
            <Select id="ref-level" name="level" defaultValue="AD">
              {Object.entries(LEVEL_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Id" htmlFor="ref-externalId">
            <Input id="ref-externalId" name="externalId" required maxLength={100} pattern="[A-Za-z0-9_.:\-]+" />
          </Field>
          <Field label="Label (optional)" htmlFor="ref-label">
            <Input id="ref-label" name="label" maxLength={120} />
          </Field>
          <Button type="submit" busy={busy}>
            Add id
          </Button>
        </form>
      )}
    </Card>
  );
}
