import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { WorkflowEngine } from '../src/modules/workflows/engine.service';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const MIN = 60_000;
let seq = 0;
const phone = () => `+9197${String(40_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;

type Org = Awaited<ReturnType<typeof newOrg>>;

const taskStep = (extra: Record<string, unknown> = {}) => ({
  type: 'create_task',
  title: 'Call {lead_name} from {source}',
  taskType: 'CALL',
  priority: 'HIGH',
  dueInMinutes: 30,
  assignTo: { to: 'owner' },
  ...extra,
});

describe('Workflow builder and engine', () => {
  let t: TestApp;
  let org: Org;
  let other: Org;
  let exec: { membershipId: string; token: string };
  let engine: WorkflowEngine;
  // The engine runs on the test's clock; every tick is later than the last.
  let clock = Date.now() + 60 * MIN;
  const tick = async (advanceMinutes = 1) => {
    clock += advanceMinutes * MIN;
    return engine.tick(new Date(clock));
  };

  async function newLead(token: string, source = 'WEBSITE', extra: Record<string, unknown> = {}) {
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({ source, contact: { fullName: `Lead ${++seq}`, phone: phone() }, ...extra })
      .expect(201);
    return r.body.data.id as string;
  }

  const create = (token: string, body: Record<string, unknown>) => t.http().post(`${api}/workflows`).auth(token, bearer).send(body);

  async function activeWorkflow(o: Org, name: string, definition: Record<string, unknown>) {
    const w = (await create(o.token, { name, definition }).expect(201)).body.data;
    return (await setStatus(o.token, w.id, 'ACTIVE', w.version).expect(200)).body.data as { id: string; version: number };
  }

  const setStatus = (token: string, id: string, status: string, version: number) =>
    t.http().post(`${api}/workflows/${id}/status`).auth(token, bearer).send({ status, version });

  const runsOf = async (o: Org, id: string) =>
    (await t.http().get(`${api}/workflows/${id}/runs`).auth(o.token, bearer).expect(200)).body.data as {
      id: string;
      status: string;
      definitionVersion: number;
      lastError: string | null;
      lead: { id: string } | null;
      steps: { step: number; type: string; status: string; attempts: number; detail: Record<string, unknown>; error: string | null }[];
    }[];

  const tasksOf = (leadId: string) => ownerTx(t, (tx) => tx.task.findMany({ where: { leadId }, orderBy: { createdAt: 'asc' } }));

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    engine = t.app.get(WorkflowEngine);
    org = await newOrg(t, 'wf');
    other = await newOrg(t, 'wf-other');
    exec = await addMember(t, org.token, 'wf', ['sales_executive'], 'exec@wf.test');
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await resetRateLimits();
    // Each test starts with no workflows switched on and no work waiting.
    await ownerTx(t, async (tx) => {
      await tx.workflowRun.updateMany({
        where: { status: 'RUNNING' },
        data: { status: 'CANCELLED', finishedAt: new Date(), resumeAt: null },
      });
      await tx.workflow.updateMany({ where: { status: 'ACTIVE' }, data: { status: 'PAUSED' } });
      await tx.domainEvent.updateMany({ where: { dispatchedAt: null }, data: { dispatchedAt: new Date() } });
    });
  });

  it('describes what the builder can offer', async () => {
    const r = await t.http().get(`${api}/workflows/catalog`).auth(org.token, bearer).expect(200);
    expect(r.body.data.triggers.map((x: { key: string }) => x.key)).toEqual([
      'lead.created',
      'lead.stage_changed',
      'lead.assigned',
      'site_visit.completed',
    ]);
    const stageChanged = r.body.data.triggers.find((x: { key: string }) => x.key === 'lead.stage_changed');
    expect(stageChanged.fields.map((f: { field: string }) => f.field)).toContain('event.to_stage');
    expect(r.body.data.limits).toEqual({ steps: 20, delayMinutes: 43200, dueMinutes: 43200 });
  });

  it('checks a definition and says what is wrong', async () => {
    const bad = await create(org.token, {
      name: 'Bad',
      definition: { trigger: 'lead.created', steps: [{ type: 'delay', minutes: 5 }] },
    }).expect(422);
    expect(bad.body.code).toBe('INVALID_WORKFLOW');
    expect(bad.body.errors).toContain('A workflow cannot end with a wait');
    // Another organization's member, project or an unknown stage are refused.
    const co = await t.http().post(`${api}/companies`).auth(other.token, bearer).send({ name: 'Elsewhere Co' }).expect(201);
    const otherProject = (
      await t
        .http()
        .post(`${api}/projects`)
        .auth(other.token, bearer)
        .send({ companyId: co.body.data.id, name: 'Elsewhere', city: 'Pune' })
        .expect(201)
    ).body.data.id as string;
    const refs = await create(org.token, {
      name: 'Refs',
      definition: {
        trigger: 'lead.created',
        steps: [
          {
            type: 'condition',
            all: [
              { field: 'lead.project', op: 'equals', value: otherProject },
              { field: 'lead.stage', op: 'equals', value: 'no_such_stage' },
            ],
          },
          taskStep({ assignTo: { to: 'member', memberId: other.ownerMembershipId } }),
        ],
      },
    }).expect(422);
    expect(refs.body.errors).toEqual([
      'It names a member who is not an active member of this organization',
      'It names a project that does not exist',
      'Unknown stages: no_such_stage',
    ]);
    await create(org.token, { name: 'x', definition: { trigger: 'lead.created', steps: [taskStep()] }, extra: 1 }).expect(400);
  });

  it('saves a new workflow as a draft that does not run', async () => {
    const r = await create(org.token, {
      name: 'Draft one',
      description: 'Not yet',
      definition: { trigger: 'lead.created', steps: [taskStep()] },
    }).expect(201);
    expect(r.body.data).toMatchObject({
      status: 'DRAFT',
      trigger: 'lead.created',
      triggerLabel: 'A new lead arrives',
      definitionVersion: 1,
      version: 0,
    });
    // F-14: a new-lead call task for the owner repeats the built-in first-call task; it saves, with a warning.
    expect(r.body.data.warnings).toEqual([expect.stringContaining('already gets a first-call task')]);
    await create(org.token, { name: 'Draft one', definition: { trigger: 'lead.created', steps: [taskStep()] } }).expect(409);
    const lead = await newLead(org.token);
    await tick();
    expect(await runsOf(org, r.body.data.id)).toEqual([]);
    expect(await tasksOf(lead)).toEqual([]);
    const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'workflow.created', entityId: r.body.data.id } }));
    expect(audit?.after).toMatchObject({ name: 'Draft one', trigger: 'lead.created', version: 1 });
  });

  it('runs an active workflow on a new lead: checks, a task for the owner and a note, all on the timeline', async () => {
    const w = await activeWorkflow(org, 'Website leads', {
      trigger: 'lead.created',
      steps: [
        {
          type: 'condition',
          all: [
            { field: 'lead.source', op: 'in', value: ['WEBSITE', 'LANDING_PAGE'] },
            { field: 'lead.owner', op: 'is_set' },
          ],
        },
        taskStep(),
        { type: 'add_note', text: 'Welcome flow started by {workflow} for {lead_name}' },
      ],
    });
    const lead = await newLead(exec.token);
    const r = await tick();
    expect(r.started).toBe(1);
    const [run] = await runsOf(org, w.id);
    expect(run).toMatchObject({ status: 'SUCCEEDED', lead: { id: lead }, definitionVersion: 1, lastError: null });
    expect(run.steps.map((s) => [s.type, s.status])).toEqual([
      ['condition', 'SUCCEEDED'],
      ['create_task', 'SUCCEEDED'],
      ['add_note', 'SUCCEEDED'],
    ]);
    expect(run.steps[0].detail).toMatchObject({ passed: true });
    const [task] = await tasksOf(lead);
    expect(task).toMatchObject({ type: 'CALL', priority: 'HIGH', origin: 'SYSTEM', assigneeId: exec.membershipId, status: 'OPEN' });
    expect(task.title).toMatch(/^Call Lead \d+ from Website$/);
    expect(task.dueAt.getTime()).toBe(clock + 30 * MIN);
    const activities = await ownerTx(t, (tx) =>
      tx.leadActivity.findMany({ where: { leadId: lead, type: 'WORKFLOW' }, orderBy: { createdAt: 'asc' } }),
    );
    expect(activities.map((a) => a.body)).toEqual([
      expect.stringMatching(/^Created the task "Call Lead \d+ from Website" for exec$/),
      expect.stringMatching(/^Welcome flow started by Website leads for Lead \d+$/),
    ]);
    expect(activities.every((a) => a.origin === 'SYSTEM' && a.actorId === null)).toBe(true);
    const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'workflow.task_created', entityId: task.id } }));
    expect(audit).toMatchObject({ actorType: 'SYSTEM', organizationId: org.org.id });
    // The lead's next follow-up picks up the new task.
    const l = await t.http().get(`${api}/leads/${lead}`).auth(org.token, bearer).expect(200);
    expect(new Date(l.body.data.nextFollowUpAt).getTime()).toBe(clock + 30 * MIN);
  });

  it('stops when the conditions are not met, and records why', async () => {
    const w = await activeWorkflow(org, 'Only 99acres', {
      trigger: 'lead.created',
      steps: [{ type: 'condition', all: [{ field: 'lead.source', op: 'equals', value: 'PORTAL_99ACRES' }] }, taskStep()],
    });
    const lead = await newLead(org.token, 'WALK_IN');
    await tick();
    const [run] = await runsOf(org, w.id);
    expect(run).toMatchObject({ status: 'SUCCEEDED', lastError: 'Stopped: the conditions were not met' });
    expect(run.steps).toHaveLength(1);
    expect(run.steps[0].detail).toMatchObject({ passed: false, checks: [{ field: 'lead.source', actual: 'WALK_IN', passed: false }] });
    expect(await tasksOf(lead)).toEqual([]);
  });

  it('waits, then emails the owner once', async () => {
    const w = await activeWorkflow(org, 'Nudge after an hour', {
      trigger: 'lead.created',
      steps: [
        { type: 'delay', minutes: 60 },
        { type: 'notify', recipient: { to: 'owner' }, subject: 'Check on {lead_name}', message: '{lead_name} came in an hour ago.' },
      ],
    });
    const sentBefore = t.mail.sent.length;
    const lead = await newLead(exec.token);
    await tick();
    let [run] = await runsOf(org, w.id);
    expect(run.status).toBe('RUNNING');
    expect(run.steps.map((s) => s.type)).toEqual(['delay']);
    await tick(30);
    expect(t.mail.sent.length).toBe(sentBefore);
    await tick(31);
    [run] = await runsOf(org, w.id);
    expect(run.status).toBe('SUCCEEDED');
    expect(run.steps[1]).toMatchObject({
      type: 'notify',
      status: 'SUCCEEDED',
      attempts: 1,
      detail: { to: exec.membershipId, delivered: true },
    });
    const mails = t.mail.sent.slice(sentBefore);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: 'exec@wf.test', subject: expect.stringMatching(/^Check on Lead \d+$/) });
    expect(mails[0].text).toContain('Sent by the workflow "Nudge after an hour"');
    await tick(120);
    expect(t.mail.sent.length).toBe(sentBefore + 1);
    const timeline = await ownerTx(t, (tx) => tx.leadActivity.findFirst({ where: { leadId: lead, type: 'WORKFLOW' } }));
    expect(timeline?.body).toMatch(/^Emailed exec: Check on Lead \d+$/);
  });

  it('starts one run per event, even if the event is dispatched again', async () => {
    const w = await activeWorkflow(org, 'Replay', { trigger: 'lead.created', steps: [{ type: 'add_note', text: 'Hello' }] });
    const lead = await newLead(org.token);
    await tick();
    await ownerTx(t, (tx) => tx.domainEvent.updateMany({ where: { leadId: lead }, data: { dispatchedAt: null } }));
    const again = await tick();
    expect(again.started).toBe(0);
    expect(await runsOf(org, w.id)).toHaveLength(1);
    expect(await ownerTx(t, (tx) => tx.leadActivity.count({ where: { leadId: lead, type: 'WORKFLOW' } }))).toBe(1);
  });

  it('reacts to stage moves and new owners from the pipeline and assignment', async () => {
    const moved = await activeWorkflow(org, 'Contacted', {
      trigger: 'lead.stage_changed',
      steps: [
        {
          type: 'condition',
          all: [
            { field: 'event.to_stage', op: 'equals', value: 'contacted' },
            { field: 'event.from_stage', op: 'equals', value: 'new_inquiry' },
          ],
        },
        { type: 'add_note', text: 'Moved to {stage}' },
      ],
    });
    const assigned = await activeWorkflow(org, 'New owner', {
      trigger: 'lead.assigned',
      steps: [{ type: 'notify', recipient: { to: 'owner' }, subject: 'You now own {lead_name}', message: 'Have a look.' }],
    });
    const lead = await newLead(org.token);
    await t.http().post(`${api}/leads/${lead}/stage`).auth(org.token, bearer).send({ stage: 'contacted' }).expect(200);
    await t.http().post(`${api}/leads/${lead}/assign`).auth(org.token, bearer).send({ ownerId: exec.membershipId }).expect(200);
    const sentBefore = t.mail.sent.length;
    await tick();
    expect((await runsOf(org, moved.id))[0]).toMatchObject({ status: 'SUCCEEDED', lead: { id: lead } });
    expect((await runsOf(org, assigned.id))[0]).toMatchObject({ status: 'SUCCEEDED' });
    expect(t.mail.sent.slice(sentBefore).map((m) => m.to)).toEqual(['exec@wf.test']);
    const events = await ownerTx(t, (tx) => tx.domainEvent.findMany({ where: { leadId: lead }, orderBy: { occurredAt: 'asc' } }));
    expect(events.map((e) => [e.type, e.data])).toEqual([
      ['lead.created', { source: 'WEBSITE', projectId: null, ownerId: org.ownerMembershipId }],
      ['lead.stage_changed', { from: 'new_inquiry', to: 'contacted' }],
      ['lead.assigned', { from: org.ownerMembershipId, to: exec.membershipId }],
    ]);
  });

  it('skips a task when the lead has no owner or is closed, and carries on', async () => {
    const w = await activeWorkflow(org, 'Skips', {
      trigger: 'lead.stage_changed',
      steps: [taskStep(), { type: 'add_note', text: 'Done' }],
    });
    const lead = await newLead(org.token);
    await t
      .http()
      .post(`${api}/leads/${lead}/stage`)
      .auth(org.token, bearer)
      .send({ stage: 'closed_lost', lostReason: 'Budget' })
      .expect(200);
    await tick();
    const [run] = await runsOf(org, w.id);
    expect(run.status).toBe('SUCCEEDED');
    expect(run.steps.map((s) => [s.status, s.detail.reason ?? null])).toEqual([
      ['SKIPPED', 'The lead is closed (Closed lost)'],
      ['SUCCEEDED', null],
    ]);
    expect(await tasksOf(lead)).toEqual([]);
  });

  it('retries a failed action with waits, then fails the run and lets an admin try it again', async () => {
    const w = await activeWorkflow(org, 'Flaky', { trigger: 'lead.created', steps: [taskStep()] });
    const spy = jest.spyOn(engine as unknown as { act: (...a: unknown[]) => Promise<unknown> }, 'act');
    spy.mockRejectedValue(new Error('database hiccup'));
    const lead = await newLead(org.token);
    await tick();
    let [run] = await runsOf(org, w.id);
    expect(run).toMatchObject({ status: 'RUNNING', lastError: 'database hiccup' });
    expect(run.steps[0]).toMatchObject({ status: 'FAILED', attempts: 1, error: 'database hiccup' });
    await tick(); // 1 minute later: second try
    await tick(5); // 5 minutes later: third and last try
    [run] = await runsOf(org, w.id);
    expect(run).toMatchObject({ status: 'FAILED', lastError: 'database hiccup' });
    expect(run.steps[0].attempts).toBe(3);
    expect(await tasksOf(lead)).toEqual([]);
    const failed = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'workflow.run_failed', entityId: run.id } }));
    expect(failed?.actorType).toBe('SYSTEM');
    spy.mockRestore();
    const retried = await t.http().post(`${api}/workflow-runs/${run.id}/retry`).auth(org.token, bearer).expect(200);
    expect(retried.body.data.status).toBe('RUNNING');
    await t.http().post(`${api}/workflow-runs/${run.id}/retry`).auth(org.token, bearer).expect(422);
    await tick();
    [run] = await runsOf(org, w.id);
    expect(run.status).toBe('SUCCEEDED');
    expect(run.steps[0]).toMatchObject({ status: 'SUCCEEDED', attempts: 1, error: null });
    expect(await tasksOf(lead)).toHaveLength(1);
  });

  it('retries an email that could not be sent, and sends it once', async () => {
    const w = await activeWorkflow(org, 'Mail retry', {
      trigger: 'lead.created',
      steps: [{ type: 'notify', recipient: { to: 'owner' }, subject: 'Hi', message: 'Hello' }],
    });
    const send = jest.spyOn(t.mail, 'send').mockRejectedValueOnce(new Error('SMTP down'));
    await newLead(org.token);
    const sentBefore = t.mail.sent.length;
    await tick();
    let [run] = await runsOf(org, w.id);
    expect(run.steps[0]).toMatchObject({ status: 'FAILED', attempts: 1, error: 'SMTP down' });
    await tick();
    [run] = await runsOf(org, w.id);
    expect(run.status).toBe('SUCCEEDED');
    expect(run.steps[0]).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(t.mail.sent.length).toBe(sentBefore + 1);
    send.mockRestore();
  });

  it('never sends an email twice when the process stopped mid-send', async () => {
    const w = await activeWorkflow(org, 'Crash', {
      trigger: 'lead.created',
      steps: [{ type: 'notify', recipient: { to: 'owner' }, subject: 'Hi', message: 'Hello' }],
    });
    // The send never returns, as if the process died while sending.
    const send = jest
      .spyOn(t.mail, 'send')
      .mockImplementationOnce(() => Promise.reject(Object.assign(new Error('killed'), { name: 'Killed' })));
    await newLead(org.token);
    await tick();
    send.mockRestore();
    // Put the run back as a crash would leave it: the step claimed, the lease run out.
    let [run] = await runsOf(org, w.id);
    await ownerTx(t, async (tx) => {
      await tx.workflowStepRun.updateMany({ where: { runId: run.id }, data: { status: 'RUNNING', error: null, finishedAt: null } });
      await tx.workflowRun.update({ where: { id: run.id }, data: { resumeAt: new Date(clock) } });
    });
    const sentBefore = t.mail.sent.length;
    await tick(11);
    [run] = await runsOf(org, w.id);
    expect(run).toMatchObject({ status: 'FAILED', lastError: 'Stopped while sending an email' });
    expect(run.steps[0].error).toMatch(/never sent twice/);
    expect(t.mail.sent.length).toBe(sentBefore);
  });

  it('holds other ticks off while an email is being sent', async () => {
    const w = await activeWorkflow(org, 'Lease', {
      trigger: 'lead.created',
      steps: [{ type: 'notify', recipient: { to: 'owner' }, subject: 'Hi', message: 'Hello' }],
    });
    let release!: () => void;
    const send = jest.spyOn(t.mail, 'send').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ delivered: true });
        }),
    );
    await newLead(org.token);
    const first = tick();
    // Wait until the step is claimed, then tick again while the send is still out.
    for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setTimeout(r, 20));
    await engine.tick(new Date(clock + 2 * MIN));
    release();
    await first;
    const [run] = await runsOf(org, w.id);
    expect(run.status).toBe('SUCCEEDED');
    expect(run.steps[0]).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    send.mockRestore();
  });

  it('cancels waiting runs when paused, starts none while paused, and cannot bring back an archived workflow', async () => {
    const w = await activeWorkflow(org, 'Pausable', {
      trigger: 'lead.created',
      steps: [
        { type: 'delay', minutes: 10 },
        { type: 'add_note', text: 'Later' },
      ],
    });
    await newLead(org.token);
    await tick();
    const paused = await setStatus(org.token, w.id, 'PAUSED', w.version).expect(200);
    const [run] = await runsOf(org, w.id);
    expect(run).toMatchObject({ status: 'CANCELLED', lastError: 'The workflow was paused' });
    await newLead(org.token);
    await tick(20);
    expect(await runsOf(org, w.id)).toHaveLength(1);
    const archived = await setStatus(org.token, w.id, 'ARCHIVED', paused.body.data.version).expect(200);
    await setStatus(org.token, w.id, 'ACTIVE', archived.body.data.version).expect(422);
    await t
      .http()
      .patch(`${api}/workflows/${w.id}`)
      .auth(org.token, bearer)
      .send({ name: 'Renamed', version: archived.body.data.version })
      .expect(422);
    const list = await t.http().get(`${api}/workflows`).auth(org.token, bearer).expect(200);
    expect(list.body.data.map((x: { id: string }) => x.id)).not.toContain(w.id);
    const all = await t.http().get(`${api}/workflows?archived=true`).auth(org.token, bearer).expect(200);
    expect(all.body.data.find((x: { id: string }) => x.id === w.id)).toMatchObject({ status: 'ARCHIVED', runs: { CANCELLED: 1 } });
    const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'workflow.paused', entityId: w.id } }));
    expect(audit?.after).toMatchObject({ status: 'PAUSED', cancelledRuns: 1 });
  });

  it('saves a changed definition as a new version; runs already started keep theirs', async () => {
    const w = await activeWorkflow(org, 'Versioned', {
      trigger: 'lead.created',
      steps: [
        { type: 'delay', minutes: 5 },
        { type: 'add_note', text: 'Version one' },
      ],
    });
    const lead1 = await newLead(org.token);
    await tick();
    const edited = await t
      .http()
      .patch(`${api}/workflows/${w.id}`)
      .auth(org.token, bearer)
      .send({ version: w.version, definition: { trigger: 'lead.created', steps: [{ type: 'add_note', text: 'Version two' }] } })
      .expect(200);
    expect(edited.body.data).toMatchObject({ definitionVersion: 2, status: 'ACTIVE' });
    // The same definition again is not a new version; an old version number is refused.
    const same = await t
      .http()
      .patch(`${api}/workflows/${w.id}`)
      .auth(org.token, bearer)
      .send({
        version: edited.body.data.version,
        definition: { trigger: 'lead.created', steps: [{ type: 'add_note', text: 'Version two' }] },
      })
      .expect(200);
    expect(same.body.data.definitionVersion).toBe(2);
    await t.http().patch(`${api}/workflows/${w.id}`).auth(org.token, bearer).send({ version: w.version, name: 'Old' }).expect(412);
    const lead2 = await newLead(org.token);
    await tick(10);
    const notes = async (lead: string) =>
      (await ownerTx(t, (tx) => tx.leadActivity.findMany({ where: { leadId: lead, type: 'WORKFLOW' } }))).map((a) => a.body);
    expect(await notes(lead1)).toEqual(['Version one']);
    expect(await notes(lead2)).toEqual(['Version two']);
    expect((await runsOf(org, w.id)).map((r) => r.definitionVersion).sort()).toEqual([1, 2]);
  });

  it("keeps each organization's workflows, events and runs to itself", async () => {
    const w = await activeWorkflow(org, 'Mine only', { trigger: 'lead.created', steps: [{ type: 'add_note', text: 'Mine' }] });
    const theirs = await activeWorkflow(other, 'Theirs', { trigger: 'lead.created', steps: [{ type: 'add_note', text: 'Theirs' }] });
    const otherLead = await newLead(other.token);
    await tick();
    expect(await runsOf(org, w.id)).toEqual([]);
    const theirRuns = await runsOf(other, theirs.id);
    expect(theirRuns).toHaveLength(1);
    expect(theirRuns[0].lead?.id).toBe(otherLead);
    for (const req of [
      t.http().get(`${api}/workflows/${theirs.id}`),
      t.http().get(`${api}/workflows/${theirs.id}/runs`),
      t.http().patch(`${api}/workflows/${theirs.id}`).send({ name: 'Mine now', version: theirs.version }),
      t.http().post(`${api}/workflows/${theirs.id}/status`).send({ status: 'PAUSED', version: theirs.version }),
      t.http().post(`${api}/workflow-runs/${theirRuns[0].id}/retry`),
    ])
      await req.auth(org.token, bearer).expect(404);
    const list = await t.http().get(`${api}/workflows?archived=true`).auth(org.token, bearer).expect(200);
    expect(list.body.data.map((x: { name: string }) => x.name)).not.toContain('Theirs');
  });

  it('lets only members with workflow:manage use it', async () => {
    await t.http().get(`${api}/workflows`).auth(exec.token, bearer).expect(403);
    await create(exec.token, { name: 'Nope', definition: { trigger: 'lead.created', steps: [taskStep()] } }).expect(403);
  });

  it('enforces one run per event, finished runs with a finish time, and immutable versions in the database', async () => {
    const w = await activeWorkflow(org, 'Constraints', { trigger: 'lead.created', steps: [{ type: 'add_note', text: 'x' }] });
    await newLead(org.token);
    await tick();
    const [run] = await runsOf(org, w.id);
    const row = await ownerTx(t, (tx) => tx.workflowRun.findUniqueOrThrow({ where: { id: run.id } }));
    await expect(
      ownerTx(t, (tx) =>
        tx.workflowRun.create({
          data: {
            organizationId: row.organizationId,
            workflowId: row.workflowId,
            versionId: row.versionId,
            eventId: row.eventId,
            resumeAt: new Date(),
          },
        }),
      ),
    ).rejects.toThrow(/Unique constraint/);
    await expect(ownerTx(t, (tx) => tx.workflowRun.update({ where: { id: run.id }, data: { finishedAt: null } }))).rejects.toThrow(
      /workflow_runs_finished/,
    );
    // The application role may not change or delete saved versions, or delete events and runs.
    const grants = await t.owner.$queryRaw<{ table_name: string; privilege_type: string }[]>`
      SELECT table_name, privilege_type FROM information_schema.role_table_grants
      WHERE grantee = 'reos_app' AND table_name IN ('workflow_versions', 'domain_events', 'workflow_runs', 'workflows', 'workflow_step_runs')
      ORDER BY table_name, privilege_type`;
    const by = (table: string) => grants.filter((g) => g.table_name === table).map((g) => g.privilege_type);
    expect(by('workflow_versions')).toEqual(['INSERT', 'SELECT']);
    expect(by('workflow_runs')).not.toContain('DELETE');
    expect(by('workflows')).not.toContain('DELETE');
    expect(by('domain_events')).toEqual(['INSERT', 'SELECT']);
  });
});

describe('Workflow authorization matrix', () => {
  let t: TestApp;
  const tokens = new Map<string, string>();
  let workflowId: string;
  let runId: string;
  type Call = { name: string; perm: PermissionKey; ok: number[]; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const def = { trigger: 'lead.created', steps: [{ type: 'add_note', text: 'x' }] };
  let n = 0;
  const cases_: Call[] = [
    {
      name: 'GET /workflows/catalog',
      perm: 'workflow:manage',
      ok: [200],
      run: (tk) => status(t.http().get(`${api}/workflows/catalog`).auth(tk, bearer)),
    },
    { name: 'GET /workflows', perm: 'workflow:manage', ok: [200], run: (tk) => status(t.http().get(`${api}/workflows`).auth(tk, bearer)) },
    {
      name: 'POST /workflows',
      perm: 'workflow:manage',
      ok: [201],
      run: (tk) =>
        status(
          t
            .http()
            .post(`${api}/workflows`)
            .auth(tk, bearer)
            .send({ name: `M ${++n}`, definition: def }),
        ),
    },
    {
      name: 'GET /workflows/:id',
      perm: 'workflow:manage',
      ok: [200],
      run: (tk) => status(t.http().get(`${api}/workflows/${workflowId}`).auth(tk, bearer)),
    },
    // Allowed callers reach the version check with a version that does not match.
    {
      name: 'PATCH /workflows/:id',
      perm: 'workflow:manage',
      ok: [412],
      run: (tk) => status(t.http().patch(`${api}/workflows/${workflowId}`).auth(tk, bearer).send({ name: 'Z', version: 999 })),
    },
    {
      name: 'POST /workflows/:id/status',
      perm: 'workflow:manage',
      ok: [412],
      run: (tk) => status(t.http().post(`${api}/workflows/${workflowId}/status`).auth(tk, bearer).send({ status: 'PAUSED', version: 999 })),
    },
    {
      name: 'GET /workflows/:id/runs',
      perm: 'workflow:manage',
      ok: [200],
      run: (tk) => status(t.http().get(`${api}/workflows/${workflowId}/runs`).auth(tk, bearer)),
    },
    // Allowed callers reach the rule that only failed runs can be retried.
    {
      name: 'POST /workflow-runs/:id/retry',
      perm: 'workflow:manage',
      ok: [422],
      run: (tk) => status(t.http().post(`${api}/workflow-runs/${runId}/retry`).auth(tk, bearer)),
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'wf-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'wf-matrix', [role.key], `${role.key}@wf-matrix.test`)).token);
    }
    const w = (await t.http().post(`${api}/workflows`).auth(owner.token, bearer).send({ name: 'Matrix', definition: def }).expect(201)).body
      .data;
    await t
      .http()
      .post(`${api}/workflows/${w.id}/status`)
      .auth(owner.token, bearer)
      .send({ status: 'ACTIVE', version: w.version })
      .expect(200);
    workflowId = w.id;
    await t
      .http()
      .post(`${api}/leads`)
      .auth(owner.token, bearer)
      .send({ source: 'WEBSITE', contact: { fullName: 'Matrix Lead', phone: phone() } })
      .expect(201);
    await t.app.get(WorkflowEngine).tick(new Date(Date.now() + MIN));
    const runs = await t.http().get(`${api}/workflows/${workflowId}/runs`).auth(owner.token, bearer).expect(200);
    runId = runs.body.data[0].id;
  });
  afterAll(() => t.close());
  beforeEach(() => resetRateLimits());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const c = cases_.find((x) => x.name === name)!;
    const code = await c.run(tokens.get(roleKey)!);
    if (allowed) expect(c.ok).toContain(code);
    else expect(code).toBe(403);
  });
});
