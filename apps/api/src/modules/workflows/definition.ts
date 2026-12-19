import { TRIGGER_TYPES, type TriggerType } from './events';

/**
 * A workflow definition is plain JSON (ADR 0027): a trigger and ordered steps. This file checks
 * its shape, evaluates conditions and fills in message templates. It has no database access, so it
 * is unit-tested on its own; references to members, projects and stages are checked by the service.
 */

export const MAX_STEPS = 20;
export const MAX_DELAY_MINUTES = 30 * 24 * 60;
export const MAX_DUE_MINUTES = 30 * 24 * 60;

export const TASK_TYPES = ['FOLLOW_UP', 'CALL', 'WHATSAPP', 'EMAIL', 'MEETING', 'DOCUMENT', 'OTHER'] as const;
export const TASK_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export const OPS = ['equals', 'not_equals', 'in', 'not_in', 'is_set', 'is_not_set'] as const;
export type Op = (typeof OPS)[number];

/** What a condition can look at. Lead fields are read fresh when the step runs; event fields come from the event. */
export const FIELDS = {
  'lead.source': { label: 'Lead source', kind: 'source', triggers: TRIGGER_TYPES },
  'lead.project': { label: 'Lead project', kind: 'project', triggers: TRIGGER_TYPES },
  'lead.stage': { label: 'Lead stage (now)', kind: 'stage', triggers: TRIGGER_TYPES },
  'lead.owner': { label: 'Lead owner', kind: 'member', triggers: TRIGGER_TYPES },
  'event.from_stage': { label: 'Moved from stage', kind: 'stage', triggers: ['lead.stage_changed'] },
  'event.to_stage': { label: 'Moved to stage', kind: 'stage', triggers: ['lead.stage_changed'] },
  'event.interest': { label: 'Visit interest', kind: 'interest', triggers: ['site_visit.completed'] },
} as const satisfies Record<string, { label: string; kind: string; triggers: readonly TriggerType[] }>;
export type Field = keyof typeof FIELDS;
export type FieldKind = (typeof FIELDS)[Field]['kind'];

export const INTERESTS = ['HOT', 'WARM', 'COLD', 'NOT_INTERESTED'] as const;

export interface Condition {
  field: Field;
  op: Op;
  /** One value for equals/not_equals, a list for in/not_in, nothing for is_set/is_not_set. */
  value?: string | string[];
}

export type Recipient = { to: 'owner' } | { to: 'member'; memberId: string };

export type Step =
  | { type: 'condition'; all: Condition[] }
  | { type: 'delay'; minutes: number }
  | {
      type: 'create_task';
      title: string;
      description?: string;
      taskType: (typeof TASK_TYPES)[number];
      priority: (typeof TASK_PRIORITIES)[number];
      dueInMinutes: number;
      assignTo: Recipient;
    }
  | { type: 'add_note'; text: string }
  | { type: 'notify'; recipient: Recipient; subject: string; message: string };
export type StepType = Step['type'];

export interface Definition {
  trigger: TriggerType;
  steps: Step[];
}

/** Placeholders a title, note or message may use. Filled from the lead when the step runs. */
export const PLACEHOLDERS = ['{lead_name}', '{project}', '{stage}', '{owner}', '{source}', '{workflow}'] as const;

/** References the service must check against the organization's data. */
export interface References {
  members: Set<string>;
  projects: Set<string>;
  stages: Set<string>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).filter((k) => !keys.includes(k));

/**
 * Checks a definition's shape. Returns the problems in plain words (empty when it is valid) and the
 * ids and keys it mentions, so the caller can check those exist.
 */
export function check(raw: unknown): { errors: string[]; definition?: Definition; refs: References } {
  const errors: string[] = [];
  const refs: References = { members: new Set(), projects: new Set(), stages: new Set() };
  if (!isObj(raw)) return { errors: ['The definition must be an object'], refs };
  const extra = only(raw, ['trigger', 'steps']);
  if (extra.length) errors.push(`Unknown fields: ${extra.join(', ')}`);
  const trigger = raw.trigger as TriggerType;
  if (!TRIGGER_TYPES.includes(trigger)) errors.push(`Choose a trigger: ${TRIGGER_TYPES.join(', ')}`);
  const steps = raw.steps;
  if (!Array.isArray(steps) || steps.length === 0) errors.push('Add at least one step');
  else if (steps.length > MAX_STEPS) errors.push(`A workflow can have at most ${MAX_STEPS} steps`);
  else {
    steps.forEach((s, i) => checkStep(s, `Step ${i + 1}`, trigger, errors, refs));
    if (!steps.some((s) => isObj(s) && ['create_task', 'add_note', 'notify'].includes(s.type as string)))
      errors.push('Add at least one action (create a task, add a note or send an email)');
    if (isObj(steps[steps.length - 1]) && (steps[steps.length - 1] as Record<string, unknown>).type === 'delay')
      errors.push('A workflow cannot end with a wait');
  }
  return errors.length ? { errors, refs } : { errors, definition: raw as unknown as Definition, refs };
}

function checkRecipient(r: unknown, at: string, errors: string[], refs: References) {
  if (!isObj(r)) return errors.push(`${at}: choose who it goes to`);
  if (r.to === 'owner' && only(r, ['to']).length === 0) return;
  if (r.to === 'member' && typeof r.memberId === 'string' && only(r, ['to', 'memberId']).length === 0) {
    refs.members.add(r.memberId);
    return;
  }
  errors.push(`${at}: it must go to the lead owner or a chosen member`);
}

