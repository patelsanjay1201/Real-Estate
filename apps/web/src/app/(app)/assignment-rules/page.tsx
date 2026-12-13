'use client';

import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { FollowUpSettings } from '@/components/sla/follow-up-settings';
import { SlaSettings } from '@/components/sla/sla-settings';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { AssignmentMethod, AssignmentRule, METHODS, PoolCandidate } from '@/lib/assignment';
import { useAuth } from '@/lib/auth';
import { SOURCES } from '@/lib/leads';
import { useOrgTime } from '@/lib/time';

/** Sources a rule can filter on: everything a lead can arrive with except hand entry. */
const RULE_SOURCES = Object.entries(SOURCES).filter(([k]) => k !== 'MANUAL' && k !== 'WALK_IN');

export default function AssignmentRulesPage() {
  const { can } = useAuth();
  const manage = can('assignment:manage');
  const [rules, setRules] = useState<AssignmentRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<AssignmentRule | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRules((await api<{ data: AssignmentRule[] }>('/assignment-rules')).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the rules');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  async function act(key: string, fn: () => Promise<unknown>, done: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(done);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That did not work. Reload and try again.');
      await load();
    } finally {
      setBusy(null);
    }
  }

  function move(index: number, by: -1 | 1) {
    if (!rules) return;
    const ids = rules.map((r) => r.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    void act(`move-${rules[index].id}`, () => api('/assignment-rules/order', { method: 'PUT', json: { ids } }), 'Order saved.');
  }

  return (
    <>
      <PageHeader
        title="Lead assignment"
        description="How fast new leads must be called, automatic follow-ups, and who gets a lead that arrives without an owner."
        actions={manage && !editing && <Button onClick={() => setEditing('new')}>New rule</Button>}
      />

      <SlaSettings />
      <FollowUpSettings />

      <h2 className="mb-2 font-medium text-slate-900">Assignment rules</h2>
      <div className="mb-4">
        <Alert tone="info">
          Rules are tried from top to bottom. The first rule that matches the lead and has someone available wins. People who are
          deactivated or can no longer work leads are skipped. Leads that match no rule stay unassigned. Leads entered by hand always belong
          to whoever enters them.
        </Alert>
      </div>

      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {notice && (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}

      {editing && (
        <RuleForm
          rule={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            setNotice(msg);
            void load();
          }}
        />
      )}

      {!rules && !error && <Spinner />}
      {rules && rules.length === 0 && !editing && (
        <EmptyState title="No assignment rules yet">
          {manage ? 'Add a rule to share out new leads automatically.' : 'An administrator or sales head can add rules here.'}
        </EmptyState>
      )}
      {rules && rules.length > 0 && (
        <ol className="space-y-3">
          {rules.map((r, i) => (
            <li key={r.id}>
              <RuleCard
                rule={r}
                index={i}
                count={rules.length}
                manage={manage}
                busy={busy}
                confirming={confirmDelete === r.id}
                onMove={(by) => move(i, by)}
                onEdit={() => setEditing(r)}
                onToggle={() =>
                  act(
                    `toggle-${r.id}`,
                    () =>
                      api(`/assignment-rules/${r.id}`, {
                        method: 'PATCH',
                        headers: { 'If-Match': String(r.version) },
                        json: { active: !r.active },
                      }),
                    r.active ? `“${r.name}” is off.` : `“${r.name}” is on.`,
                  )
                }
                onDelete={() => setConfirmDelete(r.id)}
                onCancelDelete={() => setConfirmDelete(null)}
                onConfirmDelete={() => {
                  setConfirmDelete(null);
                  void act(
                    `delete-${r.id}`,
                    () => api(`/assignment-rules/${r.id}`, { method: 'DELETE', headers: { 'If-Match': String(r.version) } }),
                    `“${r.name}” was deleted.`,
                  );
                }}
              />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function RuleCard(props: {
  rule: AssignmentRule;
  index: number;
  count: number;
  manage: boolean;
  busy: string | null;
  confirming: boolean;
  onMove: (by: -1 | 1) => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const { rule: r, index, count, manage, busy } = props;
  const time = useOrgTime();
  const available = r.members.filter((m) => m.eligible).length;
  return (
    <Card className={r.active ? '' : 'opacity-70'}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm tabular-nums text-slate-500">{index + 1}.</span>
            <h2 className="font-medium text-slate-900">{r.name}</h2>
            {r.active ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
            {r.active && available === 0 && <Badge tone="red">Nobody available</Badge>}
          </div>
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-slate-500">Leads from</dt>
            <dd>{r.sources.length ? r.sources.map((s) => SOURCES[s] ?? s).join(', ') : 'Any source'}</dd>
            <dt className="text-slate-500">Project</dt>
            <dd>{r.project?.name ?? 'Any project'}</dd>
            <dt className="text-slate-500">How</dt>
            <dd>{METHODS[r.method].label}</dd>
            <dt className="text-slate-500">People</dt>
            <dd>
              {r.members.map((m, i) => (
                <span key={m.id}>
                  {i > 0 && ', '}
                  <span
                    className={m.eligible ? '' : 'text-slate-400 line-through'}
                    title={m.eligible ? undefined : 'Deactivated or can no longer work leads; skipped'}
                  >
                    {m.fullName}
                  </span>
                  {r.lastMemberId === m.id && <span className="text-xs text-slate-500"> (had the last lead)</span>}
                </span>
              ))}
            </dd>
            <dt className="text-slate-500">Assigned</dt>
            <dd>
              {r.assignedCount} {r.assignedCount === 1 ? 'lead' : 'leads'}
              {r.lastAssignedAt && <span className="text-slate-500">, last on {time.dateTime(r.lastAssignedAt)}</span>}
            </dd>
          </dl>
        </div>
        {manage && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              aria-label={`Move “${r.name}” up`}
              disabled={index === 0 || !!busy}
              onClick={() => props.onMove(-1)}
            >
              ↑
            </Button>
            <Button
              variant="secondary"
              aria-label={`Move “${r.name}” down`}
              disabled={index === count - 1 || !!busy}
              onClick={() => props.onMove(1)}
            >
              ↓
            </Button>
            <Button variant="secondary" disabled={!!busy} onClick={props.onEdit}>
              Edit
            </Button>
            <Button variant="secondary" busy={busy === `toggle-${r.id}`} disabled={!!busy} onClick={props.onToggle}>
              {r.active ? 'Switch off' : 'Switch on'}
            </Button>
            {props.confirming ? (
              <>
                <Button variant="danger" busy={busy === `delete-${r.id}`} onClick={props.onConfirmDelete}>
                  Yes, delete
                </Button>
                <Button variant="secondary" onClick={props.onCancelDelete}>
                  Keep
                </Button>
              </>
            ) : (
              <Button variant="danger" disabled={!!busy} onClick={props.onDelete}>
                Delete
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function RuleForm({ rule, onCancel, onSaved }: { rule: AssignmentRule | null; onCancel: () => void; onSaved: (msg: string) => void }) {
  const projects = useProjects();
  const [candidates, setCandidates] = useState<PoolCandidate[]>([]);
  const [name, setName] = useState(rule?.name ?? '');
  const [sources, setSources] = useState<string[]>(rule?.sources ?? []);
  const [projectId, setProjectId] = useState(rule?.project?.id ?? '');
  const [method, setMethod] = useState<AssignmentMethod>(rule?.method ?? 'ROUND_ROBIN');
  const [pool, setPool] = useState<{ id: string; fullName: string }[]>(
    rule?.members.map((m) => ({ id: m.id, fullName: m.fullName })) ?? [],
  );
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: PoolCandidate[] }>('/assignment-rules/eligible-members')
      .then((r) => setCandidates(r.data))
      .catch(() => setCandidates([]));
  }, []);

  const toggleSource = (s: string) => setSources((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const shift = (i: number, by: -1 | 1) =>
    setPool((cur) => {
      const next = [...cur];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = { name, sources, projectId: projectId || null, method, memberIds: pool.map((p) => p.id) };
    try {
      if (rule) {
        await api(`/assignment-rules/${rule.id}`, { method: 'PATCH', headers: { 'If-Match': String(rule.version) }, json: body });
        onSaved(`“${name.trim()}” was saved.`);
      } else {
        await api('/assignment-rules', { method: 'POST', json: body });
        onSaved(`“${name.trim()}” was added at the bottom of the list.`);
      }
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this rule while you were editing. Cancel, then edit it again.'
          : err instanceof ApiError
            ? err.message
            : 'Could not save the rule',
      );
    } finally {
      setBusy(false);
    }
  }

  const addable = candidates.filter((c) => !pool.some((p) => p.id === c.id));

  return (
    <Card className="mb-6">
      <form onSubmit={save} className="space-y-5">
        <h2 className="font-medium text-slate-900">{rule ? `Edit “${rule.name}”` : 'New rule'}</h2>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="r-name">
            <Input id="r-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Portal leads" />
          </Field>
          <Field label="Project" htmlFor="r-project" hint="Only leads for this project. Any project also covers leads with no project.">
            <Select id="r-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Any project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <fieldset>
          <legend className="text-sm font-medium text-slate-700">Leads from</legend>
          <p className="mb-2 text-xs text-slate-500">Tick none to cover every source.</p>
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {RULE_SOURCES.map(([k, v]) => (
              <label key={k} className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={sources.includes(k)}
                  onChange={() => toggleSource(k)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                {v}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">How to choose</legend>
          <div className="space-y-2">
            {(Object.keys(METHODS) as AssignmentMethod[]).map((m) => (
              <label key={m} className="flex items-start gap-2 text-sm text-slate-700">
                <input
                  type="radio"
                  name="method"
                  value={m}
                  checked={method === m}
                  onChange={() => setMethod(m)}
                  className="mt-0.5 h-4 w-4"
                />
                <span>
                  <span className="font-medium">{METHODS[m].label}</span>
                  <span className="block text-slate-500">{METHODS[m].hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">People, in turn order</legend>
          {pool.length === 0 && <p className="mb-2 text-sm text-slate-500">Add at least one person.</p>}
          <ol className="mb-3 space-y-1">
            {pool.map((p, i) => (
              <li key={p.id} className="flex items-center gap-2 text-sm">
                <span className="w-6 tabular-nums text-slate-500">{i + 1}.</span>
                <span className="min-w-40">{p.fullName}</span>
                <button
                  type="button"
                  aria-label={`Move ${p.fullName} up`}
                  disabled={i === 0}
                  onClick={() => shift(i, -1)}
                  className="rounded px-2 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${p.fullName} down`}
                  disabled={i === pool.length - 1}
                  onClick={() => shift(i, 1)}
                  className="rounded px-2 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                >
                  ↓
                </button>
                <button
                  type="button"
                  onClick={() => setPool((cur) => cur.filter((x) => x.id !== p.id))}
                  className="text-slate-600 underline"
                >
                  Remove<span className="sr-only"> {p.fullName}</span>
                </button>
              </li>
            ))}
          </ol>
          <div className="flex max-w-md items-end gap-2">
            <div className="flex-1">
              <label htmlFor="r-add" className="sr-only">
                Person to add
              </label>
              <Select id="r-add" value={adding} onChange={(e) => setAdding(e.target.value)}>
                <option value="">Choose someone to add…</option>
                {addable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.fullName} ({c.email})
                  </option>
                ))}
              </Select>
            </div>
            <Button
              type="button"
              variant="secondary"
              disabled={!adding}
              onClick={() => {
                const c = candidates.find((x) => x.id === adding);
                if (c) setPool((cur) => [...cur, { id: c.id, fullName: c.fullName }]);
                setAdding('');
              }}
            >
              Add
            </Button>
          </div>
          <p className="mt-1 text-xs text-slate-500">Only active people within your reach who can work leads are listed.</p>
        </fieldset>

        <div className="flex gap-3">
          <Button type="submit" busy={busy} disabled={!name.trim() || pool.length === 0}>
            {rule ? 'Save rule' : 'Add rule'}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
