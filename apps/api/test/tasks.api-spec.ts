import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { dayBounds } from '../src/common/zoned-time';
import { addMember, createTestApp, newOrg, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `97${String(10_000_000 + ++seq * 7919).slice(-8)}`;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

type Org = Awaited<ReturnType<typeof newOrg>>;

function newLead(t: TestApp, token: string, body: Record<string, unknown> = {}) {
  return t
    .http()
    .post(`${api}/leads`)
    .auth(token, bearer)
    .send({ source: 'WEBSITE', contact: { fullName: 'Asha Rao', phone: phone() }, ...body });
}

function newTask(t: TestApp, token: string, body: Record<string, unknown> = {}) {
  return t
    .http()
    .post(`${api}/tasks`)
    .auth(token, bearer)
    .send({ title: 'Send brochure', dueAt: inHours(48), ...body });
}

describe('Tasks and follow-ups', () => {
  let t: TestApp;
  let org: Org;
  const tk: Record<string, string> = {};
  const mid: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'tasks');
    tk.owner = org.token;
    mid.owner = org.ownerMembershipId;
    for (const [name, role] of [
      ['admin', 'org_admin'],
      ['manager', 'sales_manager'],
      ['execA', 'sales_executive'],
      ['execB', 'sales_executive'],
      ['finance', 'finance'],
    ]) {
      const m = await addMember(t, org.token, 'tasks', [role], `${name.toLowerCase()}@tasks.test`);
      tk[name] = m.token;
      mid[name] = m.membershipId;
    }
  });
  afterAll(() => t.close());

  describe('own tasks', () => {
    it('creates a task for yourself by default and lists it as open', async () => {
      const res = await newTask(t, tk.execA, { type: 'CALL', priority: 'HIGH' }).expect(201);
      expect(res.body.data).toMatchObject({
        title: 'Send brochure',
        type: 'CALL',
        priority: 'HIGH',
        status: 'OPEN',
        origin: 'HUMAN',
        assignee: { id: mid.execA },
        lead: null,
        version: 0,
      });
      const list = await t.http().get(`${api}/tasks`).auth(tk.execA, bearer).expect(200);
      expect(list.body.data.map((x: { id: string }) => x.id)).toContain(res.body.data.id);
    });

    it('rejects a blank title, a bad date and unknown fields', async () => {
      await newTask(t, tk.execA, { title: '   ' }).expect(400);
      await newTask(t, tk.execA, { dueAt: 'tomorrow' }).expect(400);
      await newTask(t, tk.execA, { organizationId: org.org.id }).expect(400);
      await t.http().get(`${api}/tasks?assignee=x' OR 1=1`).auth(tk.execA, bearer).expect(400);
    });

    it('completes a task with an outcome, refuses to complete it twice, and reopens it', async () => {
      const id = (await newTask(t, tk.execA).expect(201)).body.data.id;
      const done = await t.http().post(`${api}/tasks/${id}/complete`).auth(tk.execA, bearer).send({ outcome: 'Sent on email' }).expect(200);
      expect(done.body.data).toMatchObject({ status: 'DONE', outcome: 'Sent on email', completedById: mid.execA });
      expect(done.body.data.completedAt).toBeTruthy();
      const again = await t.http().post(`${api}/tasks/${id}/complete`).auth(tk.execA, bearer).send({}).expect(422);
      expect(again.body.code).toBe('TASK_CLOSED');
      const edit = await t.http().patch(`${api}/tasks/${id}`).auth(tk.execA, bearer).send({ title: 'x' }).expect(422);
      expect(edit.body.code).toBe('TASK_CLOSED');
      const reopened = await t.http().post(`${api}/tasks/${id}/reopen`).auth(tk.execA, bearer).expect(200);
      expect(reopened.body.data).toMatchObject({ status: 'OPEN', outcome: null, completedAt: null });
    });

    it('needs a reason to cancel', async () => {
      const id = (await newTask(t, tk.execA).expect(201)).body.data.id;
      await t.http().post(`${api}/tasks/${id}/cancel`).auth(tk.execA, bearer).send({}).expect(400);
      const res = await t.http().post(`${api}/tasks/${id}/cancel`).auth(tk.execA, bearer).send({ reason: 'Not needed' }).expect(200);
      expect(res.body.data).toMatchObject({ status: 'CANCELLED', outcome: 'Not needed' });
      const cancelled = await t.http().get(`${api}/tasks?status=cancelled`).auth(tk.execA, bearer).expect(200);
      expect(cancelled.body.data.map((x: { id: string }) => x.id)).toContain(id);
    });

    it('uses optimistic locking on edits', async () => {
      const task = (await newTask(t, tk.execA).expect(201)).body.data;
      await t
        .http()
        .patch(`${api}/tasks/${task.id}`)
        .auth(tk.execA, bearer)
        .set('If-Match', String(task.version))
        .send({ priority: 'URGENT' })
        .expect(200);
      const stale = await t
        .http()
        .patch(`${api}/tasks/${task.id}`)
        .auth(tk.execA, bearer)
        .set('If-Match', String(task.version))
        .send({ priority: 'LOW' });
      expect(stale.status).toBe(412);
    });

    it('records every change in the audit log', async () => {
      const id = (await newTask(t, tk.execA).expect(201)).body.data.id;
      await t.http().post(`${api}/tasks/${id}/complete`).auth(tk.execA, bearer).send({}).expect(200);
      const audit = await t.http().get(`${api}/audit-logs?entityId=${id}`).auth(tk.owner, bearer).expect(200);
      expect(audit.body.data.map((a: { action: string }) => a.action).sort()).toEqual(['task.completed', 'task.created']);
    });
  });

  describe('due buckets in the organization timezone', () => {
    it('splits open tasks into overdue, today and upcoming, and the summary agrees', async () => {
      const m = await addMember(t, org.token, 'tasks', ['sales_executive'], 'buckets@tasks.test');
      const tz = (await t.http().get(`${api}/organization`).auth(tk.owner, bearer).expect(200)).body.data.timezone as string;
      const { end } = dayBounds(tz, new Date());
      const overdue = (await newTask(t, m.token, { dueAt: inHours(-2) }).expect(201)).body.data.id;
      const upcoming = (await newTask(t, m.token, { dueAt: new Date(end.getTime() + 60_000).toISOString() }).expect(201)).body.data.id;
      const todayDue = new Date(Math.min(end.getTime() - 60_000, Date.now() + 60_000 * 30));
      const today =
        todayDue.getTime() > Date.now() ? (await newTask(t, m.token, { dueAt: todayDue.toISOString() }).expect(201)).body.data.id : null;

      const ids = async (due: string) =>
        (await t.http().get(`${api}/tasks?due=${due}`).auth(m.token, bearer).expect(200)).body.data.map((x: { id: string }) => x.id);
      expect(await ids('overdue')).toEqual([overdue]);
      expect(await ids('upcoming')).toEqual([upcoming]);
      expect(await ids('today')).toEqual(today ? [today] : []);
      const summary = await t.http().get(`${api}/tasks/summary`).auth(m.token, bearer).expect(200);
      expect(summary.body.data).toEqual({ overdue: 1, today: today ? 1 : 0, upcoming: 1 });
    });

    it('moves the end of "today" when the organization changes timezone', async () => {
      const m = await addMember(t, org.token, 'tasks', ['sales_executive'], 'tz@tasks.test');
      const now = new Date();
      const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata', 'UTC'];
      const ends = zones.map((z) => ({ z, end: dayBounds(z, now).end.getTime() })).sort((a, b) => a.end - b.end);
      const early = ends[0];
      const late = ends[ends.length - 1];
      const due = new Date((early.end + late.end) / 2).toISOString();
      const id = (await newTask(t, m.token, { dueAt: due }).expect(201)).body.data.id;
      const bucket = async (zone: string) => {
        await t.http().patch(`${api}/organization`).auth(tk.owner, bearer).send({ timezone: zone }).expect(200);
        const today = await t.http().get(`${api}/tasks?due=today`).auth(m.token, bearer).expect(200);
        return today.body.data.some((x: { id: string }) => x.id === id) ? 'today' : 'upcoming';
      };
      const original = (await t.http().get(`${api}/organization`).auth(tk.owner, bearer).expect(200)).body.data.timezone;
      try {
        expect(await bucket(early.z)).toBe('upcoming');
        expect(await bucket(late.z)).toBe('today');
      } finally {
        await t.http().patch(`${api}/organization`).auth(tk.owner, bearer).send({ timezone: original }).expect(200);
      }
    });
  });

  describe('assigning and scope', () => {
    let teamTask: string;
    beforeAll(async () => {
      const co = await t.http().post(`${api}/companies`).auth(tk.owner, bearer).send({ name: 'Tasks Co' }).expect(201);
      const br = await t
        .http()
        .post(`${api}/branches`)
        .auth(tk.owner, bearer)
        .send({ companyId: co.body.data.id, name: 'Main' })
        .expect(201);
      const dept = await t
        .http()
        .post(`${api}/departments`)
        .auth(tk.owner, bearer)
        .send({ branchId: br.body.data.id, name: 'Sales' })
        .expect(201);
      const team = await t
        .http()
        .post(`${api}/teams`)
        .auth(tk.owner, bearer)
        .send({ departmentId: dept.body.data.id, name: 'Team T', managerId: mid.manager })
        .expect(201);
      await t.http().post(`${api}/teams/${team.body.data.id}/members`).auth(tk.owner, bearer).send({ membershipId: mid.execA }).expect(204);
      teamTask = (await newTask(t, tk.execA, { title: 'Team task' }).expect(201)).body.data.id;
    });

    it('stops a sales executive from giving tasks to others', async () => {
      await newTask(t, tk.execA, { assigneeId: mid.execB }).expect(403);
    });

    it('lets a manager assign within the team only, and only to people who can see tasks', async () => {
      const ok = await newTask(t, tk.manager, { assigneeId: mid.execA }).expect(201);
      expect(ok.body.data.assignee.id).toBe(mid.execA);
      expect((await newTask(t, tk.manager, { assigneeId: mid.execB }).expect(422)).body.code).toBe('INVALID_ASSIGNEE');
      expect((await newTask(t, tk.admin, { assigneeId: mid.finance }).expect(201)).body.data.assignee.id).toBe(mid.finance);
      const list = await t.http().get(`${api}/tasks/assignees`).auth(tk.manager, bearer).expect(200);
      expect(list.body.data.map((m: { id: string }) => m.id).sort()).toEqual([mid.execA, mid.manager].sort());
    });

    it('shows a manager their team’s tasks and hides others as not found', async () => {
      await t.http().get(`${api}/tasks/${teamTask}`).auth(tk.manager, bearer).expect(200);
      const theirs = (await newTask(t, tk.execB).expect(201)).body.data.id;
      await t.http().get(`${api}/tasks/${theirs}`).auth(tk.execA, bearer).expect(404);
      await t.http().get(`${api}/tasks/${theirs}`).auth(tk.manager, bearer).expect(404);
      await t.http().post(`${api}/tasks/${theirs}/complete`).auth(tk.execA, bearer).send({}).expect(404);
      await t.http().get(`${api}/tasks/${theirs}`).auth(tk.admin, bearer).expect(200);
      const all = await t.http().get(`${api}/tasks?assignee=all&limit=200`).auth(tk.manager, bearer).expect(200);
      const people = new Set(all.body.data.map((x: { assignee: { id: string } }) => x.assignee.id));
      expect([...people].every((p) => p === mid.execA || p === mid.manager)).toBe(true);
    });

    it('keeps a task visible to the person who handed it out', async () => {
      const id = (await newTask(t, tk.admin, { assigneeId: mid.execB }).expect(201)).body.data.id;
      await t.http().get(`${api}/tasks/${id}`).auth(tk.execB, bearer).expect(200);
      await t.http().get(`${api}/tasks/${id}`).auth(tk.admin, bearer).expect(200);
    });
  });

  describe('lead follow-ups', () => {
    it('turns a follow-up time on a new lead into one system task for the owner', async () => {
      const due = inHours(5);
      const lead = (await newLead(t, tk.execA, { nextFollowUpAt: due }).expect(201)).body.data;
      expect(new Date(lead.nextFollowUpAt).toISOString()).toBe(due);
      const tasks = await t.http().get(`${api}/tasks?leadId=${lead.id}`).auth(tk.execA, bearer).expect(200);
      expect(tasks.body.data).toHaveLength(1);
      expect(tasks.body.data[0]).toMatchObject({
        title: 'Follow up with Asha Rao',
        type: 'FOLLOW_UP',
        origin: 'SYSTEM',
        assignee: { id: mid.execA },
        lead: { id: lead.id, name: 'Asha Rao' },
      });
    });

    it('moves the same task when the follow-up changes, and cancels it when cleared', async () => {
      const lead = (await newLead(t, tk.execA, { nextFollowUpAt: inHours(5) }).expect(201)).body.data;
      const later = inHours(30);
      await t.http().patch(`${api}/leads/${lead.id}`).auth(tk.execA, bearer).send({ nextFollowUpAt: later }).expect(200);
      const ten = inHours(10);
      await t
        .http()
        .post(`${api}/leads/${lead.id}/activities`)
        .auth(tk.execA, bearer)
        .send({ type: 'CALL_LOGGED', outcome: 'CALLBACK_REQUESTED', nextFollowUpAt: ten })
        .expect(201);
      const open = await t.http().get(`${api}/tasks?leadId=${lead.id}`).auth(tk.execA, bearer).expect(200);
      expect(open.body.data).toHaveLength(1);
      expect(open.body.data[0].dueAt).toBe(ten);
      const cleared = await t.http().patch(`${api}/leads/${lead.id}`).auth(tk.execA, bearer).send({ nextFollowUpAt: null }).expect(200);
      expect(cleared.body.data.nextFollowUpAt).toBeNull();
      expect((await t.http().get(`${api}/tasks?leadId=${lead.id}`).auth(tk.execA, bearer).expect(200)).body.data).toHaveLength(0);
    });

    it('keeps the lead’s next follow-up at its earliest open task, and logs completed tasks on the timeline', async () => {
      const lead = (await newLead(t, tk.execA, { nextFollowUpAt: inHours(24) }).expect(201)).body.data;
      const soon = inHours(2);
      const call = (await newTask(t, tk.execA, { leadId: lead.id, type: 'CALL', title: 'Call back', dueAt: soon }).expect(201)).body.data;
      let fresh = (await t.http().get(`${api}/leads/${lead.id}`).auth(tk.execA, bearer).expect(200)).body.data;
      expect(new Date(fresh.nextFollowUpAt).toISOString()).toBe(soon);
      await t.http().post(`${api}/tasks/${call.id}/complete`).auth(tk.execA, bearer).send({ outcome: 'Wants 3 BHK' }).expect(200);
      fresh = (await t.http().get(`${api}/leads/${lead.id}`).auth(tk.execA, bearer).expect(200)).body.data;
      expect(new Date(fresh.nextFollowUpAt).getTime()).toBeGreaterThan(Date.parse(soon));
      const tl = await t.http().get(`${api}/leads/${lead.id}/activities`).auth(tk.execA, bearer).expect(200);
      expect(tl.body.data[0]).toMatchObject({ type: 'TASK_COMPLETED', body: 'Wants 3 BHK', data: { title: 'Call back' } });
    });

    it('allows only one open system follow-up per lead, even on reopen', async () => {
      const lead = (await newLead(t, tk.execA, { nextFollowUpAt: inHours(5) }).expect(201)).body.data;
      const first = (await t.http().get(`${api}/tasks?leadId=${lead.id}`).auth(tk.execA, bearer).expect(200)).body.data[0];
      await t.http().post(`${api}/tasks/${first.id}/complete`).auth(tk.execA, bearer).send({}).expect(200);
      await t
        .http()
        .patch(`${api}/leads/${lead.id}`)
        .auth(tk.execA, bearer)
        .send({ nextFollowUpAt: inHours(8) })
        .expect(200);
      const r = await t.http().post(`${api}/tasks/${first.id}/reopen`).auth(tk.execA, bearer).expect(422);
      expect(r.body.code).toBe('FOLLOW_UP_EXISTS');
    });

    it('hands open tasks to the new owner when a lead is reassigned', async () => {
      const lead = (await newLead(t, tk.execA, { nextFollowUpAt: inHours(5) }).expect(201)).body.data;
      await newTask(t, tk.execA, { leadId: lead.id }).expect(201);
      await t.http().post(`${api}/leads/${lead.id}/assign`).auth(tk.admin, bearer).send({ ownerId: mid.execB }).expect(200);
      const tasks = await t.http().get(`${api}/tasks?leadId=${lead.id}&assignee=all`).auth(tk.admin, bearer).expect(200);
      expect(tasks.body.data).toHaveLength(2);
      expect(tasks.body.data.every((x: { assignee: { id: string } }) => x.assignee.id === mid.execB)).toBe(true);
    });

    it('cancels open tasks when the lead is closed, and refuses new ones', async () => {
      const lead = (await newLead(t, tk.execA, { nextFollowUpAt: inHours(5) }).expect(201)).body.data;
      const closed = await t
        .http()
        .post(`${api}/leads/${lead.id}/stage`)
        .auth(tk.execA, bearer)
        .send({ stage: 'closed_lost', lostReason: 'Bought elsewhere' })
        .expect(200);
      expect(closed.body.data.nextFollowUpAt).toBeNull();
      const all = await t.http().get(`${api}/tasks?leadId=${lead.id}&status=all`).auth(tk.execA, bearer).expect(200);
      expect(all.body.data).toHaveLength(1);
      expect(all.body.data[0]).toMatchObject({ status: 'CANCELLED', outcome: expect.stringContaining('Closed lost') });
      expect((await newTask(t, tk.execA, { leadId: lead.id }).expect(422)).body.code).toBe('LEAD_CLOSED');
      const r = await t.http().post(`${api}/tasks/${all.body.data[0].id}/reopen`).auth(tk.execA, bearer).expect(422);
      expect(r.body.code).toBe('LEAD_CLOSED');
      const act = await t
        .http()
        .post(`${api}/leads/${lead.id}/activities`)
        .auth(tk.execA, bearer)
        .send({ type: 'NOTE', body: 'x', nextFollowUpAt: inHours(3) })
        .expect(422);
      expect(act.body.code).toBe('LEAD_CLOSED');
    });

    it('gives lead tasks only to the lead owner or yourself, so nobody sees a customer outside their scope', async () => {
      const lead = (await newLead(t, tk.execA).expect(201)).body.data.id;
      const bad = await newTask(t, tk.admin, { leadId: lead, assigneeId: mid.execB }).expect(422);
      expect(bad.body.code).toBe('ASSIGNEE_NOT_LEAD_OWNER');
      await newTask(t, tk.admin, { leadId: lead, assigneeId: mid.execA }).expect(201);
      const mine = (await newTask(t, tk.admin, { leadId: lead }).expect(201)).body.data.id;
      const move = await t.http().patch(`${api}/tasks/${mine}`).auth(tk.admin, bearer).send({ assigneeId: mid.execB }).expect(422);
      expect(move.body.code).toBe('ASSIGNEE_NOT_LEAD_OWNER');
    });

    it('refuses tasks on leads outside your scope', async () => {
      const theirs = (await newLead(t, tk.execB).expect(201)).body.data.id;
      expect((await newTask(t, tk.execA, { leadId: theirs }).expect(422)).body.code).toBe('UNKNOWN_LEAD');
    });
  });

  describe('tenant isolation', () => {
    let other: Org;
    let theirTask: string;
    let theirLead: string;
    let theirMember: string;
    beforeAll(async () => {
      other = await newOrg(t, 'tasks-other');
      theirLead = (await newLead(t, other.token).expect(201)).body.data.id;
      theirTask = (await newTask(t, other.token, { leadId: theirLead }).expect(201)).body.data.id;
      theirMember = other.ownerMembershipId;
    });

    it.each([
      ['get', () => `tasks/${theirTask}`, undefined],
      ['patch', () => `tasks/${theirTask}`, { title: 'Hijack' }],
      ['post', () => `tasks/${theirTask}/complete`, {}],
      ['post', () => `tasks/${theirTask}/cancel`, { reason: 'Hijack' }],
      ['post', () => `tasks/${theirTask}/reopen`, undefined],
    ] as const)('%s %s of another tenant returns 404', async (method, path, body) => {
      const res = await t.http()[method](`${api}/${path()}`).auth(tk.owner, bearer).send(body);
      expect(res.status).toBe(404);
    });

    it('never lists another tenant’s tasks and rejects their leads and members', async () => {
      const list = await t.http().get(`${api}/tasks?assignee=all&status=all&limit=200`).auth(tk.owner, bearer).expect(200);
      expect(JSON.stringify(list.body)).not.toContain(theirTask);
      const byMember = await t.http().get(`${api}/tasks?assignee=${theirMember}`).auth(tk.owner, bearer).expect(200);
      expect(byMember.body.data).toHaveLength(0);
      expect((await newTask(t, tk.owner, { leadId: theirLead }).expect(422)).body.code).toBe('UNKNOWN_LEAD');
      expect((await newTask(t, tk.owner, { assigneeId: theirMember }).expect(422)).body.code).toBe('INVALID_ASSIGNEE');
    });
  });
});

