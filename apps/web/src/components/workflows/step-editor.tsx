'use client';

import { Field, Input, Select } from '@/components/ui';
import { SOURCES } from '@/lib/leads';
import { Catalog, Condition, duration, INTEREST_LABEL, OP_LABEL, PRIORITY_LABEL, Recipient, Step, TASK_TYPE_LABEL } from '@/lib/workflows';

export interface Options {
  catalog: Catalog;
  trigger: string;
  members: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  stages: { key: string; name: string }[];
}

/** The choices for a condition's value, by what the field holds. */
function choices(kind: string, o: Options): [string, string][] {
  switch (kind) {
    case 'source':
      return o.catalog.sources.map((s) => [s, SOURCES[s] ?? s]);
    case 'project':
      return o.projects.map((p) => [p.id, p.name]);
    case 'stage':
      return o.stages.map((s) => [s.key, s.name]);
    case 'member':
      return o.members.map((m) => [m.id, m.name]);
    case 'interest':
      return o.catalog.interests.map((i) => [i, INTEREST_LABEL[i] ?? i]);
    default:
      return [];
  }
}

function ConditionRow({
  c,
  id,
  o,
  onChange,
  onRemove,
}: {
  c: Condition;
  id: string;
  o: Options;
  onChange: (c: Condition) => void;
  onRemove?: () => void;
}) {
  const fields = o.catalog.triggers.find((t) => t.key === o.trigger)?.fields ?? [];
  const field = fields.find((f) => f.field === c.field) ?? fields[0];
  const opts = field ? choices(field.kind, o) : [];
  const multi = c.op === 'in' || c.op === 'not_in';
  const noValue = c.op === 'is_set' || c.op === 'is_not_set';
  const setOp = (op: string) => {
    if (op === 'is_set' || op === 'is_not_set') onChange({ field: c.field, op });
    else if (op === 'in' || op === 'not_in')
      onChange({ field: c.field, op, value: Array.isArray(c.value) ? c.value : c.value ? [c.value] : opts[0] ? [opts[0][0]] : [] });
    else onChange({ field: c.field, op, value: Array.isArray(c.value) ? c.value[0] : (c.value ?? opts[0]?.[0] ?? '') });
  };
  return (
    <div className="flex flex-wrap items-start gap-2">
      <label className="sr-only" htmlFor={`${id}-field`}>
        Field
      </label>
      <Select
        id={`${id}-field`}
        value={field?.field ?? ''}
        onChange={(e) => {
          const f = fields.find((x) => x.field === e.target.value)!;
          const first = choices(f.kind, o)[0]?.[0] ?? '';
          onChange({ field: f.field, op: 'equals', value: first });
        }}
      >
        {fields.map((f) => (
          <option key={f.field} value={f.field}>
            {f.label}
          </option>
        ))}
      </Select>
      <label className="sr-only" htmlFor={`${id}-op`}>
        Comparison
      </label>
      <Select id={`${id}-op`} value={c.op} onChange={(e) => setOp(e.target.value)}>
        {o.catalog.operators.map((op) => (
          <option key={op} value={op}>
            {OP_LABEL[op] ?? op}
          </option>
        ))}
      </Select>
      {!noValue && (
        <>
          <label className="sr-only" htmlFor={`${id}-value`}>
            Value
          </label>
          <Select
            id={`${id}-value`}
            multiple={multi}
            size={multi ? Math.min(6, Math.max(3, opts.length)) : undefined}
            value={multi ? (Array.isArray(c.value) ? c.value : []) : ((c.value as string) ?? '')}
            onChange={(e) =>
              onChange({
                ...c,
                value: multi ? Array.from(e.target.selectedOptions).map((x) => x.value) : e.target.value,
              })
            }
          >
            {opts.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </Select>
        </>
      )}
      {onRemove && (
        <button type="button" className="text-xs text-red-700 underline" onClick={onRemove}>
          Remove check
        </button>
      )}
    </div>
  );
}

function RecipientPicker({
  r,
  id,
  label,
  o,
  onChange,
}: {
  r: Recipient;
  id: string;
  label: string;
  o: Options;
  onChange: (r: Recipient) => void;
}) {
  return (
    <Field label={label} htmlFor={id}>
      <Select
        id={id}
        value={r.to === 'owner' ? 'owner' : r.memberId}
        onChange={(e) => onChange(e.target.value === 'owner' ? { to: 'owner' } : { to: 'member', memberId: e.target.value })}
      >
        <option value="owner">The lead&apos;s owner</option>
        {o.members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** "60" minutes as a number and a unit the person picks. */
function MinutesInput({
  id,
  label,
  value,
  min,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  onChange: (n: number) => void;
}) {
  const unit = value % 1440 === 0 && value > 0 ? 1440 : value % 60 === 0 && value > 0 ? 60 : 1;
  return (
    <Field label={label} htmlFor={id} hint={duration(value)}>
      <div className="flex gap-2">
        <Input
          id={id}
          type="number"
          min={min}
          value={value / unit}
          onChange={(e) => onChange(Math.max(min, Math.round(Number(e.target.value) || 0)) * unit)}
          className="w-28"
        />
        <Select aria-label={`${label} unit`} value={unit} onChange={(e) => onChange((value / unit) * Number(e.target.value))}>
          <option value={1}>minutes</option>
          <option value={60}>hours</option>
          <option value={1440}>days</option>
        </Select>
      </div>
    </Field>
  );
}

/** The fields of one step. */
export function StepEditor({ step, id, o, onChange }: { step: Step; id: string; o: Options; onChange: (s: Step) => void }) {
  switch (step.type) {
    case 'condition':
      return (
        <div className="space-y-2">
          <p className="text-xs text-slate-500">All of these must be true. If not, the workflow stops here for this lead.</p>
          {step.all.map((c, i) => (
            <ConditionRow
              key={i}
              id={`${id}-c${i}`}
              c={c}
              o={o}
              onChange={(nc) => onChange({ ...step, all: step.all.map((x, j) => (j === i ? nc : x)) })}
              onRemove={step.all.length > 1 ? () => onChange({ ...step, all: step.all.filter((_, j) => j !== i) }) : undefined}
            />
          ))}
          {step.all.length < 10 && (
            <button
              type="button"
              className="text-xs text-indigo-700 underline"
              onClick={() => onChange({ ...step, all: [...step.all, { field: 'lead.owner', op: 'is_set' }] })}
            >
              Add another check
            </button>
          )}
        </div>
      );
    case 'delay':
      return (
        <MinutesInput
          id={`${id}-wait`}
          label="Wait for"
          value={step.minutes}
          min={1}
          onChange={(minutes) => onChange({ ...step, minutes })}
        />
      );
    case 'create_task':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Task title" htmlFor={`${id}-title`}>
            <Input id={`${id}-title`} value={step.title} maxLength={200} onChange={(e) => onChange({ ...step, title: e.target.value })} />
          </Field>
          <RecipientPicker
            id={`${id}-to`}
            label="Assign to"
            r={step.assignTo}
            o={o}
            onChange={(assignTo) => onChange({ ...step, assignTo })}
          />
          <Field label="Type" htmlFor={`${id}-type`}>
            <Select id={`${id}-type`} value={step.taskType} onChange={(e) => onChange({ ...step, taskType: e.target.value })}>
              {o.catalog.taskTypes.map((t) => (
                <option key={t} value={t}>
                  {TASK_TYPE_LABEL[t] ?? t}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Priority" htmlFor={`${id}-priority`}>
            <Select id={`${id}-priority`} value={step.priority} onChange={(e) => onChange({ ...step, priority: e.target.value })}>
              {o.catalog.taskPriorities.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABEL[p] ?? p}
                </option>
              ))}
            </Select>
          </Field>
          <MinutesInput
            id={`${id}-due`}
            label="Due after"
            value={step.dueInMinutes}
            min={0}
            onChange={(dueInMinutes) => onChange({ ...step, dueInMinutes })}
          />
        </div>
      );
    case 'add_note':
      return (
        <Field label="Note" htmlFor={`${id}-note`}>
          <textarea
            id={`${id}-note`}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            rows={2}
            maxLength={2000}
            value={step.text}
            onChange={(e) => onChange({ ...step, text: e.target.value })}
          />
        </Field>
      );
    case 'notify':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <RecipientPicker
            id={`${id}-to`}
            label="Send to"
            r={step.recipient}
            o={o}
            onChange={(recipient) => onChange({ ...step, recipient })}
          />
          <Field label="Subject" htmlFor={`${id}-subject`}>
            <Input
              id={`${id}-subject`}
              value={step.subject}
              maxLength={200}
              onChange={(e) => onChange({ ...step, subject: e.target.value })}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Message" htmlFor={`${id}-message`}>
              <textarea
                id={`${id}-message`}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                rows={3}
                maxLength={4000}
                value={step.message}
                onChange={(e) => onChange({ ...step, message: e.target.value })}
              />
            </Field>
          </div>
        </div>
      );
  }
}
