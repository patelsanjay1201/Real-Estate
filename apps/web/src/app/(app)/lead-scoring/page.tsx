'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Badge, Button, Card, EmptyState, Field, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { SOURCES } from '@/lib/leads';
import { BAND_LABEL, BAND_TONE, pct, Prediction, ScoreModel } from '@/lib/scoring';
import { useOrgTime } from '@/lib/time';

type TopRow = Prediction & {
  lead: { id: string; fullName: string; source: string; stage: string; owner: string | null; project: string | null };
};

const sourceLabel = (s: string) => SOURCES[s] ?? s;

function ModelPanel({ onTrained }: { onTrained: () => Promise<void> }) {
  const time = useOrgTime();
  const [models, setModels] = useState<ScoreModel[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setModels((await api<{ data: ScoreModel[] }>('/lead-scoring/models')).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the models');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const train = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: ScoreModel & { scoredLeads: number } }>('/lead-scoring/train', { method: 'POST' });
      setNotice(
        `Version ${r.data.version} trained on ${r.data.metrics.trainingLeads} past leads; ${r.data.scoredLeads} open leads scored.`,
      );
      await Promise.all([load(), onTrained()]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Training failed');
    } finally {
      setBusy(false);
    }
  };

  const active = models?.find((m) => m.status === 'ACTIVE');
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">The model</h2>
        <Button onClick={() => void train()} busy={busy}>
          {active ? 'Train again' : 'Train the model'}
        </Button>
      </div>
      <p className="mb-3 text-sm text-slate-600">
        Learns from leads that came in at least 90 days ago which ones booked within 90 days, using what happened in their first 7 days.
        Open leads are scored again every day.
      </p>
      {error && (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {notice && (
        <div className="mb-3">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}
      {!models ? (
        <Spinner small />
      ) : !active ? (
        <p className="text-sm text-slate-500">No model yet. It needs at least 50 past leads with at least 5 bookings.</p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-slate-500">Version</dt>
              <dd className="font-medium text-slate-900">
                {active.version}, {time.date(active.trainedAt)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Past leads used</dt>
              <dd className="font-medium text-slate-900">
                {active.metrics.trainingLeads} ({active.metrics.bookings} booked)
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Usual booking rate</dt>
              <dd className="font-medium text-slate-900">{pct(active.metrics.baseRate)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Ranking quality (AUC)</dt>
              <dd className="font-medium text-slate-900">
                {active.metrics.auc ?? 'not measured'} {active.metrics.weak && <Badge tone="amber">Weak</Badge>}
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-xs text-slate-500">
            AUC is measured on {active.metrics.holdoutLeads} past leads held back from training: 0.5 is a coin toss, 1 is perfect.
            {active.metrics.weak && ' Below 0.6 the scores are not much better than chance; treat them with care.'}
          </p>
          {active.weights && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-slate-700">What it learned ({active.weights.length} facts)</summary>
              <table className="mt-2 w-full text-left text-sm">
                <thead className="text-xs text-slate-500">
                  <tr>
                    <th className="py-1 font-medium">Fact in the first 7 days</th>
                    <th className="py-1 font-medium">Effect on the score</th>
                  </tr>
                </thead>
                <tbody>
                  {active.weights.slice(0, 15).map((w) => (
                    <tr key={w.feature} className="border-t border-slate-100">
                      <td className="py-1 text-slate-800">{w.label}</td>
                      <td className={`py-1 ${w.weight > 0 ? 'text-green-800' : 'text-amber-800'}`}>
                        {w.weight > 0 ? 'Raises' : 'Lowers'} ({w.weight > 0 ? '+' : ''}
                        {w.weight.toFixed(2)})
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
          {models.length > 1 && (
            <p className="mt-3 text-xs text-slate-500">
              Earlier versions:{' '}
              {models
                .filter((m) => m.status === 'RETIRED')
                .map((m) => `v${m.version} (AUC ${m.metrics.auc ?? '–'}, ${time.date(m.trainedAt)})`)
                .join(', ')}
            </p>
          )}
        </>
      )}
    </Card>
  );
}

/** Open leads most likely to book, from the organization's own trained model. */
export default function LeadScoringPage() {
  const { can } = useAuth();
  const projects = useProjects();
  const [projectId, setProjectId] = useState('');
  const [rows, setRows] = useState<TopRow[]>([]);
  const [model, setModel] = useState<ScoreModel | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ limit: '50' });
      if (projectId) q.set('projectId', projectId);
      const r = await api<{ data: TopRow[]; model: ScoreModel | null }>(`/lead-scoring/top?${q}`);
      setRows(r.data);
      setModel(r.model);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the leads');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Likely to book"
        description="Open leads you can see, ranked by how likely they are to book within 90 days. These are AI suggestions learned from your past leads; use them to decide who to call first, not as facts."
      />
      {can('scoring:manage') && <ModelPanel onTrained={load} />}
      <Card>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <h2 className="font-semibold text-slate-900">Most likely first</h2>
          <div className="w-60">
            <Field label="Project" htmlFor="project">
              <Select id="project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>
        {error ? (
          <Alert>{error}</Alert>
        ) : loading ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : !model ? (
          <EmptyState title="No model yet">
            {can('scoring:manage')
              ? 'Train the model above once you have enough past leads.'
              : 'An admin or sales head can train it once there is enough history.'}
          </EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState title="No open leads to rank" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Open leads ranked by likelihood to book</caption>
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-2 font-medium">Lead</th>
                  <th className="py-2 font-medium">Likelihood</th>
                  <th className="py-2 font-medium">Why</th>
                  <th className="py-2 font-medium">Stage</th>
                  <th className="py-2 font-medium">Owner</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.lead.id} className="border-t border-slate-100 align-top">
                    <td className="py-2">
                      <Link className="font-medium text-indigo-700 underline" href={`/leads/${r.lead.id}`}>
                        {r.lead.fullName}
                      </Link>
                      <div className="text-xs text-slate-500">
                        {sourceLabel(r.lead.source)}
                        {r.lead.project && `, ${r.lead.project}`}
                      </div>
                    </td>
                    <td className="py-2">
                      <span className="font-medium text-slate-900">{pct(r.probability)}</span>{' '}
                      <Badge tone={BAND_TONE[r.band]}>{BAND_LABEL[r.band]}</Badge>
                      {r.early && <div className="text-xs text-slate-500">first week not over</div>}
                    </td>
                    <td className="py-2 text-xs text-slate-600">
                      {r.factors
                        .slice(0, 2)
                        .map((f) => `${f.effect === 'up' ? '▲' : '▼'} ${f.label}`)
                        .join(' · ')}
                    </td>
                    <td className="py-2 text-slate-700">{r.lead.stage}</td>
                    <td className="py-2 text-slate-700">{r.lead.owner ?? 'Unassigned'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
