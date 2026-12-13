'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useOrgTime } from '@/lib/time';

interface Suggestion {
  id: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'SUPERSEDED' | 'INVALID';
  suggestion: { qualification: string; score: number; reasons: string[]; missingInfo: string[]; nextStep: string } | null;
  error: string | null;
  model: string;
  requestedBy: { fullName: string | null };
  decidedBy: { fullName: string | null } | null;
  createdAt: string;
}

const QUAL: Record<string, string> = { QUALIFIED: 'Qualified', UNQUALIFIED: 'Not enough information', DISQUALIFIED: 'Disqualified' };

/**
 * Asks the AI model to qualify the lead. Its answer is a suggestion: the lead changes only when a
 * person accepts it. Hidden when no model is connected and there is nothing to show.
 */
export function AiQualification({ leadId, open, onChanged }: { leadId: string; open: boolean; onChanged: () => Promise<void> }) {
  const { can } = useAuth();
  const time = useOrgTime();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, l] = await Promise.all([
        api<{ data: { connected: boolean } }>('/ai/status'),
        api<{ data: Suggestion[] }>(`/leads/${leadId}/ai-suggestions`),
      ]);
      setConnected(s.data.connected);
      setItems(l.data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load AI suggestions');
    }
  }, [leadId]);

  useEffect(() => {
    // Fetch on mount and when the lead changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function run(key: string, path: string) {
    setBusy(key);
    setError(null);
    try {
      await api(path, { method: 'POST' });
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  }

  if (connected === null && !error) return null;
  if (!connected && !items.length && !error) return null;
  const latest = items[0];
  const canAct = can('lead:update') && open;

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">AI qualification</h2>
        {connected && canAct && (
          <Button
            type="button"
            variant="secondary"
            busy={busy === 'ask'}
            onClick={() => void run('ask', `/leads/${leadId}/ai-suggestions/qualification`)}
          >
            {latest ? 'Ask again' : 'Suggest'}
          </Button>
        )}
      </div>
      {!latest && (
        <p className="text-sm text-slate-500">
          Ask the AI for a suggested qualification and score based on this lead&apos;s details and conversation.
        </p>
      )}
      {latest?.status === 'INVALID' && (
        <Alert>The AI&apos;s last answer was not usable ({latest.error}), so it was set aside. You can ask again.</Alert>
      )}
      {latest && latest.suggestion && (
        <div className="rounded bg-violet-50 p-3 text-sm">
          <p className="mb-2 text-xs font-medium text-violet-800">
            Suggested by the AI ({latest.model}) for {latest.requestedBy.fullName}, {time.dateTime(latest.createdAt)}. Check before
            accepting.
          </p>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Badge
              tone={
                latest.suggestion.qualification === 'QUALIFIED'
                  ? 'green'
                  : latest.suggestion.qualification === 'DISQUALIFIED'
                    ? 'red'
                    : 'neutral'
              }
            >
              {QUAL[latest.suggestion.qualification]}
            </Badge>
            <span className="text-slate-700">Score {latest.suggestion.score} / 100</span>
            {latest.status !== 'PENDING' && (
              <span className="text-xs text-slate-500">
                {latest.status === 'ACCEPTED' ? 'Accepted' : latest.status === 'REJECTED' ? 'Rejected' : 'Replaced'}
                {latest.decidedBy?.fullName && ` by ${latest.decidedBy.fullName}`}
              </span>
            )}
          </div>
          <p className="font-medium text-slate-700">Why</p>
          <ul className="mb-2 list-disc pl-5 text-slate-800">
            {latest.suggestion.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
          {latest.suggestion.missingInfo.length > 0 && (
            <>
              <p className="font-medium text-slate-700">Still to find out</p>
              <ul className="mb-2 list-disc pl-5 text-slate-800">
                {latest.suggestion.missingInfo.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </>
          )}
          <p>
            <span className="font-medium text-slate-700">Suggested next step: </span>
            {latest.suggestion.nextStep}
          </p>
          {latest.status === 'PENDING' && canAct && (
            <div className="mt-3 flex gap-2">
              <Button
                type="button"
                busy={busy === 'accept'}
                onClick={() => void run('accept', `/leads/${leadId}/ai-suggestions/${latest.id}/accept`)}
              >
                Accept qualification and score
              </Button>
              <Button
                type="button"
                variant="secondary"
                busy={busy === 'reject'}
                onClick={() => void run('reject', `/leads/${leadId}/ai-suggestions/${latest.id}/reject`)}
              >
                Reject
              </Button>
            </div>
          )}
        </div>
      )}
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}
