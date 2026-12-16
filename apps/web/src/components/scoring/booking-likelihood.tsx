'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Card } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { BAND_LABEL, BAND_TONE, pct, Prediction, ScoreModel } from '@/lib/scoring';
import { useOrgTime } from '@/lib/time';

/**
 * The lead's likelihood of booking from the organization's trained model: an AI suggestion shown beside
 * the lead's own score, never written into it. Hidden when no model has been trained.
 */
export function BookingLikelihood({ leadId }: { leadId: string }) {
  const { can } = useAuth();
  const time = useOrgTime();
  const [state, setState] = useState<{ data: Prediction | null; model: ScoreModel | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api<{ data: Prediction | null; model: ScoreModel | null }>(`/leads/${leadId}/prediction`));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the booking likelihood');
    }
  }, [leadId]);

  useEffect(() => {
    // Fetch on mount and when the lead changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (error) return <Alert>{error}</Alert>;
  if (!state?.model) return null;
  const p = state.data;

  return (
    <Card>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">Likelihood to book</h2>
        <Badge>AI suggestion</Badge>
      </div>
      {!p ? (
        <p className="text-sm text-slate-500">Not scored. Only open leads are scored.</p>
      ) : (
        <div className="text-sm">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900">{pct(p.probability)}</span>
            <Badge tone={BAND_TONE[p.band]}>{BAND_LABEL[p.band]}</Badge>
            <span className="text-slate-500">
              within {state.model.horizonDays} days; usually {pct(p.baseRate)} of leads book
            </span>
          </div>
          {p.factors.length > 0 && (
            <ul className="mt-2 space-y-0.5" aria-label="What moved the score">
              {p.factors.map((f) => (
                <li key={f.feature} className="text-slate-700">
                  <span aria-hidden className={f.effect === 'up' ? 'text-green-700' : 'text-amber-700'}>
                    {f.effect === 'up' ? '▲' : '▼'}
                  </span>{' '}
                  {f.label}
                  <span className="sr-only">{f.effect === 'up' ? ', raises the score' : ', lowers the score'}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-slate-500">
            {p.early && `This lead is less than ${state.model.windowDays} days old, so its first week is not over yet. `}
            Model version {p.modelVersion}, scored {time.dateTime(p.scoredAt)}. It learns from your past leads and can be wrong.
            {can('scoring:manage') && (
              <>
                {' '}
                <Link className="text-indigo-700 underline" href="/lead-scoring">
                  How well it predicts
                </Link>
              </>
            )}
          </p>
        </div>
      )}
    </Card>
  );
}