function checkStep(s: unknown, at: string, trigger: TriggerType, errors: string[], refs: References) {
  if (!isObj(s)) return errors.push(`${at}: must be an object`);
  const allowed: Record<string, string[]> = {
    condition: ['type', 'all'],
    delay: ['type', 'minutes'],
    create_task: ['type', 'title', 'description', 'taskType', 'priority', 'dueInMinutes', 'assignTo'],
    add_note: ['type', 'text'],
    notify: ['type', 'recipient', 'subject', 'message'],
  };
  const keys = allowed[s.type as string];
  if (!keys) return errors.push(`${at}: unknown step type "${String(s.type)}"`);
  const extra = only(s, keys);
  if (extra.length) errors.push(`${at}: unknown fields ${extra.join(', ')}`);
  switch (s.type) {
    case 'condition':
      if (!Array.isArray(s.all) || s.all.length === 0 || s.all.length > 10) errors.push(`${at}: add 1 to 10 checks`);
      else s.all.forEach((c, j) => checkCondition(c, `${at}, check ${j + 1}`, trigger, errors, refs));
      break;
    case 'delay':
      if (!int(s.minutes, 1, MAX_DELAY_MINUTES)) errors.push(`${at}: wait between 1 minute and 30 days`);
      break;
    case 'create_task':
      if (!str(s.title, 200)) errors.push(`${at}: the task needs a title (up to 200 characters)`);
      if (s.description !== undefined && (typeof s.description !== 'string' || s.description.length > 2000))
        errors.push(`${at}: the description can be up to 2,000 characters`);
      if (!TASK_TYPES.includes(s.taskType as never)) errors.push(`${at}: choose a task type`);
      if (!TASK_PRIORITIES.includes(s.priority as never)) errors.push(`${at}: choose a priority`);
      if (!int(s.dueInMinutes, 0, MAX_DUE_MINUTES)) errors.push(`${at}: the task is due between now and 30 days later`);
      checkRecipient(s.assignTo, at, errors, refs);
      break;
    case 'add_note':
      if (!str(s.text, 2000)) errors.push(`${at}: the note needs text (up to 2,000 characters)`);
      break;
    case 'notify':
      checkRecipient(s.recipient, at, errors, refs);
      if (!str(s.subject, 200)) errors.push(`${at}: the email needs a subject (up to 200 characters)`);
      if (!str(s.message, 4000)) errors.push(`${at}: the email needs a message (up to 4,000 characters)`);
      break;
  }
}

function checkCondition(c: unknown, at: string, trigger: TriggerType, errors: string[], refs: References) {
  if (!isObj(c)) return errors.push(`${at}: must be an object`);
  const extra = only(c, ['field', 'op', 'value']);
  if (extra.length) errors.push(`${at}: unknown fields ${extra.join(', ')}`);
  const f = FIELDS[c.field as Field] as (typeof FIELDS)[Field] | undefined;
  if (!f) return errors.push(`${at}: unknown field "${String(c.field)}"`);
  if (!(f.triggers as readonly string[]).includes(trigger)) return errors.push(`${at}: "${f.label}" is not available for this trigger`);
  if (!OPS.includes(c.op as Op)) return errors.push(`${at}: unknown comparison "${String(c.op)}"`);
  const op = c.op as Op;
  let values: string[] = [];
  if (op === 'is_set' || op === 'is_not_set') {
    if (c.value !== undefined) errors.push(`${at}: "${op}" takes no value`);
    return;
  }
  if (op === 'in' || op === 'not_in') {
    if (!Array.isArray(c.value) || c.value.length === 0 || c.value.length > 50 || !c.value.every((v) => str(v, 100)))
      return errors.push(`${at}: choose one or more values`);
    values = c.value as string[];
  } else {
    if (!str(c.value, 100)) return errors.push(`${at}: choose a value`);
    values = [c.value as string];
  }
  if (f.kind === 'member') values.forEach((v) => refs.members.add(v));
  if (f.kind === 'project') values.forEach((v) => refs.projects.add(v));
  if (f.kind === 'stage') values.forEach((v) => refs.stages.add(v));
  if (f.kind === 'interest' && !values.every((v) => INTERESTS.includes(v as never)))
    errors.push(`${at}: interest is one of ${INTERESTS.join(', ')}`);
}

/** The values a condition compares against, when the step runs. Null means not set. */
export type Facts = Record<Field, string | null>;

export function evaluate(c: Condition, facts: Facts): boolean {
  const v = facts[c.field];
  switch (c.op) {
    case 'is_set':
      return v !== null;
    case 'is_not_set':
      return v === null;
    case 'equals':
      return v === c.value;
    case 'not_equals':
      return v !== c.value;
    case 'in':
      return v !== null && (c.value as string[]).includes(v);
    case 'not_in':
      return v === null || !(c.value as string[]).includes(v);
  }
}

/** Fills {placeholders}. Unknown ones are left as they are, so a typo shows instead of vanishing. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in values ? values[k] : m));
}

/**
 * Steps that repeat something the app already does on its own (fix list F-14). These are warnings,
 * not errors: the workflow still saves, and the builder shows them so nobody gets two tasks for one job.
 */
export function builtInOverlaps(def: Definition): string[] {
  const warnings: string[] = [];
  if (def.trigger !== 'lead.created') return warnings;
  let waited = false;
  def.steps.forEach((s, i) => {
    if (s.type === 'delay') waited = true;
    if (s.type === 'create_task' && !waited && (s.taskType === 'CALL' || s.taskType === 'FOLLOW_UP') && s.assignTo.to === 'owner') {
      warnings.push(
        `Step ${i + 1}: every new lead already gets a first-call task for its owner, due at the response deadline. ` +
          'This step gives the owner a second call task for the same lead. Remove it, or add a wait before it so it becomes a later follow-up.',
      );
    }
  });
  return warnings;
}
