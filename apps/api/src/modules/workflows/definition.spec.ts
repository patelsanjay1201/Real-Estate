import { builtInOverlaps, check, evaluate, fill, type Facts } from './definition';

const task = {
  type: 'create_task',
  title: 'Call {lead_name}',
  taskType: 'CALL',
  priority: 'HIGH',
  dueInMinutes: 60,
  assignTo: { to: 'owner' },
};

describe('workflow definitions', () => {
  it('accepts a valid definition and lists what it refers to', () => {
    const r = check({
      trigger: 'lead.stage_changed',
      steps: [
        {
          type: 'condition',
          all: [
            { field: 'event.to_stage', op: 'equals', value: 'qualified' },
            { field: 'lead.project', op: 'in', value: ['p1'] },
          ],
        },
        { type: 'delay', minutes: 30 },
        task,
        { type: 'notify', recipient: { to: 'member', memberId: 'm1' }, subject: 'Hi', message: 'Lead {lead_name}' },
      ],
    });
    expect(r.errors).toEqual([]);
    expect([...r.refs.stages]).toEqual(['qualified']);
    expect([...r.refs.projects]).toEqual(['p1']);
    expect([...r.refs.members]).toEqual(['m1']);
  });

  it('explains what is wrong in plain words', () => {
    expect(check(null).errors).toEqual(['The definition must be an object']);
    expect(check({ trigger: 'nope', steps: [] }).errors).toEqual([expect.stringContaining('Choose a trigger'), 'Add at least one step']);
    const r = check({
      trigger: 'lead.created',
      steps: [
        { type: 'condition', all: [{ field: 'event.to_stage', op: 'equals', value: 'x' }] },
        { type: 'delay', minutes: 0 },
        { ...task, assignTo: { to: 'anyone' }, extra: 1 },
        { type: 'run_sql', sql: 'drop table' },
        { type: 'delay', minutes: 5 },
      ],
    });
    expect(r.errors).toEqual([
      'Step 1, check 1: "Moved to stage" is not available for this trigger',
      'Step 2: wait between 1 minute and 30 days',
      'Step 3: unknown fields extra',
      'Step 3: it must go to the lead owner or a chosen member',
      'Step 4: unknown step type "run_sql"',
      'A workflow cannot end with a wait',
    ]);
    expect(check({ trigger: 'lead.created', steps: [{ type: 'delay', minutes: 5 }] }).errors).toContain(
      'Add at least one action (create a task, add a note or send an email)',
    );
    expect(check({ trigger: 'lead.created', steps: Array(21).fill(task) }).errors).toEqual(['A workflow can have at most 20 steps']);
    expect(
      check({
        trigger: 'site_visit.completed',
        steps: [{ type: 'condition', all: [{ field: 'event.interest', op: 'equals', value: 'MAYBE' }] }, task],
      }).errors,
    ).toEqual(['Step 1, check 1: interest is one of HOT, WARM, COLD, NOT_INTERESTED']);
  });

  it('evaluates conditions', () => {
    const facts: Facts = {
      'lead.source': 'PORTAL_99ACRES',
      'lead.project': null,
      'lead.stage': 'qualified',
      'lead.owner': 'm1',
      'event.from_stage': null,
      'event.to_stage': null,
      'event.interest': null,
    };
    expect(evaluate({ field: 'lead.source', op: 'equals', value: 'PORTAL_99ACRES' }, facts)).toBe(true);
    expect(evaluate({ field: 'lead.source', op: 'not_equals', value: 'PORTAL_99ACRES' }, facts)).toBe(false);
    expect(evaluate({ field: 'lead.stage', op: 'in', value: ['new_inquiry', 'qualified'] }, facts)).toBe(true);
    expect(evaluate({ field: 'lead.project', op: 'in', value: ['p1'] }, facts)).toBe(false);
    expect(evaluate({ field: 'lead.project', op: 'not_in', value: ['p1'] }, facts)).toBe(true);
    expect(evaluate({ field: 'lead.project', op: 'is_not_set' }, facts)).toBe(true);
    expect(evaluate({ field: 'lead.owner', op: 'is_set' }, facts)).toBe(true);
  });

  it('fills placeholders and leaves unknown ones visible', () => {
    expect(fill('Call {lead_name} about {project} {oops}', { lead_name: 'Asha', project: 'Riverside' })).toBe(
      'Call Asha about Riverside {oops}',
    );
  });
});

describe('builtInOverlaps (F-14)', () => {
  const call = {
    type: 'create_task',
    title: 'Call {lead_name}',
    taskType: 'CALL',
    priority: 'HIGH',
    dueInMinutes: 30,
    assignTo: { to: 'owner' },
  } as const;
  it('warns when a new-lead workflow gives the owner a second first-call task', () => {
    expect(builtInOverlaps({ trigger: 'lead.created', steps: [call] })).toEqual([
      expect.stringMatching(/^Step 1: every new lead already gets a first-call task/),
    ]);
  });
  it('stays quiet for a later follow-up, another assignee, another task type or another trigger', () => {
    expect(builtInOverlaps({ trigger: 'lead.created', steps: [{ type: 'delay', minutes: 1440 }, call] })).toEqual([]);
    expect(builtInOverlaps({ trigger: 'lead.created', steps: [{ ...call, assignTo: { to: 'member', memberId: 'm' } }] })).toEqual([]);
    expect(builtInOverlaps({ trigger: 'lead.created', steps: [{ ...call, taskType: 'DOCUMENT' }] })).toEqual([]);
    expect(builtInOverlaps({ trigger: 'lead.assigned', steps: [call] })).toEqual([]);
  });
});
