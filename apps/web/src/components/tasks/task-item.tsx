'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Alert, Badge, Button, Input } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { announceTasksChanged, dueText, isPast, PRIORITIES, priorityTone, Task, TASK_TYPES } from '@/lib/tasks';
import { useOrgTime } from '@/lib/time';

/** One task with its actions: mark done (with what happened), cancel (with a reason), or reopen. */
export function TaskItem({
  task,
  canUpdate,
  showLead = true,
  showAssignee = false,
  onChanged,
}: {
  task: Task;
  canUpdate: boolean;
  showLead?: boolean;
  showAssignee?: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const time = useOrgTime();
  const [mode, setMode] = useState<'idle' | 'done' | 'cancel'>('idle');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = task.status === 'OPEN';
  const overdue = open && isPast(task.dueAt);
  const inputId = `task-${task.id}-text`;

  async function run(path: string, json?: unknown) {
    setBusy(true);
    setError(null);
    try {
      await api(`/tasks/${task.id}/${path}`, { method: 'POST', json });
      setMode('idle');
      setText('');
      announceTasksChanged();
      await onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not update the task');
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-md border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className={`text-sm font-medium ${open ? 'text-slate-900' : 'text-slate-500 line-through'}`}>{task.title}</p>
          <p className="mt-0.5 text-xs text-slate-500">
            {TASK_TYPES[task.type] ?? task.type} · due {time.dateTime(task.dueAt)}
            {open && <span className={overdue ? 'font-medium text-red-700' : ''}> ({dueText(task.dueAt)})</span>}
            {showAssignee && <> · {task.assignee.fullName}</>}
            {task.origin === 'SYSTEM' && <> · automatic</>}
          </p>
          {showLead && task.lead && (
            <p className="mt-0.5 text-xs">
              <Link href={`/leads/${task.lead.id}`} className="text-slate-700 underline">
                {task.lead.name}
              </Link>{' '}
              <span className="text-slate-500">
                ·{' '}
                {task.lead.phone.includes('*') ? (
                  <span title="Masked for your role">{task.lead.phone}</span>
                ) : (
                  <a href={`tel:${task.lead.phone}`} className="hover:underline">
                    {task.lead.phone}
                  </a>
                )}{' '}
                · {task.lead.stage}
              </span>
            </p>
          )}
          {task.description && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600">{task.description}</p>}
          {!open && task.outcome && (
            <p className="mt-1 text-sm text-slate-600">
              {task.status === 'DONE' ? 'Outcome' : 'Cancelled'}: {task.outcome}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {task.priority !== 'NORMAL' && <Badge tone={priorityTone(task.priority)}>{PRIORITIES[task.priority]}</Badge>}
          {overdue && <Badge tone="red">Overdue</Badge>}
          {task.status === 'DONE' && <Badge tone="green">Done</Badge>}
          {task.status === 'CANCELLED' && <Badge>Cancelled</Badge>}
          {task.siteVisitId && task.lead && (
            <Link href={`/leads/${task.lead.id}#site-visits`} className="text-sm font-medium text-slate-700 underline">
              {open ? 'Record the visit' : 'See the visit'}
            </Link>
          )}
          {canUpdate && open && mode === 'idle' && !task.siteVisitId && (
            <>
              <Button variant="secondary" onClick={() => setMode('done')} aria-label={`Mark "${task.title}" done`}>
                Done
              </Button>
              <Button variant="secondary" onClick={() => setMode('cancel')} aria-label={`Cancel "${task.title}"`}>
                Cancel
              </Button>
            </>
          )}
          {canUpdate && !open && !task.siteVisitId && (
            <Button variant="secondary" busy={busy} onClick={() => void run('reopen')} aria-label={`Reopen "${task.title}"`}>
              Reopen
            </Button>
          )}
        </div>
      </div>
      {mode !== 'idle' && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void (mode === 'done' ? run('complete', { outcome: text || undefined }) : run('cancel', { reason: text }));
          }}
        >
          <div className="min-w-56 flex-1">
            <label htmlFor={inputId} className="mb-1 block text-xs font-medium text-slate-700">
              {mode === 'done' ? 'What happened? (optional)' : 'Why cancel?'}
            </label>
            <Input
              id={inputId}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              required={mode === 'cancel'}
              minLength={mode === 'cancel' ? 3 : undefined}
              maxLength={mode === 'cancel' ? 500 : 2000}
            />
          </div>
          <Button type="submit" busy={busy} variant={mode === 'cancel' ? 'danger' : 'primary'}>
            {mode === 'done' ? 'Mark done' : 'Cancel task'}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setMode('idle')}>
            Back
          </Button>
        </form>
      )}
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
    </li>
  );
}