/** Every seeded role against every task endpoint, generated from the permission catalog. */
describe('Tasks authorization matrix', () => {
  let t: TestApp;
  let ownerTask: string;
  const tokens = new Map<string, string>();
  const memberIds = new Map<string, string>();

  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const taskFor = async (token: string) => {
    const r = await newTask(t, token);
    return r.status === 201 ? (r.body.data.id as string) : ownerTask;
  };
  const calls: Call[] = [
    { name: 'GET /tasks', perm: 'task:read', run: async (tk) => (await t.http().get(`${api}/tasks`).auth(tk, bearer)).status },
    {
      name: 'GET /tasks/summary',
      perm: 'task:read',
      run: async (tk) => (await t.http().get(`${api}/tasks/summary`).auth(tk, bearer)).status,
    },
    { name: 'POST /tasks', perm: 'task:create', run: async (tk) => (await newTask(t, tk)).status },
    {
      name: 'GET /tasks/assignees',
      perm: 'task:create',
      run: async (tk) => (await t.http().get(`${api}/tasks/assignees`).auth(tk, bearer)).status,
    },
    {
      name: 'PATCH /tasks/:id',
      perm: 'task:update',
      run: async (tk) =>
        (
          await t
            .http()
            .patch(`${api}/tasks/${await taskFor(tk)}`)
            .auth(tk, bearer)
            .send({ priority: 'HIGH' })
        ).status,
    },
    {
      name: 'POST /tasks/:id/complete',
      perm: 'task:update',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/tasks/${await taskFor(tk)}/complete`)
            .auth(tk, bearer)
            .send({})
        ).status,
    },
    {
      name: 'POST /tasks (for someone else)',
      perm: 'task:assign',
      run: async (tk) => {
        const target = tk === tokens.get('org_owner') ? memberIds.get('org_admin') : memberIds.get('org_owner');
        const status = (await newTask(t, tk, { assigneeId: target })).status;
        // A manager with nobody in scope yet passes the permission check and is refused on scope (422).
        return status === 422 ? 200 : status;
      },
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'tasks-matrix');
    tokens.set('org_owner', owner.token);
    memberIds.set('org_owner', owner.ownerMembershipId);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      const m = await addMember(t, owner.token, 'tasks-matrix', [role.key], `${role.key}@tasks-matrix.test`);
      tokens.set(role.key, m.token);
      memberIds.set(role.key, m.membershipId);
    }
    ownerTask = (await newTask(t, owner.token).expect(201)).body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, role.permissions.includes(call.perm)] as const));

  it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
    const status = await calls.find((c) => c.name === callName)!.run(tokens.get(roleKey)!);
    if (allowed) expect(status).toBeLessThan(400);
    else expect(status).toBe(403);
  });
});
