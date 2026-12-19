'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { Options, StepEditor } from '@/components/workflows/step-editor';
import { api, ApiError, Page } from '@/lib/api';
import { useOrgTime } from '@/lib/time';
import {
  Catalog,
  Definition,
  duration,
  newStep,
  Run,
  RUN_LABEL,
  RUN_TONE,
  RunStep,
  STATUS_LABEL,
  STATUS_TONE,
  Step,
  STEP_LABEL,
  Workflow,
} from '@/lib/workflows';

const ADDABLE: Step['type'][] = ['condition', 'delay', 'create_task', 'add_note', 'notify'];

/** One step of a run in plain words. */
function stepLine(s: RunStep, time: ReturnType<typeof useOrgTime>, waiting: boolean): string {
  const d = (s.detail ?? {}) as Record<string, unknown>;
  const label = STEP_LABEL[s.type] ?? s.type;
  if (s.status === 'FAILED') return `${label}: failed${s.attempts > 1 ? ` after ${s.attempts} tries` : ''} (${s.error ?? 'unknown error'})`;
  if (s.status === 'SKIPPED') return `${label}: skipped. ${String(d.reason ?? '')}`;
  if (s.status === 'RUNNING') return `${label}: sending…`;
  switch (s.type) {
    case 'condition':
      return d.passed ? 'Checks passed' : `Checks not met, stopped${d.reason ? `. ${String(d.reason)}` : ''}`;
    case 'delay':
      return `${waiting ? 'Waiting' : 'Waited'} until ${time.dateTime(String(d.until))}`;
    case 'create_task':
      return `Created the task "${String(d.title)}" for ${String(d.assigneeName)}`;
    case 'add_note':
      return 'Added a note to the lead';
    case 'notify':
      return `Emailed ${String(d.toName)}${d.delivered ? '' : ' (email is not connected, so it was not delivered)'}`;
  }
}

