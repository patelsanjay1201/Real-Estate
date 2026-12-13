export type TaskStatus = 'OPEN' | 'DONE' | 'CANCELLED';
export type TaskPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export interface Task {
  id: string;
  title: string;
  description: string | null;
  type: string;
  priority: TaskPriority;
  status: TaskStatus;
  dueAt: string;
  origin: 'HUMAN' | 'SYSTEM' | 'AI_SUGGESTED' | string;
  assignee: { id: string; fullName: string };
  lead: { id: string; name: string; phone: string; stage: string } | null;
  createdById: string;
  completedAt: string | null;
  completedById: string | null;
  outcome: string | null;
  /** Set when the task belongs to a site visit: it changes through the visit, on the lead's page. */
  siteVisitId: string | null;
  createdAt: string;
  version: number;
}

export interface TaskSummary {
  overdue: number;
  today: number;
  upcoming: number;
}

export const TASK_TYPES: Record<string, string> = {
  FOLLOW_UP: 'Follow-up',
  CALL: 'Call',
  WHATSAPP: 'WhatsApp',
  EMAIL: 'Email',
  MEETING: 'Meeting',
  SITE_VISIT: 'Site visit',
  DOCUMENT: 'Document',
  OTHER: 'Other',
};

export const PRIORITIES: Record<TaskPriority, string> = { LOW: 'Low', NORMAL: 'Normal', HIGH: 'High', URGENT: 'Urgent' };

export const priorityTone = (p: TaskPriority) => (p === 'URGENT' ? 'red' : p === 'HIGH' ? 'amber' : 'neutral');

/** "in 3h", "2d overdue": how far a due time is from now. */
export function dueText(iso: string): string {
  const mins = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  const abs = Math.abs(mins);
  const span = abs < 60 ? `${abs}m` : abs < 1440 ? `${Math.round(abs / 60)}h` : `${Math.round(abs / 1440)}d`;
  return mins < 0 ? `${span} overdue` : `in ${span}`;
}

/** Tells the sidebar badge and overview card to refetch after a task changes. */
export const TASKS_CHANGED = 'reos:tasks-changed';
export const announceTasksChanged = () => window.dispatchEvent(new Event(TASKS_CHANGED));

/** True once the due time has passed. */
export const isPast = (iso: string) => new Date(iso).getTime() < Date.now();
