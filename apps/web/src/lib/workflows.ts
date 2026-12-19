/** Types and plain-language labels for the workflow builder (Milestone 5.4). */

export type WorkflowStatus = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
export type Recipient = { to: 'owner' } | { to: 'member'; memberId: string };
export interface Condition {
  field: string;
  op: string;
  value?: string | string[];
}
export type Step =
  | { type: 'condition'; all: Condition[] }
  | { type: 'delay'; minutes: number }
  | {
      type: 'create_task';
      title: string;
      description?: string;
      taskType: string;
      priority: string;
      dueInMinutes: number;
      assignTo: Recipient;
    }
  | { type: 'add_note'; text: string }
  | { type: 'notify'; recipient: Recipient; subject: string; message: string };
export interface Definition {
  trigger: string;
  steps: Step[];
}

export interface Workflow {
  id: string;
  name: string;
  description: string | null;
  trigger: string;
  triggerLabel: string;
  status: WorkflowStatus;
  definition: Definition | null;
  definitionVersion: number | null;
  /** Saved steps that repeat a built-in automation, such as the first-call task. */
  warnings: string[];
  createdBy: { fullName: string };
  updatedAt: string;
  version: number;
  runs?: Partial<Record<RunStatus, number>>;
}

export type RunStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
export interface RunStep {
  step: number;
  type: Step['type'];
  status: 'RUNNING' | 'SUCCEEDED' | 'SKIPPED' | 'FAILED';
  attempts: number;
  detail: Record<string, unknown> | null;
  error: string | null;
  finishedAt: string | null;
}
export interface Run {
  id: string;
  status: RunStatus;
  definitionVersion: number;
  event: { type: string; occurredAt: string };
  lead: { id: string; fullName: string } | null;
  nextStep: number | null;
  resumeAt: string | null;
  lastError: string | null;
  startedAt: string;
  finishedAt: string | null;
  steps: RunStep[];
}

export interface Catalog {
  triggers: { key: string; label: string; fields: { field: string; label: string; kind: string }[] }[];
  operators: string[];
  sources: string[];
  interests: string[];
  taskTypes: string[];
  taskPriorities: string[];
  placeholders: string[];
  limits: { steps: number; delayMinutes: number; dueMinutes: number };
}

export const STATUS_LABEL: Record<WorkflowStatus, string> = { DRAFT: 'Draft', ACTIVE: 'On', PAUSED: 'Paused', ARCHIVED: 'Archived' };
export const STATUS_TONE: Record<WorkflowStatus, 'neutral' | 'green' | 'amber' | 'red'> = {
  DRAFT: 'neutral',
  ACTIVE: 'green',
  PAUSED: 'amber',
  ARCHIVED: 'neutral',
};
export const RUN_LABEL: Record<RunStatus, string> = { RUNNING: 'Running', SUCCEEDED: 'Finished', FAILED: 'Failed', CANCELLED: 'Cancelled' };
export const RUN_TONE: Record<RunStatus, 'neutral' | 'green' | 'amber' | 'red'> = {
  RUNNING: 'amber',
  SUCCEEDED: 'green',
  FAILED: 'red',
  CANCELLED: 'neutral',
};

export const STEP_LABEL: Record<Step['type'], string> = {
  condition: 'Only continue if',
  delay: 'Wait',
  create_task: 'Create a task',
  add_note: 'Add a note to the lead',
  notify: 'Send an email to a team member',
};

export const OP_LABEL: Record<string, string> = {
  equals: 'is',
  not_equals: 'is not',
  in: 'is one of',
  not_in: 'is none of',
  is_set: 'is set',
  is_not_set: 'is not set',
};

export const TASK_TYPE_LABEL: Record<string, string> = {
  FOLLOW_UP: 'Follow-up',
  CALL: 'Call',
  WHATSAPP: 'WhatsApp',
  EMAIL: 'Email',
  MEETING: 'Meeting',
  DOCUMENT: 'Document',
  OTHER: 'Other',
};
export const PRIORITY_LABEL: Record<string, string> = { LOW: 'Low', NORMAL: 'Normal', HIGH: 'High', URGENT: 'Urgent' };
export const INTEREST_LABEL: Record<string, string> = { HOT: 'Hot', WARM: 'Warm', COLD: 'Cold', NOT_INTERESTED: 'Not interested' };

/** "2 hours", "3 days", "45 minutes". */
export function duration(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? '' : 's'}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? '' : 's'}`;
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export function newStep(type: Step['type']): Step {
  switch (type) {
    case 'condition':
      return { type, all: [{ field: 'lead.source', op: 'equals', value: 'WEBSITE' }] };
    case 'delay':
      return { type, minutes: 60 };
    case 'create_task':
      return { type, title: 'Call {lead_name}', taskType: 'CALL', priority: 'NORMAL', dueInMinutes: 60, assignTo: { to: 'owner' } };
    case 'add_note':
      return { type, text: 'Workflow {workflow} ran for {lead_name}.' };
    case 'notify':
      return { type, recipient: { to: 'owner' }, subject: 'About {lead_name}', message: 'Please look at {lead_name} ({project}).' };
  }
}