function Runs({ workflowId, reloadKey }: { workflowId: string; reloadKey: number }) {
  const time = useOrgTime();
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setRuns((await api<Page<Run>>(`/workflows/${workflowId}/runs?limit=25`)).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the runs');
    }
  }, [workflowId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load, reloadKey]);

  const retry = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await api(`/workflow-runs/${id}/retry`, { method: 'POST' });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not try it again');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold text-slate-900">Recent runs</h2>
        <Button variant="secondary" onClick={() => void load()}>
          Refresh
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      {!runs ? (
        <Spinner />
      ) : runs.length === 0 ? (
        <EmptyState title="No runs yet">Runs appear here within seconds of a matching event while the workflow is on.</EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100">
          {runs.map((r) => (
            <li key={r.id} className="py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={RUN_TONE[r.status]}>{RUN_LABEL[r.status]}</Badge>
                {r.lead ? (
                  <Link className="text-indigo-700 underline hover:text-indigo-900" href={`/leads/${r.lead.id}`}>
                    {r.lead.fullName}
                  </Link>
                ) : (
                  <span className="text-slate-500">No lead</span>
                )}
                <span className="text-xs text-slate-500">
                  started {time.dateTime(r.startedAt)} · version {r.definitionVersion}
                  {r.status === 'RUNNING' && r.resumeAt ? ` · next step at ${time.dateTime(r.resumeAt)}` : ''}
                </span>
                {r.status === 'FAILED' && (
                  <Button variant="secondary" onClick={() => void retry(r.id)} disabled={busy === r.id}>
                    Try again
                  </Button>
                )}
              </div>
              <ol className="mt-1 list-decimal pl-6 text-xs text-slate-600">
                {r.steps.map((s) => (
                  <li key={s.step} className={s.status === 'FAILED' ? 'text-red-700' : undefined}>
                    {stepLine(s, time, r.status === 'RUNNING' && s.step === r.steps.length && s.type === 'delay')}
                  </li>
                ))}
              </ol>
              {r.lastError && <p className="mt-1 text-xs text-slate-500">{r.lastError}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function WorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const router = useRouter();
  const projects = useProjects();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [stages, setStages] = useState<{ key: string; name: string }[]>([]);
  const [wf, setWf] = useState<Workflow | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [def, setDef] = useState<Definition>({ trigger: 'lead.created', steps: [newStep('create_task')] });
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runsKey, setRunsKey] = useState(0);

  useEffect(() => {
    (async () => {
      try {
        const [c, m, s] = await Promise.all([
          api<{ data: Catalog }>('/workflows/catalog'),
          api<Page<{ id: string; user: { fullName: string } }>>('/members?limit=200&status=ACTIVE'),
          api<{ data: { key: string; name: string; active: boolean }[] }>('/pipeline/stages'),
        ]);
        setCatalog(c.data);
        setMembers(m.data.map((x) => ({ id: x.id, name: x.user.fullName })));
        setStages(s.data.filter((x) => x.active).map((x) => ({ key: x.key, name: x.name })));
        if (!isNew) {
          const w = (await api<{ data: Workflow }>(`/workflows/${id}`)).data;
          setWf(w);
          setName(w.name);
          setDescription(w.description ?? '');
          if (w.definition) setDef(w.definition);
        }
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load the workflow');
      }
    })();
  }, [id, isNew]);

  const fail = (e: unknown) => {
    setError(e instanceof ApiError ? (e.problem.errors?.length ? 'Please fix these:' : e.message) : 'That did not work. Try again.');
    setProblems(e instanceof ApiError ? (e.problem.errors ?? []) : []);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setProblems([]);
    setNotice(null);
    try {
      if (isNew) {
        const r = await api<{ data: Workflow }>('/workflows', {
          method: 'POST',
          json: { name, description: description || undefined, definition: def },
        });
        router.replace(`/workflows/${r.data.id}`);
        return;
      }
      const r = await api<{ data: Workflow }>(`/workflows/${id}`, {
        method: 'PATCH',
        json: { name, description, definition: def, version: wf!.version },
      });
      setWf(r.data);
      setNotice(
        r.data.definitionVersion !== wf!.definitionVersion
          ? `Saved as version ${r.data.definitionVersion}. Runs already started keep their version.`
          : 'Saved.',
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED') => {
    setBusy(true);
    setError(null);
    setProblems([]);
    setNotice(null);
    try {
      const r = await api<{ data: Workflow }>(`/workflows/${id}/status`, { method: 'POST', json: { status, version: wf!.version } });
      setWf(r.data);
      setNotice(
        {
          ACTIVE: 'Switched on. It runs for every matching event from now on.',
          PAUSED: 'Paused. Runs that were waiting were cancelled.',
          ARCHIVED: 'Archived.',
        }[status],
      );
      setRunsKey((k) => k + 1);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const setStep = (i: number, s: Step) => setDef((d) => ({ ...d, steps: d.steps.map((x, j) => (j === i ? s : x)) }));
  const move = (i: number, by: -1 | 1) =>
    setDef((d) => {
      const steps = [...d.steps];
      [steps[i], steps[i + by]] = [steps[i + by], steps[i]];
      return { ...d, steps };
    });

  if (!catalog && !error)
    return (
      <div className="flex justify-center p-12">
        <Spinner />
      </div>
    );

  const archived = wf?.status === 'ARCHIVED';
  const o: Options | null = catalog ? { catalog, trigger: def.trigger, members, projects, stages } : null;

  return (
    <div>
      <PageHeader
        title={isNew ? 'New workflow' : name || 'Workflow'}
        description={
          wf ? `Created by ${wf.createdBy.fullName}. Version ${wf.definitionVersion}.` : 'Saved as a draft. Switch it on when it is ready.'
        }
        actions={
          wf && (
            <div className="flex items-center gap-2">
              <Badge tone={STATUS_TONE[wf.status]}>{STATUS_LABEL[wf.status]}</Badge>
              {(wf.status === 'DRAFT' || wf.status === 'PAUSED') && (
                <Button onClick={() => void setStatus('ACTIVE')} disabled={busy}>
                  Switch on
                </Button>
              )}
              {wf.status === 'ACTIVE' && (
                <Button variant="secondary" onClick={() => void setStatus('PAUSED')} disabled={busy}>
                  Pause
                </Button>
              )}
              {!archived && (
                <Button variant="secondary" onClick={() => void setStatus('ARCHIVED')} disabled={busy}>
                  Archive
                </Button>
              )}
            </div>
          )
        }
      />
      <p className="mb-4 text-sm">
        <Link className="text-indigo-700 underline" href="/workflows">
          All workflows
        </Link>
      </p>
      {error && (
        <div className="mb-4">
          <Alert>
            {error}
            {problems.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </Alert>
        </div>
      )}
      {notice && (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}
      {wf && wf.warnings.length > 0 && (
        <div className="mb-4">
          <Alert tone="warning">
            <ul className="list-disc space-y-1 pl-5">
              {wf.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Alert>
        </div>
      )}
      {o && (
        <fieldset disabled={archived || busy} className="space-y-4">
          <Card>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" htmlFor="wf-name">
                <Input id="wf-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Runs when" htmlFor="wf-trigger">
                <Select
                  id="wf-trigger"
                  value={def.trigger}
                  onChange={(e) => {
                    const trigger = e.target.value;
                    const allowed = new Set(catalog!.triggers.find((t) => t.key === trigger)?.fields.map((f) => f.field));
                    // Checks on fields the new trigger does not have are dropped.
                    setDef((d) => ({
                      trigger,
                      steps: d.steps
                        .map((s) => (s.type === 'condition' ? { ...s, all: s.all.filter((c) => allowed.has(c.field)) } : s))
                        .filter((s) => s.type !== 'condition' || s.all.length > 0),
                    }));
                  }}
                >
                  {catalog!.triggers.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="sm:col-span-2">
                <Field label="Description (optional)" htmlFor="wf-description">
                  <Input id="wf-description" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
                </Field>
              </div>
            </div>
          </Card>

          <ol className="space-y-3">
            {def.steps.map((s, i) => (
              <li key={i}>
                <Card>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-medium text-slate-900">
                      {i + 1}. {STEP_LABEL[s.type]}
                      {s.type === 'delay' ? ` ${duration(s.minutes)}` : ''}
                    </h3>
                    <div className="flex gap-2 text-xs">
                      <button type="button" className="underline disabled:opacity-40" disabled={i === 0} onClick={() => move(i, -1)}>
                        Move up
                      </button>
                      <button
                        type="button"
                        className="underline disabled:opacity-40"
                        disabled={i === def.steps.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        Move down
                      </button>
                      <button
                        type="button"
                        className="text-red-700 underline"
                        onClick={() => setDef((d) => ({ ...d, steps: d.steps.filter((_, j) => j !== i) }))}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                  <StepEditor step={s} id={`step-${i}`} o={o} onChange={(ns) => setStep(i, ns)} />
                </Card>
              </li>
            ))}
          </ol>

          {def.steps.length < catalog!.limits.steps && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-slate-600">Add a step:</span>
              {ADDABLE.map((t) => (
                <Button key={t} variant="secondary" onClick={() => setDef((d) => ({ ...d, steps: [...d.steps, newStep(t)] }))}>
                  {STEP_LABEL[t]}
                </Button>
              ))}
            </div>
          )}
          <p className="text-xs text-slate-500">
            Titles, notes and emails can use {catalog!.placeholders.join(', ')}. They are filled in from the lead when the step runs.
          </p>
          {!archived && (
            <Button onClick={() => void save()} disabled={busy || !name.trim()}>
              {isNew ? 'Save as draft' : 'Save changes'}
            </Button>
          )}
        </fieldset>
      )}
      {wf && (
        <div className="mt-6">
          <Runs workflowId={wf.id} reloadKey={runsKey} />
        </div>
      )}
    </div>
  );
}
