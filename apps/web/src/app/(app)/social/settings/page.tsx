'use client';

import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, Button, Card, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { APPROVAL_LABEL, ComplianceRule, ComplianceRuleKind, Festival, RULE_KIND_LABEL, SocialApprovalMode, SocialSettings } from '@/lib/social';
import { useOrgTime } from '@/lib/time';

export default function SocialSettingsPage() {
  const { can } = useAuth();
  const manage = can('social:manage');
  return (
    <>
      <PageHeader title="Festivals and rules" description="The festival calendar, the rules every post is checked against, and when posts need approval." />
      <SocialTabs />
      <div className="space-y-6">
        <ApprovalSettings manage={manage} />
        <Festivals manage={manage} />
        <Rules manage={manage} />
      </div>
    </>
  );
}

function ApprovalSettings({ manage }: { manage: boolean }) {
  const [s, setS] = useState<SocialSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ data: SocialSettings }>('/social/settings')
      .then((r) => setS(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load settings'));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!s) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const { version, ...body } = s;
      setS((await api<{ data: SocialSettings }>('/social/settings', { method: 'PUT', json: body, headers: { 'If-Match': String(version) } })).data);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="mb-3 text-base font-semibold text-slate-900">Approval and publishing</h2>
      {error && <Alert>{error}</Alert>}
      {saved && <Alert tone="success">Saved</Alert>}
      {!s ? (
        !error && <Spinner small />
      ) : (
        <form onSubmit={save} className="space-y-3">
          <fieldset disabled={!manage} className="space-y-3">
            <Field label="Which posts need approval" htmlFor="ss-approval" hint="A post that mentions a price or an offer always needs approval, whatever is chosen here.">
              <Select id="ss-approval" value={s.postApproval} onChange={(e) => setS({ ...s, postApproval: e.target.value as SocialApprovalMode })}>
                {(Object.keys(APPROVAL_LABEL) as SocialApprovalMode[]).map((k) => (
                  <option key={k} value={k}>
                    {APPROVAL_LABEL[k]}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Publish late for up to (minutes)" htmlFor="ss-late" hint="A post that could not go out on time is held after this, for someone to decide.">
                <Input
                  id="ss-late"
                  type="number"
                  min={0}
                  max={1440}
                  value={s.latePublishMinutes}
                  onChange={(e) => setS({ ...s, latePublishMinutes: Number(e.target.value) })}
                />
              </Field>
              <Field label="Tries before a post fails" htmlFor="ss-tries">
                <Input id="ss-tries" type="number" min={1} max={10} value={s.publishMaxAttempts} onChange={(e) => setS({ ...s, publishMaxAttempts: Number(e.target.value) })} />
              </Field>
            </div>
          </fieldset>
          {manage && (
            <Button type="submit" busy={busy}>
              Save
            </Button>
          )}
        </form>
      )}
    </Card>
  );
}

type FestivalRow = { name: string; date: string; reminderDays: number };

function Festivals({ manage }: { manage: boolean }) {
  const { dateTime } = useOrgTime();
  const [year, setYear] = useState(new Date().getFullYear());
  const [saved, setSavedList] = useState<Festival[] | null>(null);
  const [rows, setRows] = useState<FestivalRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setSavedList(null);
    try {
      const r = await api<{ data: Festival[] }>(`/festivals?year=${year}`);
      setSavedList(r.data);
      setRows(r.data.map((f) => ({ name: f.name, date: f.date, reminderDays: f.reminderDays })));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load festivals');
    }
  }, [year]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const update = (i: number, patch: Partial<FestivalRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: Festival[] }>('/festivals', { method: 'PUT', json: { year, items: rows } });
      setSavedList(r.data);
      setRows(r.data.map((f) => ({ name: f.name, date: f.date, reminderDays: f.reminderDays })));
      setNotice('Saved. You confirmed these dates.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save festivals');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">Festival calendar</h2>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => setYear((y) => y - 1)} aria-label="Previous year">
            ←
          </Button>
          <span className="text-sm font-medium" aria-live="polite">
            {year}
          </span>
          <Button variant="secondary" onClick={() => setYear((y) => y + 1)} aria-label="Next year">
            →
          </Button>
        </div>
      </div>
      <p className="mb-3 text-sm text-slate-600">
        Festival dates change every year, so they are entered and confirmed by a person; none are filled in for you. Days before each one, if no post is
        planned for it, the marketing team gets a task and a notice.
      </p>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {saved === null ? (
        !error && <Spinner small />
      ) : (
        <form onSubmit={save}>
          {rows.length === 0 && <p className="mb-3 text-sm text-slate-600">No festivals entered for {year}.</p>}
          {rows.length > 0 && (
            <table className="mb-3 min-w-full text-sm">
              <caption className="sr-only">Festivals in {year}</caption>
              <thead className="text-left text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th scope="col" className="py-1 pr-2">Festival</th>
                  <th scope="col" className="py-1 pr-2">Date</th>
                  <th scope="col" className="py-1 pr-2">Remind days before</th>
                  <th scope="col" className="py-1 pr-2">Confirmed</th>
                  <th scope="col" className="py-1">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const s = saved.find((f) => f.name.toLowerCase() === r.name.toLowerCase());
                  return (
                    <tr key={i}>
                      <td className="py-1 pr-2">
                        <Input aria-label="Festival name" value={r.name} maxLength={80} required disabled={!manage} onChange={(e) => update(i, { name: e.target.value })} />
                      </td>
                      <td className="py-1 pr-2">
                        <Input
                          aria-label="Date"
                          type="date"
                          value={r.date}
                          min={`${year}-01-01`}
                          max={`${year}-12-31`}
                          required
                          disabled={!manage}
                          onChange={(e) => update(i, { date: e.target.value })}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <Input
                          aria-label="Remind days before"
                          type="number"
                          min={0}
                          max={90}
                          value={r.reminderDays}
                          disabled={!manage}
                          onChange={(e) => update(i, { reminderDays: Number(e.target.value) })}
                        />
                      </td>
                      <td className="py-1 pr-2 text-xs text-slate-500">
                        {s?.confirmedBy ? `${s.confirmedBy.fullName}, ${dateTime(s.confirmedAt)}` : 'On save'}
                        {s && s.posts.length > 0 && ` · ${s.posts.length} ${s.posts.length === 1 ? 'post' : 'posts'}`}
                      </td>
                      <td className="py-1">
                        {manage && (
                          <button type="button" className="text-xs text-red-700 underline" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                            Remove<span className="sr-only"> {r.name}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {manage && (
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setRows((r) => [...r, { name: '', date: '', reminderDays: 14 }])}>
                Add festival
              </Button>
              <Button type="submit" busy={busy}>
                Save and confirm {year}
              </Button>
            </div>
          )}
        </form>
      )}
    </Card>
  );
}

type RuleRow = { id?: string; kind: ComplianceRuleKind; value: string; projectId: string; active: boolean };

function Rules({ manage }: { manage: boolean }) {
  const projects = useProjects();
  const [rows, setRows] = useState<RuleRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toRows = (rules: ComplianceRule[]): RuleRow[] =>
    rules.map((r) => ({ id: r.id, kind: r.kind, value: r.value, projectId: r.project?.id ?? '', active: r.active }));

  useEffect(() => {
    api<{ data: ComplianceRule[] }>('/compliance-rules')
      .then((r) => setRows(toRows(r.data)))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load rules'));
  }, []);

  const update = (i: number, patch: Partial<RuleRow>) => setRows((r) => r!.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!rows) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const items = rows.map((r) => ({ ...(r.id ? { id: r.id } : {}), kind: r.kind, value: r.value, projectId: r.projectId || null, active: r.active }));
      const r = await api<{ data: ComplianceRule[] }>('/compliance-rules', { method: 'PUT', json: { items } });
      setRows(toRows(r.data));
      setNotice('Saved. New and changed posts are checked against these rules.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save rules');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold text-slate-900">Compliance rules</h2>
      <p className="mb-3 text-sm text-slate-600">
        Every post is checked against these before it can be submitted or approved: required text such as a disclaimer, words not to use, and the RERA
        number a project&apos;s posts must show. A rule cannot be deleted; switch it off instead.
      </p>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {rows === null ? (
        !error && <Spinner small />
      ) : (
        <form onSubmit={save} className="space-y-3">
          {rows.length === 0 && <p className="text-sm text-slate-600">No rules yet.</p>}
          {rows.map((r, i) => (
            <fieldset key={r.id ?? `new-${i}`} className="grid gap-2 rounded-md border border-slate-200 p-3 sm:grid-cols-[1fr_1fr_2fr_auto]" disabled={!manage}>
              <legend className="sr-only">Rule {i + 1}</legend>
              <Field label="Kind" htmlFor={`cr-kind-${i}`}>
                <Select id={`cr-kind-${i}`} value={r.kind} disabled={!!r.id} onChange={(e) => update(i, { kind: e.target.value as ComplianceRuleKind })}>
                  {(Object.keys(RULE_KIND_LABEL) as ComplianceRuleKind[]).map((k) => (
                    <option key={k} value={k}>
                      {RULE_KIND_LABEL[k]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Project" htmlFor={`cr-project-${i}`}>
                <Select id={`cr-project-${i}`} value={r.projectId} disabled={!!r.id} onChange={(e) => update(i, { projectId: e.target.value })}>
                  <option value="">Every post</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={r.kind === 'RERA_NUMBER' ? 'RERA number' : r.kind === 'BANNED_WORDS' ? 'Word or phrase' : 'Text'} htmlFor={`cr-value-${i}`}>
                <Input id={`cr-value-${i}`} value={r.value} maxLength={500} required onChange={(e) => update(i, { value: e.target.value })} />
              </Field>
              <label className="flex items-end gap-2 pb-2 text-sm">
                <input type="checkbox" checked={r.active} onChange={(e) => update(i, { active: e.target.checked })} />
                On
              </label>
            </fieldset>
          ))}
          {manage && (
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setRows((x) => [...(x ?? []), { kind: 'REQUIRED_TEXT', value: '', projectId: '', active: true }])}>
                Add rule
              </Button>
              <Button type="submit" busy={busy}>
                Save rules
              </Button>
            </div>
          )}
        </form>
      )}
    </Card>
  );
}
