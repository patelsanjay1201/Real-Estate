'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ListItem } from '@/lib/campaigns';

type Step = 'AD_ID' | 'UTM' | 'SOURCE' | 'NAME';
interface Settings {
  attributionOrder: Step[];
  nameMatching: boolean;
  version: number;
}
interface Report {
  rows: { name: string; oldLeads: number; newLeads: number; difference: number }[];
  matching: boolean;
  notAttributed: number;
}

const STEP_LABEL: Record<Step, { label: string; help: string }> = {
  AD_ID: { label: 'Ad id', help: 'The Meta or Google campaign, ad set, ad or form id on the inquiry' },
  UTM: { label: 'UTM code', help: 'utm_campaign on the inquiry equals a campaign code' },
  SOURCE: { label: 'Lead source', help: 'The campaign set on the lead source the inquiry came through' },
  NAME: { label: 'Campaign name', help: 'The campaign text equals a campaign name (only when name matching is on)' },
};

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

export default function CampaignSettingsPage() {
  const { can, me } = useAuth();
  // The API also checks this: settings and lists need campaign:manage with an organization or company scope.
  const mayConfigure = can('campaign:manage') && (me?.scope === 'ORG' || me?.scope === 'COMPANY');

  return (
    <>
      <PageHeader
        title="Campaign settings"
        description="How inquiries find their campaign, and the channels and objectives campaigns can use."
        actions={
          <Link href="/campaigns" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 hover:bg-slate-50">
            Back to campaigns
          </Link>
        }
      />
      {!mayConfigure && (
        <div className="mb-4">
          <Alert tone="info">You can view these settings. Changing them needs campaign management for the whole organization or a company.</Alert>
        </div>
      )}
      <div className="space-y-6">
        <MatchingSettings editable={mayConfigure} />
        <ListEditor kind="channels" title="Channels" editable={mayConfigure} />
        <ListEditor kind="objectives" title="Objectives" editable={mayConfigure} />
        {can('marketing_reports:read') && <BackfillReport />}
      </div>
    </>
  );
}

