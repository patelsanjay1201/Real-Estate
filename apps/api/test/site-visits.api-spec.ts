import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
let seq = 0;
const phone = () => `+9199${String(10_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

type Org = Awaited<ReturnType<typeof newOrg>>;

async function project(t: TestApp, token: string, name: string) {
  const co = await t
    .http()
    .post(`${api}/companies`)
    .auth(token, bearer)
    .send({ name: `${name} Co` })
    .expect(201);
  const p = await t.http().post(`${api}/projects`).auth(token, bearer).send({ companyId: co.body.data.id, name, city: 'Pune' }).expect(201);
  return p.body.data.id as string;
}

describe('Site visits', () => {
  let t: TestApp;
  let org: Org;
  let other: Org;
  let exec: { membershipId: string; token: string };
  let exec2: { membershipId: string; token: string };
  let crm: { membershipId: string; token: string };
  let riverside: string;
  let hills: string;
  let otherProject: string;

  /** A lead owned by `owner` (a token), optionally qualified for a project so the pipeline allows a visit. */
  async function lead(token: string, o: { qualifiedFor?: string; email?: string; name?: string } = {}) {
    const res = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({
        source: 'WALK_IN',
        contact: { fullName: o.name ?? `Visitor ${++seq}`, phone: phone(), ...(o.email ? { email: o.email } : {}) },
        ...(o.qualifiedFor ? { projectId: o.qualifiedFor, budgetMaxMinor: '15000000000' } : {}),
      })
      .expect(201);
    const id = res.body.data.id as string;
    if (o.qualifiedFor) {
      await t.http().post(`${api}/leads/${id}/stage`).auth(token, bearer).send({ stage: 'contacted' }).expect(200);
      await t.http().post(`${api}/leads/${id}/stage`).auth(token, bearer).send({ stage: 'qualified' }).expect(200);
    }
    return id;
  }
  const schedule = (leadId: string, body: Record<string, unknown>, token = exec.token) =>
    t.http().post(`${api}/leads/${leadId}/site-visits`).auth(token, bearer).send(body);
  const act = (visitId: string, action: string, body: Record<string, unknown> = {}, token = exec.token) =>
    t.http().post(`${api}/site-visits/${visitId}/${action}`).auth(token, bearer).send(body);
  const leadRow = (id: string) => ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id }, include: { stage: true } }));
  const taskRow = (id: string) => ownerTx(t, (tx) => tx.task.findUniqueOrThrow({ where: { id } }));
  const activities = (leadId: string) => ownerTx(t, (tx) => tx.leadActivity.findMany({ where: { leadId }, orderBy: { id: 'asc' } }));

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'sv');
    other = await newOrg(t, 'sv-other');
    exec = await addMember(t, org.token, 'sv', ['sales_executive'], 'exec@sv.test');
    exec2 = await addMember(t, org.token, 'sv', ['sales_executive'], 'exec2@sv.test');
    crm = await addMember(t, org.token, 'sv', ['crm_executive'], 'crm@sv.test');
    riverside = await project(t, org.token, 'Riverside Heights');
    hills = await project(t, org.token, 'Green Hills');
    otherProject = await project(t, other.token, 'Elsewhere');
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('scheduling', () => {
    it("books the visit, gives the host a task at that time, moves a qualified lead to 'Site visit scheduled', and records it", async () => {
      const id = await lead(exec.token, { qualifiedFor: riverside });
      const at = inHours(48);
      const r = await schedule(id, { projectId: riverside, scheduledAt: at, notes: 'Bring the floor plans' }).expect(201);
      const v = r.body.data;
      expect(v).toMatchObject({
        status: 'SCHEDULED',
        project: { id: riverside, name: 'Riverside Heights' },
        host: { id: exec.membershipId },
        durationMinutes: 60,
        rescheduleCount: 0,
        version: 0,
      });
      expect(new Date(v.scheduledAt).toISOString()).toBe(at);

      const task = await taskRow(v.taskId);
      expect(task).toMatchObject({
        type: 'SITE_VISIT',
        status: 'OPEN',
        priority: 'HIGH',
        assigneeId: exec.membershipId,
        leadId: id,
        origin: 'SYSTEM',
      });
      expect(task.dueAt.toISOString()).toBe(at);

      const l = await leadRow(id);
      expect(l.stage.key).toBe('site_visit_scheduled');
      expect(l.nextFollowUpAt?.toISOString()).toBe(at);
      const acts = await activities(id);
      expect(acts.find((a) => a.type === 'SITE_VISIT_SCHEDULED')).toMatchObject({
        actorId: exec.membershipId,
        body: 'Bring the floor plans',
      });
      expect(acts.find((a) => a.type === 'STAGE_CHANGED' && (a.data as { bySiteVisit?: boolean }).bySiteVisit)).toBeTruthy();
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'site_visit.scheduled', entityId: v.id } }));
      expect(audit?.after).toMatchObject({ leadId: id, projectId: riverside, hostId: exec.membershipId });
    });

    it('leaves the stage alone when the pipeline does not allow the move, and gives a lead without a project this one', async () => {
      const id = await lead(exec.token);
      await schedule(id, { projectId: hills, scheduledAt: inHours(30) }).expect(201);
      const l = await leadRow(id);
      expect(l.stage.key).toBe('new_inquiry');
      expect(l.projectId).toBe(hills);
    });

    it('refuses bad input and broken rules', async () => {
      const id = await lead(exec.token);
      expect((await schedule(id, { projectId: riverside, scheduledAt: inHours(-2) }).expect(422)).body.code).toBe('VISIT_IN_PAST');
      expect(
        (await schedule(id, { projectId: riverside, scheduledAt: new Date(Date.now() + 400 * DAY).toISOString() }).expect(422)).body.code,
      ).toBe('TOO_FAR_AHEAD');
      await schedule(id, { projectId: riverside, scheduledAt: inHours(5), durationMinutes: 10 }).expect(400);
      await schedule(id, { projectId: riverside, scheduledAt: 'tomorrow' }).expect(400);
      await schedule(id, { projectId: riverside, scheduledAt: inHours(5), extra: 1 }).expect(400);
      expect((await schedule(id, { projectId: otherProject, scheduledAt: inHours(5) }).expect(422)).body.code).toBe('UNKNOWN_PROJECT');
      expect(
        (await schedule(id, { projectId: riverside, scheduledAt: inHours(5), hostId: exec2.membershipId }).expect(422)).body.code,
      ).toBe('INVALID_HOST');
      await schedule(id, { projectId: riverside, scheduledAt: inHours(5) }).expect(201);
      expect((await schedule(id, { projectId: riverside, scheduledAt: inHours(9) }).expect(422)).body.code).toBe('VISIT_ALREADY_SCHEDULED');
      // Another project is a separate visit.
      await schedule(id, { projectId: hills, scheduledAt: inHours(9) }).expect(201);

      const closed = await lead(exec.token);
      await t
        .http()
        .post(`${api}/leads/${closed}/stage`)
        .auth(exec.token, bearer)
        .send({ stage: 'closed_lost', lostReason: 'Bought elsewhere' })
        .expect(200);
      expect((await schedule(closed, { projectId: riverside, scheduledAt: inHours(5) }).expect(422)).body.code).toBe('LEAD_CLOSED');
    });

    it("hosts default to the lead's owner; a manager may host themselves", async () => {
      const id = await lead(exec.token);
      const byOwner = await schedule(id, { projectId: riverside, scheduledAt: inHours(6) }, org.token).expect(201);
      expect(byOwner.body.data.host.id).toBe(exec.membershipId);
      const self = await schedule(id, { projectId: hills, scheduledAt: inHours(7), hostId: org.ownerMembershipId }, org.token).expect(201);
      expect(self.body.data.host.id).toBe(org.ownerMembershipId);
      expect((await taskRow(self.body.data.taskId)).assigneeId).toBe(org.ownerMembershipId);
    });
  });

  describe('changing a visit', () => {
    it('reschedules: the task and next follow-up move, the count goes up, and a stale version is refused', async () => {
      const id = await lead(exec.token);
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(24) }).expect(201)).body.data;
      const later = inHours(72);
      await t
        .http()
        .post(`${api}/site-visits/${v.id}/reschedule`)
        .auth(exec.token, bearer)
        .set('If-Match', '5')
        .send({ scheduledAt: later, reason: 'x' })
        .expect(412);
      await act(v.id, 'reschedule', { scheduledAt: later }).expect(400);
      const r = await t
        .http()
        .post(`${api}/site-visits/${v.id}/reschedule`)
        .auth(exec.token, bearer)
        .set('If-Match', '0')
        .send({ scheduledAt: later, durationMinutes: 90, reason: 'Customer is travelling' })
        .expect(200);
      expect(r.body.data).toMatchObject({ rescheduleCount: 1, durationMinutes: 90, version: 1 });
      expect((await taskRow(v.taskId)).dueAt.toISOString()).toBe(later);
      expect((await leadRow(id)).nextFollowUpAt?.toISOString()).toBe(later);
      const entry = (await activities(id)).find((a) => a.type === 'SITE_VISIT_RESCHEDULED');
      expect(entry?.body).toBe('Customer is travelling');
      expect(entry?.data).toMatchObject({ from: new Date(v.scheduledAt).toISOString(), scheduledAt: later });
      expect((await act(v.id, 'reschedule', { scheduledAt: inHours(-3), reason: 'x' }).expect(422)).body.code).toBe('VISIT_IN_PAST');
    });

    it("completes: feedback and interest saved, task done, lead moved to 'Site visit completed', follow-up set", async () => {
      const id = await lead(exec.token, { qualifiedFor: riverside });
      const early = (await schedule(id, { projectId: hills, scheduledAt: inHours(26) }).expect(201)).body.data;
      expect((await act(early.id, 'complete', { interest: 'HOT', feedback: 'Loved it' }).expect(422)).body.code).toBe('VISIT_NOT_DUE');

      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(1) }).expect(201)).body.data;
      await act(v.id, 'complete', { interest: 'HOT' }).expect(400);
      await act(v.id, 'complete', { interest: 'BOILING', feedback: 'x' }).expect(400);
      const follow = inHours(50);
      const r = await act(v.id, 'complete', {
        interest: 'HOT',
        feedback: 'Liked the east-facing 3BHK on a high floor',
        nextStep: 'Share the payment plan',
        followUpAt: follow,
      }).expect(200);
      expect(r.body.data).toMatchObject({
        status: 'COMPLETED',
        interest: 'HOT',
        nextStep: 'Share the payment plan',
        closedById: exec.membershipId,
      });
      expect((await taskRow(v.taskId)).status).toBe('DONE');
      const l = await leadRow(id);
      expect(l.stage.key).toBe('site_visit_completed');
      expect(l.lastInteractionAt).not.toBeNull();
      const fu = await ownerTx(t, (tx) => tx.task.findFirst({ where: { leadId: id, type: 'FOLLOW_UP', status: 'OPEN' } }));
      expect(fu?.dueAt.toISOString()).toBe(follow);
      // F-22: the next step written on the visit is the follow-up task.
      expect(fu?.title).toMatch(/^Visitor \d+: Share the payment plan$/);
      expect((await activities(id)).find((a) => a.type === 'SITE_VISIT_COMPLETED')?.data).toMatchObject({ interest: 'HOT' });

      expect((await act(v.id, 'complete', { interest: 'HOT', feedback: 'again' }).expect(422)).body.code).toBe('VISIT_CLOSED');
      // A next step without a time still becomes a task, due tomorrow.
      const v2lead = await lead(exec.token, { qualifiedFor: riverside });
      const v2 = (await schedule(v2lead, { projectId: riverside, scheduledAt: inHours(1) }).expect(201)).body.data;
      await act(v2.id, 'complete', { interest: 'WARM', feedback: 'ok', nextStep: 'Send the floor plan' }).expect(200);
      const t2 = await ownerTx(t, (tx) => tx.task.findFirst({ where: { leadId: v2lead, type: 'FOLLOW_UP', status: 'OPEN' } }));
      expect(t2?.title).toMatch(/: Send the floor plan$/);
      expect(Math.abs(t2!.dueAt.getTime() - Date.now() - 86_400_000)).toBeLessThan(60_000);
      expect((await act(v.id, 'cancel', { reason: 'late' }).expect(422)).body.code).toBe('VISIT_CLOSED');
    });

    it('the database refuses a completed visit without its outcome', async () => {
      const id = await lead(exec.token);
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(3) }).expect(201)).body.data;
      await expect(
        ownerTx(t, (tx) => tx.siteVisit.update({ where: { id: v.id }, data: { status: 'COMPLETED', closedAt: new Date() } })),
      ).rejects.toThrow();
    });

    it('no-show: task done with the reason, stage unchanged, optional call-back', async () => {
      const id = await lead(exec.token, { qualifiedFor: riverside });
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(1) }).expect(201)).body.data;
      const back = inHours(20);
      const r = await act(v.id, 'no-show', { note: 'Phone switched off', followUpAt: back }).expect(200);
      expect(r.body.data).toMatchObject({ status: 'NO_SHOW', closeReason: 'Phone switched off' });
      expect(await taskRow(v.taskId)).toMatchObject({ status: 'DONE', outcome: 'Customer did not come' });
      expect((await leadRow(id)).stage.key).toBe('site_visit_scheduled');
      const fu = await ownerTx(t, (tx) => tx.task.findFirst({ where: { leadId: id, type: 'FOLLOW_UP', status: 'OPEN' } }));
      expect(fu?.title).toMatch(/missed site visit$/);
    });

    it("cancel: task cancelled and the lead's next follow-up cleared", async () => {
      const id = await lead(exec.token);
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(10) }).expect(201)).body.data;
      await act(v.id, 'cancel', {}).expect(400);
      const r = await act(v.id, 'cancel', { reason: 'Customer postponed the purchase' }).expect(200);
      expect(r.body.data).toMatchObject({ status: 'CANCELLED', closeReason: 'Customer postponed the purchase' });
      expect((await taskRow(v.taskId)).status).toBe('CANCELLED');
      expect((await leadRow(id)).nextFollowUpAt).toBeNull();
    });

    it("the visit's task can only change through the visit", async () => {
      const id = await lead(exec.token);
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(10) }).expect(201)).body.data;
      for (const [method, path, body] of [
        ['post', 'complete', { outcome: 'done' }],
        ['post', 'cancel', { reason: 'Not needed' }],
        ['patch', '', { dueAt: inHours(30) }],
      ] as const) {
        const req = method === 'post' ? t.http().post(`${api}/tasks/${v.taskId}/${path}`) : t.http().patch(`${api}/tasks/${v.taskId}`);
        expect((await req.auth(exec.token, bearer).send(body).expect(422)).body.code).toBe('TASK_BELONGS_TO_VISIT');
      }
      await t.http().patch(`${api}/tasks/${v.taskId}`).auth(exec.token, bearer).send({ title: 'Site visit with the family' }).expect(200);
    });
  });

  describe('with the lead', () => {
    it('closing the lead cancels its scheduled visits', async () => {
      const id = await lead(exec.token);
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(10) }).expect(201)).body.data;
      await t
        .http()
        .post(`${api}/leads/${id}/stage`)
        .auth(exec.token, bearer)
        .send({ stage: 'closed_lost', lostReason: 'Budget' })
        .expect(200);
      const after = (await t.http().get(`${api}/site-visits/${v.id}`).auth(exec.token, bearer).expect(200)).body.data;
      expect(after).toMatchObject({ status: 'CANCELLED', closeReason: 'Lead moved to Closed lost' });
    });

    it("reassigning the lead hands the owner's scheduled visits and their tasks to the new owner", async () => {
      const id = await lead(exec.token);
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(10) }).expect(201)).body.data;
      await t.http().post(`${api}/leads/${id}/assign`).auth(org.token, bearer).send({ ownerId: exec2.membershipId }).expect(200);
      const after = (await t.http().get(`${api}/site-visits/${v.id}`).auth(exec2.token, bearer).expect(200)).body.data;
      expect(after.host.id).toBe(exec2.membershipId);
      expect((await taskRow(v.taskId)).assigneeId).toBe(exec2.membershipId);
      await t.http().get(`${api}/site-visits/${v.id}`).auth(exec.token, bearer).expect(404);
    });

    it('merging leads brings the visits along', async () => {
      const email = `merge${++seq}@sv.test`;
      const keep = await lead(org.token, { email, name: 'Meera Joshi' });
      const gone = await lead(org.token, { email, name: 'Meera J' });
      const v = (await schedule(gone, { projectId: hills, scheduledAt: inHours(10) }, org.token).expect(201)).body.data;
      await t.http().post(`${api}/leads/${keep}/merge`).auth(org.token, bearer).send({ otherLeadId: gone }).expect(200);
      const list = (await t.http().get(`${api}/leads/${keep}/site-visits`).auth(org.token, bearer).expect(200)).body.data;
      expect(list.map((x: { id: string }) => x.id)).toContain(v.id);
      expect((await taskRow(v.taskId)).leadId).toBe(keep);
    });
  });

  describe('calendar and access', () => {
    it('lists a range in time order with filters and paging', async () => {
      const id = await lead(exec2.token);
      const a = (await schedule(id, { projectId: riverside, scheduledAt: inHours(200) }, exec2.token).expect(201)).body.data;
      const b = (await schedule(id, { projectId: hills, scheduledAt: inHours(100) }, exec2.token).expect(201)).body.data;
      const q = { from: inHours(90), to: inHours(210) };
      const all = (
        await t
          .http()
          .get(`${api}/site-visits`)
          .query({ ...q, host: 'me' })
          .auth(exec2.token, bearer)
          .expect(200)
      ).body;
      expect(all.data.map((x: { id: string }) => x.id)).toEqual([b.id, a.id]);
      const page1 = (
        await t
          .http()
          .get(`${api}/site-visits`)
          .query({ ...q, host: 'me', limit: 1 })
          .auth(exec2.token, bearer)
          .expect(200)
      ).body;
      expect(page1.page.hasMore).toBe(true);
      const page2 = (
        await t
          .http()
          .get(`${api}/site-visits`)
          .query({ ...q, host: 'me', limit: 1, cursor: page1.page.nextCursor })
          .auth(exec2.token, bearer)
          .expect(200)
      ).body;
      expect(page2.data[0].id).toBe(a.id);
      const proj = (
        await t
          .http()
          .get(`${api}/site-visits`)
          .query({ ...q, projectId: hills })
          .auth(exec2.token, bearer)
          .expect(200)
      ).body;
      expect(proj.data.map((x: { id: string }) => x.id)).toEqual([b.id]);
      const done = (
        await t
          .http()
          .get(`${api}/site-visits`)
          .query({ ...q, status: 'COMPLETED' })
          .auth(exec2.token, bearer)
          .expect(200)
      ).body;
      expect(done.data).toHaveLength(0);

      expect(
        (
          await t
            .http()
            .get(`${api}/site-visits`)
            .query({ from: q.from, to: inHours(24 * 70) })
            .auth(exec2.token, bearer)
            .expect(422)
        ).body.code,
      ).toBe('RANGE_TOO_LONG');
      expect(
        (await t.http().get(`${api}/site-visits`).query({ from: q.to, to: q.from }).auth(exec2.token, bearer).expect(422)).body.code,
      ).toBe('INVALID_RANGE');
      await t.http().get(`${api}/site-visits`).query({ from: q.from }).auth(exec2.token, bearer).expect(400);
      expect(
        (
          await t
            .http()
            .get(`${api}/site-visits`)
            .query({ ...q, host: 'bob' })
            .auth(exec2.token, bearer)
            .expect(422)
        ).body.code,
      ).toBe('INVALID_HOST');
    });

    it("keeps to data scope: another salesperson's visits are not found; read-only roles cannot change visits", async () => {
      const id = await lead(exec.token);
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(150) }).expect(201)).body.data;
      await t.http().get(`${api}/site-visits/${v.id}`).auth(exec2.token, bearer).expect(404);
      await t.http().get(`${api}/leads/${id}/site-visits`).auth(exec2.token, bearer).expect(404);
      await act(v.id, 'cancel', { reason: 'x' }, exec2.token).expect(404);
      await schedule(id, { projectId: hills, scheduledAt: inHours(5) }, exec2.token).expect(404);
      const mine = (
        await t
          .http()
          .get(`${api}/site-visits`)
          .query({ from: inHours(140), to: inHours(160) })
          .auth(exec2.token, bearer)
          .expect(200)
      ).body;
      expect(mine.data.map((x: { id: string }) => x.id)).not.toContain(v.id);
      // An organization-wide role sees every visit, including ones it does not host.
      await t.http().get(`${api}/site-visits/${v.id}`).auth(org.token, bearer).expect(200);
      const all = (
        await t
          .http()
          .get(`${api}/site-visits`)
          .query({ from: inHours(140), to: inHours(160) })
          .auth(org.token, bearer)
          .expect(200)
      ).body;
      expect(all.data.map((x: { id: string }) => x.id)).toContain(v.id);
      // The CRM executive reads visits in their branch (this lead has none) and cannot change any.
      await t.http().get(`${api}/site-visits/${v.id}`).auth(crm.token, bearer).expect(404);
      await act(v.id, 'cancel', { reason: 'x' }, crm.token).expect(403);
    });

    it("never shows or changes another organization's visits", async () => {
      const id = await lead(exec.token);
      const v = (await schedule(id, { projectId: riverside, scheduledAt: inHours(150) }).expect(201)).body.data;
      await t.http().get(`${api}/site-visits/${v.id}`).auth(other.token, bearer).expect(404);
      await t.http().get(`${api}/leads/${id}/site-visits`).auth(other.token, bearer).expect(404);
      for (const [action, body] of [
        ['reschedule', { scheduledAt: inHours(160), reason: 'x' }],
        ['complete', { interest: 'HOT', feedback: 'x' }],
        ['no-show', {}],
        ['cancel', { reason: 'x' }],
      ] as const) {
        await act(v.id, action, body, other.token).expect(404);
      }
      await schedule(id, { projectId: otherProject, scheduledAt: inHours(5) }, other.token).expect(404);
      const list = (
        await t
          .http()
          .get(`${api}/site-visits`)
          .query({ from: inHours(140), to: inHours(160) })
          .auth(other.token, bearer)
          .expect(200)
      ).body;
      expect(list.data).toHaveLength(0);
      expect((await t.http().get(`${api}/site-visits/${v.id}`).auth(exec.token, bearer).expect(200)).body.data.status).toBe('SCHEDULED');
    });
  });
});

describe('Site visit authorization matrix', () => {
  let t: TestApp;
  let leadId: string;
  let projectId: string;
  let visitId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const cases_: Call[] = [
    {
      name: 'GET /site-visits',
      perm: 'visit:read',
      run: (tk) =>
        status(
          t
            .http()
            .get(`${api}/site-visits`)
            .query({ from: inHours(0), to: inHours(48) })
            .auth(tk, bearer),
        ),
    },
    {
      name: 'GET /site-visits/:id',
      perm: 'visit:read',
      run: (tk) => status(t.http().get(`${api}/site-visits/${visitId}`).auth(tk, bearer)),
    },
    {
      name: 'GET /leads/:id/site-visits',
      perm: 'visit:read',
      run: (tk) => status(t.http().get(`${api}/leads/${leadId}/site-visits`).auth(tk, bearer)),
    },
    {
      name: 'POST /leads/:id/site-visits',
      perm: 'visit:manage',
      run: (tk) => status(t.http().post(`${api}/leads/${leadId}/site-visits`).auth(tk, bearer).send({ projectId, scheduledAt: 'bad' })),
    },
    {
      name: 'POST /site-visits/:id/reschedule',
      perm: 'visit:manage',
      run: (tk) => status(t.http().post(`${api}/site-visits/${visitId}/reschedule`).auth(tk, bearer).send({})),
    },
    {
      name: 'POST /site-visits/:id/complete',
      perm: 'visit:manage',
      run: (tk) => status(t.http().post(`${api}/site-visits/${visitId}/complete`).auth(tk, bearer).send({})),
    },
    {
      name: 'POST /site-visits/:id/no-show',
      perm: 'visit:manage',
      run: (tk) => status(t.http().post(`${api}/site-visits/${visitId}/no-show`).auth(tk, bearer).send({ x: 1 })),
    },
    {
      name: 'POST /site-visits/:id/cancel',
      perm: 'visit:manage',
      run: (tk) => status(t.http().post(`${api}/site-visits/${visitId}/cancel`).auth(tk, bearer).send({})),
    },
  ];
  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'sv-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'sv-matrix', [role.key], `${role.key}@sv-matrix.test`)).token);
    }
    projectId = await project(t, owner.token, 'Matrix Towers');
    const lead = await t
      .http()
      .post(`${api}/leads`)
      .auth(owner.token, bearer)
      .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Visitor', phone: '+919820077777' } })
      .expect(201);
    leadId = lead.body.data.id;
    visitId = (
      await t
        .http()
        .post(`${api}/leads/${leadId}/site-visits`)
        .auth(owner.token, bearer)
        .send({ projectId, scheduledAt: inHours(24) })
        .expect(201)
    ).body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const code = await cases_.find((c) => c.name === name)!.run(tokens.get(roleKey)!);
    if (allowed) expect(code).not.toBe(403);
    else expect(code).toBe(403);
  });
});
