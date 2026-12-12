'use client';

import { useEffect, useState } from 'react';
import { Alert, Badge, Card, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { AgentCall, duration, OUTCOME_TEXT } from '@/lib/calls';
import { useOrgTime } from '@/lib/time';

/**
 * Calls the AI voice agent handled with this person. What the AI wrote is labelled as such: it is a
 * suggestion to check, not a verified fact. Hidden when there are no such calls.
 */
export function AgentCalls({ leadId }: { leadId: string }) {
  const time = useOrgTime();
  const [calls, setCalls] = useState<AgentCall[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: AgentCall[] }>(`/leads/${leadId}/calls?limit=20`)
      .then((r) => setCalls(r.data))
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load calls'));
  }, [leadId]);

  if (error)
    return (
      <Card>
        <h2 className="mb-3 font-semibold text-slate-900">Voice agent calls</h2>
        <Alert>{error}</Alert>
      </Card>
    );
  if (!calls)
    return (
      <Card>
        <h2 className="mb-3 font-semibold text-slate-900">Voice agent calls</h2>
        <div className="flex justify-center p-4">
          <Spinner small />
        </div>
      </Card>
    );
  if (!calls.length) return null;

  return (
    <Card>
      <h2 className="mb-3 font-semibold text-slate-900">Voice agent calls</h2>
      <ol className="space-y-4">
        {calls.map((c) => (
          <li key={c.id} className="rounded-md border border-slate-200 p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
              <span className="font-medium">{c.direction === 'INBOUND' ? 'Incoming call' : 'Outgoing call'}</span>
              <Badge tone={c.outcome === 'ANSWERED' ? 'green' : c.outcome === 'UNKNOWN' ? 'neutral' : 'amber'}>
                {OUTCOME_TEXT[c.outcome]}
              </Badge>
              {c.escalationRequested && <Badge tone="red">Asked for a person</Badge>}
              <span className="text-xs text-slate-500">
                {time.dateTime(c.startedAt)} · {duration(c.durationSeconds)} · {c.agent.name}
              </span>
            </div>
            {(c.ai.summary || c.ai.requirements || c.ai.intent || c.ai.followUpRecommendation || c.ai.nextAction) && (
              <div className="mt-2 rounded bg-violet-50 p-2 text-sm">
                <p className="mb-1 text-xs font-medium text-violet-800">Written by the AI from the call: check before relying on it</p>
                <dl className="space-y-1">
                  {[
                    ['Summary', c.ai.summary],
                    ['Requirements', c.ai.requirements],
                    ['Intent', c.ai.intent],
                    ['Suggested follow-up', c.ai.followUpRecommendation],
                    ['Next action', c.ai.nextAction],
                  ]
                    .filter(([, v]) => v)
                    .map(([k, v]) => (
                      <div key={k}>
                        <dt className="inline text-slate-500">{k}: </dt>
                        <dd className="inline whitespace-pre-wrap text-slate-800">{v}</dd>
                      </div>
                    ))}
                </dl>
              </div>
            )}
            {c.transcript && c.transcript.length > 0 && (
              <details className="mt-2">
                <summary className="cursor-pointer text-sm text-slate-700">Transcript ({c.transcript.length} turns)</summary>
                <ol className="mt-2 space-y-1 text-sm">
                  {c.transcript.map((tr, i) => (
                    <li key={i}>
                      <span className="font-medium text-slate-600">
                        {tr.role === 'agent' ? 'Agent' : tr.role === 'user' ? 'Caller' : tr.role}:{' '}
                      </span>
                      {tr.message}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}
