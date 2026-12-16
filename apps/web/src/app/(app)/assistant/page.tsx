'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { AssistantMessage, AssistantStatus, Conversation, leadsIn, STARTERS, TOOL_LABELS, ToolCall } from '@/lib/assistant';
import { useOrgTime } from '@/lib/time';

type Full = Conversation & { messages: AssistantMessage[] };

function DataUsed({ calls }: { calls: ToolCall[] }) {
  if (!calls.length) return <p className="mt-2 text-xs text-slate-500">No data was read for this answer.</p>;
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer text-slate-600 hover:text-slate-900">Data used ({calls.length})</summary>
      <ul className="mt-2 space-y-2">
        {calls.map((c, i) => (
          <li key={i} className="rounded border border-slate-200 bg-slate-50 p-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-800">{TOOL_LABELS[c.name] ?? c.name}</span>
              {!c.ok && <Badge tone="amber">Not used: {(c.result as { message?: string })?.message ?? 'refused'}</Badge>}
              {c.ignored?.length ? <Badge>Ignored: {c.ignored.join(', ')}</Badge> : null}
              <code className="text-slate-500">{JSON.stringify(c.arguments)}</code>
            </div>
            {c.ok && (
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] text-slate-600">
                {JSON.stringify(c.result, null, 1)}
              </pre>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Answer({ m }: { m: AssistantMessage }) {
  const leads = leadsIn(m.toolCalls);
  return (
    <div className="mr-8 rounded-lg border border-slate-200 bg-white p-3">
      <div className="mb-1 flex items-center gap-2">
        <Badge tone={m.status === 'FAILED' ? 'red' : 'neutral'}>{m.status === 'FAILED' ? 'No answer' : 'AI-generated'}</Badge>
        {m.model && <span className="text-xs text-slate-400">{m.model}</span>}
      </div>
      <p className="whitespace-pre-wrap text-sm text-slate-800">{m.content}</p>
      {m.unverified.length > 0 && (
        <p className="mt-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-900" role="note">
          Check before using: {m.unverified.join(', ')} {m.unverified.length === 1 ? 'is' : 'are'} not in the data the assistant read.
        </p>
      )}
      {leads.length > 0 && (
        <p className="mt-2 text-xs text-slate-600">
          Leads:{' '}
          {leads.map((l, i) => (
            <span key={l.id}>
              {i > 0 && ', '}
              <Link className="text-indigo-700 underline hover:text-indigo-900" href={`/leads/${l.id}`}>
                {l.name}
              </Link>
            </span>
          ))}
        </p>
      )}
      {m.status === 'ANSWERED' && <DataUsed calls={m.toolCalls ?? []} />}
    </div>
  );
}

/** Questions about the business, answered by the AI from data the member is allowed to see. */
export default function AssistantPage() {
  const time = useOrgTime();
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [list, setList] = useState<Conversation[]>([]);
  const [current, setCurrent] = useState<Full | null>(null);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(true);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    setList((await api<{ data: Conversation[] }>('/assistant/conversations?limit=50')).data);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [s] = await Promise.all([api<{ data: AssistantStatus }>('/assistant/status'), loadList()]);
        setStatus(s.data);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load the assistant');
      } finally {
        setLoading(false);
      }
    })();
  }, [loadList]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [current?.messages.length]);

  const open = async (id: string) => {
    setError(null);
    try {
      setCurrent((await api<{ data: Full }>(`/assistant/conversations/${id}`)).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not open the conversation');
    }
  };

  const ask = async (text: string) => {
    const q = text.trim();
    if (q.length < 2 || asking) return;
    setAsking(true);
    setError(null);
    try {
      const r = await api<{ data: Full }>(current ? `/assistant/conversations/${current.id}/messages` : '/assistant/conversations', {
        method: 'POST',
        json: { question: q },
      });
      setCurrent((prev) => ({ ...r.data, messages: [...(prev && prev.id === r.data.id ? prev.messages : []), ...r.data.messages] }));
      setQuestion('');
      await loadList();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not ask the question');
    } finally {
      setAsking(false);
    }
  };

  if (loading)
    return (
      <div className="flex justify-center p-12">
        <Spinner />
      </div>
    );

  const starters = STARTERS.filter((s) => status?.tools.includes(s.tool));

  return (
    <div>
      <PageHeader
        title="Assistant"
        description="Ask about your leads, tasks, projects and reports. Answers come from the AI and use only data you are allowed to see. It cannot change anything."
        actions={
          current && (
            <Button variant="secondary" onClick={() => setCurrent(null)}>
              New conversation
            </Button>
          )
        }
      />
      {status && !status.connected && (
        <div className="mb-4">
          <Alert tone="info">
            Not connected. No language model is set up on this server. An administrator can connect a free local model with Ollama
            (LLM_PROVIDER=ollama).
          </Alert>
        </div>
      )}
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
        <Card className="h-fit">
          <h2 className="mb-2 text-sm font-semibold text-slate-800">Your conversations</h2>
          {list.length === 0 ? (
            <p className="text-sm text-slate-500">None yet. They are visible only to you.</p>
          ) : (
            <ul className="space-y-1">
              {list.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => open(c.id)}
                    aria-current={current?.id === c.id ? 'true' : undefined}
                    className={`w-full rounded px-2 py-1.5 text-left text-sm hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 ${current?.id === c.id ? 'bg-slate-100 font-medium' : ''}`}
                  >
                    <span className="block truncate text-slate-800">{c.title}</span>
                    <span className="block text-xs text-slate-500">{time.dateTime(c.updatedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <div className="min-h-[18rem] space-y-3" aria-live="polite">
            {!current || current.messages.length === 0 ? (
              <EmptyState title="Ask a question">
                {starters.length > 0 && status?.connected && (
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    {starters.map((s) => (
                      <Button key={s.question} variant="secondary" onClick={() => ask(s.question)} disabled={asking}>
                        {s.question}
                      </Button>
                    ))}
                  </div>
                )}
              </EmptyState>
            ) : (
              current.messages.map((m) =>
                m.role === 'USER' ? (
                  <div key={m.id} className="ml-8 rounded-lg bg-slate-900 px-3 py-2 text-sm text-white">
                    {m.content}
                  </div>
                ) : (
                  <Answer key={m.id} m={m} />
                ),
              )
            )}
            {asking && (
              <p className="flex items-center gap-2 text-sm text-slate-500">
                <Spinner small /> Reading your data…
              </p>
            )}
            <div ref={end} />
          </div>
          <form
            className="mt-4 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(question);
            }}
          >
            <label htmlFor="question" className="sr-only">
              Your question
            </label>
            <textarea
              id="question"
              rows={2}
              maxLength={1000}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void ask(question);
                }
              }}
              disabled={!status?.connected || asking}
              placeholder={current ? 'Ask a follow-up question' : 'Ask a question'}
              className="flex-1 resize-none rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500 disabled:bg-slate-50"
            />
            <Button type="submit" busy={asking} disabled={!status?.connected || question.trim().length < 2}>
              Ask
            </Button>
          </form>
          <p className="mt-2 text-xs text-slate-500">
            AI answers can be wrong. Numbers the assistant did not find in your data are marked. Up to {status?.questionsPerHour ?? 30}{' '}
            questions an hour.
          </p>
        </Card>
      </div>
    </div>
  );
}
