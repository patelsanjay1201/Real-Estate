'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { OnboardingChecklist } from '@/components/onboarding/checklist';
import { Alert, Badge, Button, Card, EmptyState, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  Onboarding,
  ONBOARDING_STATUS,
  onboardingTone,
  OnboardingStatus,
  STEP_REQUIREMENT,
  type StepRequirement,
  TemplateStep,
} from '@/lib/onboarding';
import { useOrgTime } from '@/lib/time';

type View = 'in-progress' | 'overdue' | 'completed' | 'steps';
const VIEWS: { key: View; label: string }[] = [
  { key: 'in-progress', label: 'In progress' },
  { key: 'overdue', label: 'Overdue steps' },
  { key: 'completed', label: 'Completed' },
  { key: 'steps', label: 'Checklist steps' },
];

/** Onboarding checklists of confirmed bookings, and the steps new bookings start with. */
export default function OnboardingPage() {
  const [view, setView] = useState<View>('in-progress');
  return (
    <>
      <PageHeader
        title="Onboarding"
        description="Each confirmed booking gets a checklist: KYC, forms, payment plan and the agreement. Work through it here or on the lead's page."
      />
      <div role="radiogroup" aria-label="View" className="mb-4 flex flex-wrap gap-1">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            role="radio"
            aria-checked={view === v.key}
            onClick={() => setView(v.key)}
            className={`rounded-full px-3 py-1 text-sm ${view === v.key ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}
          >
            {v.label}
          </button>
        ))}
      </div>
      {view === 'steps' ? <TemplateEditor /> : <Checklists view={view} />}
    </>
  );
}

function Checklists({ view }: { view: Exclude<View, 'steps'> }) {
  const time = useOrgTime();
  const projects = useProjects();
  const [projectId, setProjectId] = useState('');
  const [rows, setRows] = useState<Onboarding[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '50' });
        if (view === 'overdue') params.set('overdue', 'yes');
        else params.set('status', view === 'completed' ? 'COMPLETED' : 'IN_PROGRESS');
        if (projectId) params.set('projectId', projectId);
        if (after) params.set('cursor', after);
        const page = await api<Page<Onboarding>>(`/onboarding?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.nextCursor);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load onboarding');
      } finally {
        setLoading(false);
      }
    },
    [view, projectId],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const replace = (c: Onboarding) => setRows((prev) => prev.map((r) => (r.id === c.id ? c : r)));

  return (
    <>
      <div className="mb-4 w-52">
        <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState title={view === 'overdue' ? 'No overdue steps' : 'No checklists here'}>
          A checklist starts when a booking is approved.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {rows.map((c) => (
            <li key={c.id} className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="text-sm font-medium text-slate-900">
                    <Link href={`/leads/${c.lead.id}#bookings`} className="hover:underline">
                      {c.lead.name}
                    </Link>{' '}
                    · {c.booking.number} · {c.booking.project.name}, {c.booking.unit.tower ? `Tower ${c.booking.unit.tower} · ` : ''}Unit{' '}
                    {c.booking.unit.unitNumber}
                  </div>
                  <div className="text-xs text-slate-500">
                    Booking confirmed {c.booking.confirmedAt ? time.date(c.booking.confirmedAt) : ''} · {c.progress.requiredDone} of{' '}
                    {c.progress.required} required steps done
                  </div>
                  <Progress done={c.progress.requiredDone} total={c.progress.required} />
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={onboardingTone(c)}>
                    {c.status === 'IN_PROGRESS' && c.progress.overdue
                      ? `${c.progress.overdue} overdue`
                      : ONBOARDING_STATUS[c.status as OnboardingStatus]}
                  </Badge>
                  <Button variant="secondary" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                    {open === c.id ? 'Hide steps' : 'Show steps'}
                  </Button>
                </div>
              </div>
              {open === c.id && <OnboardingChecklist checklist={c} onChanged={replace} />}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <div className="mt-4">
          <Button variant="secondary" disabled={loading} onClick={() => void load(cursor)}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 100;
  return (
    <div
      className="mt-2 h-1.5 w-56 rounded-full bg-slate-100"
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Required steps done"
    >
      <div className="h-1.5 rounded-full bg-green-600" style={{ width: `${pct}%` }} />
    </div>
  );
}

function TemplateEditor() {
  const { can } = useAuth();
  const editable = can('onboarding:configure');
  const [steps, setSteps] = useState<TemplateStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ data: TemplateStep[] }>('/onboarding-template')
      .then((r) => setSteps(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the checklist steps'));
  }, []);

  const update = (i: number, patch: Partial<TemplateStep>) => {
    setSaved(false);
    setSteps((prev) => prev!.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  };
  const move = (i: number, by: number) => {
    setSaved(false);
    setSteps((prev) => {
      const next = [...prev!];
      const [s] = next.splice(i, 1);
      next.splice(i + by, 0, s);
      return next;
    });
  };

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: TemplateStep[] }>('/onboarding-template', {
        method: 'PUT',
        json: {
          steps: steps!.map((s) => ({
            name: s.name.trim(),
            description: s.description?.trim() || undefined,
            required: s.required,
            requirement: s.requirement ?? 'NONE',
            dueDays: s.dueDays,
          })),
        },
      });
      setSteps(r.data);
      setSaved(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  if (!steps) return error ? <Alert>{error}</Alert> : <Spinner />;
  return (
    <Card>
      <p className="mb-3 text-sm text-slate-600">
        Bookings approved from now on start with these steps. Checklists already running keep the steps they started with.
        {!editable && ' Only an administrator can change them.'}
      </p>
      {error && <Alert>{error}</Alert>}
      {saved && <Alert tone="success">Saved. New bookings will use these steps.</Alert>}
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={i} className="grid gap-2 rounded border border-slate-200 p-2 sm:grid-cols-[2rem_1fr_1fr_7rem_6rem_auto] sm:items-center">
            <span className="text-sm text-slate-500">{i + 1}.</span>
            <Input
              aria-label={`Step ${i + 1} name`}
              value={s.name}
              disabled={!editable}
              onChange={(e) => update(i, { name: e.target.value })}
              maxLength={120}
            />
            <Input
              aria-label={`Step ${i + 1} description`}
              placeholder="Description (optional)"
              value={s.description ?? ''}
              disabled={!editable}
              onChange={(e) => update(i, { description: e.target.value })}
              maxLength={500}
            />
            <label className="flex items-center gap-1 text-sm text-slate-700">
              Due in
              <Input
                aria-label={`Step ${i + 1} due in days`}
                type="number"
                min={0}
                max={365}
                className="w-16"
                value={s.dueDays}
                disabled={!editable}
                onChange={(e) => update(i, { dueDays: Number(e.target.value) })}
              />
              d
            </label>
            <label className="flex items-center gap-1 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={s.required}
                disabled={!editable}
                onChange={(e) => update(i, { required: e.target.checked })}
              />
              Required
            </label>
            <label className="flex items-center gap-1 text-sm text-slate-700">
              Needs
              <Select
                aria-label={`Step ${i + 1} needs before it is done`}
                value={s.requirement ?? 'NONE'}
                disabled={!editable}
                onChange={(e) => update(i, { requirement: e.target.value as StepRequirement })}
              >
                {Object.entries(STEP_REQUIREMENT).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </label>
            {editable && (
              <div className="flex gap-1">
                <Button variant="secondary" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </Button>
                <Button
                  variant="secondary"
                  aria-label={`Move step ${i + 1} down`}
                  disabled={i === steps.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </Button>
                <Button
                  variant="secondary"
                  aria-label={`Remove step ${i + 1}`}
                  disabled={steps.length === 1}
                  onClick={() => {
                    setSaved(false);
                    setSteps(steps.filter((_, j) => j !== i));
                  }}
                >
                  Remove
                </Button>
              </div>
            )}
          </li>
        ))}
      </ol>
      {editable && (
        <div className="mt-3 flex gap-2">
          <Button
            variant="secondary"
            disabled={steps.length >= 30}
            onClick={() => {
              setSaved(false);
              setSteps([...steps, { name: '', description: null, required: true, dueDays: 7 }]);
            }}
          >
            Add a step
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save steps'}
          </Button>
        </div>
      )}
    </Card>
  );
}
