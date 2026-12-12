'use client';

import { useCallback, useEffect, useState } from 'react';
import { NewTaskForm } from '@/components/tasks/new-task-form';
import { TaskItem } from '@/components/tasks/task-item';
import { useTaskSummary } from '@/components/tasks/use-task-summary';
import { Alert, Button, EmptyState, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Task } from '@/lib/tasks';

const VIEWS = [
  { key: 'overdue', label: 'Overdue', query: { status: 'open', due: 'overdue' }, empty: 'Nothing overdue. Well done.' },
  { key: 'today', label: 'Today', query: { status: 'open', due: 'today' }, empty: 'Nothing else due today.' },
  { key: 'upcoming', label: 'Upcoming', query: { status: 'open', due: 'upcoming' }, empty: 'Nothing scheduled after today.' },
  { key: 'done', label: 'Done', query: { status: 'done' }, empty: 'No finished tasks yet.' },
] as const;
type ViewKey = (typeof VIEWS)[number]['key'];

export default function TasksPage() {
  const { can } = useAuth();
  const summary = useTaskSummary(true);
  const [view, setView] = useState<ViewKey>('today');
  const [whose, setWhose] = useState<'me' | 'all'>('me');
  const [rows, setRows] = useState<Task[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const current = VIEWS.find((v) => v.key === view)!;
  const canSeeTeam = can('task:assign');

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '50', assignee: whose, ...current.query });
        if (after) params.set('cursor', after);
        const page = await api<Page<Task>>(`/tasks?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.hasMore ? page.page.nextCursor : null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load tasks');
      } finally {
        setLoading(false);
      }
    },
    [current, whose],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading state is set by the fetch this effect starts
    void load();
  }, [load]);

  const count = (k: ViewKey) => (summary && whose === 'me' && k !== 'done' ? summary[k] : null);

  return (
    <>
      <PageHeader
        title="Tasks"
        description="Your follow-ups and to-dos. “Today” follows the organization’s timezone."
        actions={can('task:create') && <Button onClick={() => setShowNew((v) => !v)}>{showNew ? 'Close' : 'New task'}</Button>}
      />
      {showNew && (
        <div className="mb-6">
          <NewTaskForm
            onCreated={async () => {
              setShowNew(false);
              await load();
            }}
          />
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Due" className="flex flex-wrap gap-2">
          {VIEWS.map((v) => {
            const n = count(v.key);
            return (
              <button
                key={v.key}
                role="tab"
                aria-selected={view === v.key}
                onClick={() => setView(v.key)}
                className={`rounded-full px-3 py-1 text-sm ${view === v.key ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'}`}
              >
                {v.label}
                {n !== null && n > 0 && <span className={`ml-1.5 ${v.key === 'overdue' && view !== v.key ? 'font-semibold text-red-700' : ''}`}>{n}</span>}
              </button>
            );
          })}
        </div>
        {canSeeTeam && (
          <div className="w-48">
            <label htmlFor="whose" className="sr-only">Whose tasks</label>
            <Select id="whose" value={whose} onChange={(e) => setWhose(e.target.value as 'me' | 'all')}>
              <option value="me">My tasks</option>
              <option value="all">Everyone I manage</option>
            </Select>
          </div>
        )}
      </div>

      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : !error && rows.length === 0 ? (
        <EmptyState title={current.empty} />
      ) : (
        <ul className="space-y-2" aria-busy={loading}>
          {rows.map((t) => (
            <TaskItem key={t.id} task={t} canUpdate={can('task:update')} showAssignee={whose === 'all'} onChanged={() => load()} />
          ))}
        </ul>
      )}
      {cursor && (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" busy={loading} onClick={() => void load(cursor)}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
