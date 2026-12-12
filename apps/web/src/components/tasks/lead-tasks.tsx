'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { LeadDetail } from '@/lib/leads';
import type { Task } from '@/lib/tasks';
import { NewTaskForm } from './new-task-form';
import { TaskItem } from './task-item';

/** Open tasks on one lead, with a quick way to add another. The lead's next follow-up is its earliest open task. */
export function LeadTasks({ lead, open, onChanged }: { lead: LeadDetail; open: boolean; onChanged: () => Promise<void> }) {
  const { can } = useAuth();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<Page<Task>>(`/tasks?leadId=${lead.id}&assignee=all&status=open&limit=50`);
      setTasks(r.data);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load tasks');
    }
    // The lead's version and follow-up change whenever its tasks may have: refetch then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead.id, lead.version, lead.nextFollowUpAt, lead.owner?.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const changed = async () => {
    setAdding(false);
    await onChanged();
    await load();
  };

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold text-slate-900">Tasks</h2>
        {open && can('task:create') && (
          <Button variant="secondary" onClick={() => setAdding((v) => !v)}>
            {adding ? 'Close' : 'Add task'}
          </Button>
        )}
      </div>
      {adding && (
        <div className="mb-3">
          <NewTaskForm leadId={lead.id} leadOwner={can('task:assign') ? lead.owner : null} onCreated={changed} />
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {!tasks && !error ? (
        <Spinner />
      ) : tasks && tasks.length === 0 ? (
        <p className="text-sm text-slate-500">{open ? 'No open tasks. Set a follow-up or add a task.' : 'This lead is closed.'}</p>
      ) : (
        <ul className="space-y-2">
          {tasks?.map((t) => (
            <TaskItem key={t.id} task={t} canUpdate={can('task:update')} showLead={false} showAssignee onChanged={changed} />
          ))}
        </ul>
      )}
    </Card>
  );
}