function MatchingSettings({ editable }: { editable: boolean }) {
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setS((await api<{ data: Settings }>('/marketing/settings')).data);
    } catch (e) {
      setError(errorText(e, 'Could not load matching settings'));
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const move = (i: number, by: -1 | 1) =>
    setS((prev) => {
      if (!prev) return prev;
      const order = [...prev.attributionOrder];
      [order[i], order[i + by]] = [order[i + by], order[i]];
      return { ...prev, attributionOrder: order };
    });

  async function save() {
    if (!s) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const r = await api<{ data: Settings }>('/marketing/settings', {
        method: 'PUT',
        json: { attributionOrder: s.attributionOrder, nameMatching: s.nameMatching },
        headers: { 'If-Match': String(s.version) },
      });
      setS(r.data);
      setSaved(true);
    } catch (e) {
      setError(errorText(e, 'Could not save matching settings'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="text-base font-semibold text-slate-900">Campaign matching</h2>
      <p className="mt-1 text-sm text-slate-600">
        Each new inquiry tries these checks in order and takes the first campaign found. A campaign picked by a person always wins. Changes apply to new
        inquiries only.
      </p>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {saved && (
        <div className="mt-3">
          <Alert tone="success">Matching settings saved.</Alert>
        </div>
      )}
      {!s && !error && (
        <div className="mt-4">
          <Spinner />
        </div>
      )}
      {s && (
        <>
          <ol className="mt-4 space-y-2" aria-label="Matching order">
            {s.attributionOrder.map((step, i) => (
              <li key={step} className="flex items-center gap-3 rounded-md border border-slate-200 px-3 py-2">
                <span className="w-5 text-sm font-medium text-slate-500">{i + 1}.</span>
                <div className="flex-1">
                  <div className="text-sm font-medium text-slate-900">
                    {STEP_LABEL[step].label}
                    {step === 'NAME' && !s.nameMatching && (
                      <span className="ml-2">
                        <Badge>Off</Badge>
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-600">{STEP_LABEL[step].help}</div>
                </div>
                {editable && (
                  <div className="flex gap-1">
                    <Button variant="secondary" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${STEP_LABEL[step].label} up`}>
                      ↑
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={i === s.attributionOrder.length - 1}
                      onClick={() => move(i, 1)}
                      aria-label={`Move ${STEP_LABEL[step].label} down`}
                    >
                      ↓
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ol>
          <label className="mt-4 flex items-start gap-2 text-sm text-slate-800">
            <input
              type="checkbox"
              className="mt-1"
              checked={s.nameMatching}
              disabled={!editable}
              onChange={(e) => setS({ ...s, nameMatching: e.target.checked })}
            />
            <span>
              Match by campaign name
              <span className="block text-xs text-slate-600">
                For imports and portals that only send a campaign name. Names can repeat across companies, so the lead&apos;s project picks the company.
              </span>
            </span>
          </label>
          {editable && (
            <div className="mt-4">
              <Button onClick={() => void save()} disabled={busy}>
                {busy ? 'Saving…' : 'Save matching settings'}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

interface Row extends ListItem {
  isNew?: boolean;
}

function ListEditor({ kind, title, editable }: { kind: 'channels' | 'objectives'; title: string; editable: boolean }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const singular = kind === 'channels' ? 'channel' : 'objective';

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await api<{ data: ListItem[] }>(`/marketing/${kind}`)).data);
    } catch (e) {
      setError(errorText(e, `Could not load ${kind}`));
    }
  }, [kind]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const update = (i: number, patch: Partial<Row>) => setRows((prev) => prev && prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, by: -1 | 1) =>
    setRows((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    });

  function add(e: React.FormEvent) {
    e.preventDefault();
    const key = newKey.trim().toLowerCase();
    if (!rows || !key || !newLabel.trim()) return;
    if (rows.some((r) => r.key === key)) {
      setError(`There is already a ${singular} with the key ${key}.`);
      return;
    }
    setRows([...rows, { key, label: newLabel.trim(), active: true, position: rows.length, isNew: true }]);
    setNewKey('');
    setNewLabel('');
    setError(null);
  }

  async function save() {
    if (!rows) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const r = await api<{ data: ListItem[] }>(`/marketing/${kind}`, {
        method: 'PUT',
        json: { items: rows.map(({ key, label, active }) => ({ key, label, active })) },
      });
      setRows(r.data);
      setSaved(true);
    } catch (e) {
      setError(errorText(e, `Could not save ${kind}`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      <p className="mt-1 text-sm text-slate-600">
        Switched-off {kind} stay on the campaigns that already use them but cannot be picked for new ones. Keys cannot change once saved.
      </p>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {saved && (
        <div className="mt-3">
          <Alert tone="success">{title} saved.</Alert>
        </div>
      )}
      {!rows && !error && (
        <div className="mt-4">
          <Spinner />
        </div>
      )}
      {rows && rows.length === 0 && <EmptyState title={`No ${kind} yet`} />}
      {rows && rows.length > 0 && (
        <table className="mt-4 w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase text-slate-500">
              <th className="py-2 pr-3 font-medium">Label</th>
              <th className="py-2 pr-3 font-medium">Key</th>
              <th className="py-2 pr-3 font-medium">In use</th>
              {editable && (
                <th className="py-2 font-medium">
                  <span className="sr-only">Order</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key} className="border-b border-slate-100">
                <td className="py-2 pr-3">
                  {editable ? (
                    <Input aria-label={`Label for ${r.key}`} value={r.label} maxLength={80} onChange={(e) => update(i, { label: e.target.value })} />
                  ) : (
                    r.label
                  )}
                </td>
                <td className="py-2 pr-3 font-mono text-xs text-slate-600">{r.key}</td>
                <td className="py-2 pr-3">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={r.active} disabled={!editable} onChange={(e) => update(i, { active: e.target.checked })} />
                    <span className="sr-only">{r.label} in use</span>
                    {!editable && <span>{r.active ? 'Yes' : 'No'}</span>}
                  </label>
                </td>
                {editable && (
                  <td className="py-2">
                    <div className="flex justify-end gap-1">
                      <Button variant="secondary" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${r.label} up`}>
                        ↑
                      </Button>
                      <Button variant="secondary" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${r.label} down`}>
                        ↓
                      </Button>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editable && rows && (
        <>
          <form onSubmit={add} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label={`New ${singular} label`} htmlFor={`${kind}-new-label`}>
              <Input id={`${kind}-new-label`} value={newLabel} maxLength={80} onChange={(e) => setNewLabel(e.target.value)} />
            </Field>
            <Field label="Key" htmlFor={`${kind}-new-key`} hint="2 to 40 lower case letters, digits or _">
              <Input id={`${kind}-new-key`} value={newKey} pattern="[a-z0-9_]{2,40}" onChange={(e) => setNewKey(e.target.value)} />
            </Field>
            <Button type="submit" variant="secondary">
              Add
            </Button>
          </form>
          <div className="mt-4">
            <Button onClick={() => void save()} disabled={busy}>
              {busy ? 'Saving…' : `Save ${kind}`}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

function BackfillReport() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<{ data: Report }>('/marketing/backfill-report')
      .then((r) => live && setReport(r.data))
      .catch((e) => live && setError(errorText(e, 'Could not load the comparison')));
    return () => {
      live = false;
    };
  }, []);

  return (
    <Card>
      <h2 className="text-base font-semibold text-slate-900">Old campaign names compared</h2>
      <p className="mt-1 text-sm text-slate-600">
        Leads counted under each campaign name in the old report, against leads whose first inquiry is linked to a campaign record with that name. Only
        leads you can see are counted.
      </p>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {!report && !error && (
        <div className="mt-4">
          <Spinner />
        </div>
      )}
      {report && (
        <>
          <div className="mt-3">
            {report.matching ? (
              <Alert tone="success">Every campaign name has the same lead count in both.</Alert>
            ) : (
              <Alert tone="warning">
                Some counts differ. {report.notAttributed} lead{report.notAttributed === 1 ? ' has' : 's have'} old campaign text but no campaign on the first
                inquiry.
              </Alert>
            )}
          </div>
          {report.rows.length === 0 ? (
            <EmptyState title="No campaign names on leads yet" />
          ) : (
            <table className="mt-4 w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3 font-medium">Campaign name</th>
                  <th className="py-2 pr-3 text-right font-medium">Old report</th>
                  <th className="py-2 pr-3 text-right font-medium">Campaign records</th>
                  <th className="py-2 text-right font-medium">Difference</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.name} className="border-b border-slate-100">
                    <td className="py-2 pr-3">{r.name}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{r.oldLeads}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{r.newLeads}</td>
                    <td className={`py-2 text-right tabular-nums ${r.difference === 0 ? 'text-slate-500' : 'font-medium text-amber-700'}`}>
                      {r.difference > 0 ? `+${r.difference}` : r.difference}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Card>
  );
}
