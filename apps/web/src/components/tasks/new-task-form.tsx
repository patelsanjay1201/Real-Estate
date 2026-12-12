'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { announceTasksChanged, PRIORITIES, Task, TASK_TYPES } from '@/lib/tasks';
import { localInputToIso } from '@/lib/time';

/** Creates a task for yourself or, with task:assign, for someone in your scope. Optionally tied to a lead. */
export function NewTaskForm({
  leadId,
  leadOwner,
  onCreated,
}: {
  leadId?: string;
  /** On a lead, a task can go only to you or the lead's owner. */
  leadOwner?: { id: string; fullName: string } | null;
  onCreated: (t: Task) => void | Promise<void>;
}) {
  const { can, me } = useAuth();
  const canAssign = can('task:assign');
  const [assignees, setAssignees] = useState<{ id: string; fullName: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prefix = leadId ? 'lt' : 'nt';

  useEffect(() => {
    if (!canAssign || leadId) return;
    api<{ data: { id: string; fullName: string }[] }>('/tasks/assignees')
      .then((r) => setAssignees(r.data))
      .catch(() => setAssignees([]));
  }, [canAssign, leadId]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const dueAt = localInputToIso((f.get('dueAt') as string) || '');
    if (!dueAt) {
      setError('Choose when it is due');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: Task }>('/tasks', {
        method: 'POST',
        json: {
          title: f.get('title'),
          type: f.get('type'),
          priority: f.get('priority'),
          dueAt,
          description: (f.get('description') as string) || undefined,
          assigneeId: (f.get('assigneeId') as string) || undefined,
          leadId,
        },
      });
      form.reset();
      announceTasksChanged();
      await onCreated(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the task');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-3" aria-label="New task">
        <Field label="Task" htmlFor={`${prefix}-title`}>
          <Input id={`${prefix}-title`} name="title" required maxLength={200} placeholder="Call back about the 3 BHK" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Type" htmlFor={`${prefix}-type`}>
            <Select id={`${prefix}-type`} name="type" defaultValue={leadId ? 'CALL' : 'OTHER'}>
              {Object.entries(TASK_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Priority" htmlFor={`${prefix}-priority`}>
            <Select id={`${prefix}-priority`} name="priority" defaultValue="NORMAL">
              {Object.entries(PRIORITIES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Due" htmlFor={`${prefix}-due`}>
            <Input id={`${prefix}-due`} name="dueAt" type="datetime-local" required />
          </Field>
        </div>
        {leadId && leadOwner && leadOwner.id !== me?.membershipId && (
          <Field label="For" htmlFor={`${prefix}-assignee`} hint="A task on a lead goes to you or the lead's owner.">
            <Select id={`${prefix}-assignee`} name="assigneeId" defaultValue={leadOwner.id}>
              <option value={leadOwner.id}>{leadOwner.fullName} (lead owner)</option>
              <option value={me?.membershipId}>Me</option>
            </Select>
          </Field>
        )}
        {!leadId && canAssign && assignees.length > 1 && (
          <Field label="For" htmlFor={`${prefix}-assignee`}>
            <Select id={`${prefix}-assignee`} name="assigneeId" defaultValue={me?.membershipId}>
              {assignees.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.id === me?.membershipId ? `${a.fullName} (me)` : a.fullName}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Details (optional)" htmlFor={`${prefix}-desc`}>
          <textarea id={`${prefix}-desc`} name="description" rows={2} maxLength={4000} className="block w-full rounded-md border border-slate-300 p-2 text-sm" />
        </Field>
        <Button type="submit" busy={busy}>
          Add task
        </Button>
        {error && <Alert>{error}</Alert>}
      </form>
    </Card>
  );
}
