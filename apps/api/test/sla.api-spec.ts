import { SlaService } from '../src/modules/sla/sla.service';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `94${String(10_000_000 + ++seq * 7919).slice(-8)}`;
const ip = () => `198.18.0.${(++seq % 250) + 1}`;
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);

describe('Response SLAs', () => {
  let t: TestApp;
  let sla: SlaService;
  const tk: Record<string, string> = {};
  const mid: Record<string, string> = {};
  let orgId: string;

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    sla = t.app.get(SlaService);
    const o = await newOrg(t, 'sla');
    orgId = o.org.id;
    tk.owner = o.token;
    mid.owner = o.ownerMembershipId;
    for (const [name, role] of [
      ['head', 'sales_head'],
      ['manager', 'sales_manager'],
      ['exec1', 'sales_executive'],
      ['exec2', 'sales_executive'],
    ]) {
      const m = await addMember(t, o.token, 'sla', [role], `${name}@sla.test`);
      tk[name] = m.token;
      mid[name] = m.membershipId;
    }
    // Round-the-clock working day so the tests do not depend on the time they run.
    await t
      .http()
      .patch(`${api}/organization`)
      .auth(tk.owner, bearer)
      .send({ workdayStartMinute: 0, workdayEndMinute: 1440, slaResponseMinutes: 30, slaEscalateMinutes: 30 })
      .expect(200);
    const co = await t.http().post(`${api}/companies`).auth(tk.owner, bearer).send({ name: 'SLA Co' }).expect(201);
    const br = await t.http().post(`${api}/branches`).auth(tk.owner, bearer).send({ companyId: co.body.data.id, name: 'Pune' }).expect(201);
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
      .send({ departmentId: dept.body.data.id, name: 'Team A', managerId: mid.manager })
      .expect(201);
    await t.http().post(`${api}/teams/${team.body.data.id}/members`).auth(tk.owner, bearer).send({ membershipId: mid.exec1 }).expect(204);
  });
  afterAll(() => t.close());

  async function source(body: Record<string, unknown> = {}) {
    const res = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(tk.owner, bearer)
      .send({ name: `Form ${++seq}`, kind: 'API', channel: 'WEBSITE', ...body })
      .expect(201);
    return res.body.key as string;
  }

  /** Captures a lead and returns its id. */
  async function capture(key: string) {
    const p = phone();
    await t
      .http()
      .post(`${api}/ingest/leads`)
      .set('X-Forwarded-For', ip())
      .set('X-Api-Key', key)
      .send({ name: `Buyer ${p}`, phone: p })
      .expect(202);
    return ownerTx(t, async (tx) => (await tx.lead.findFirstOrThrow({ where: { contact: { phone: { endsWith: p } } } })).id);
  }

  const lead = async (id: string, token = tk.owner) => (await t.http().get(`${api}/leads/${id}`).auth(token, bearer).expect(200)).body.data;
  const escalations = (id: string) =>
    ownerTx(t, (tx) => tx.leadActivity.findMany({ where: { leadId: id, type: 'SLA_ESCALATED' }, orderBy: { createdAt: 'asc' } }));
  const mailsSince = (n: number) => t.mail.sent.slice(n).filter((m) => !m.text.includes('accept-invitation'));

  let exec1Key: string;
  beforeAll(async () => {
    exec1Key = await source({ ownerId: mid.exec1 });
  });

  it('starts a first-response deadline on a captured lead, with the first-call task due at the same time', async () => {
    const id = await capture(exec1Key);
    const l = await lead(id);
    expect(l.responseSla).toMatchObject({ respondedAt: null, level: 0, overdue: false });
    const due = new Date(l.responseSla.dueAt).getTime();
    expect(Math.abs(due - inMinutes(30).getTime())).toBeLessThan(10_000);
    const task = await ownerTx(t, (tx) => tx.task.findFirstOrThrow({ where: { leadId: id } }));
    expect(task.dueAt.getTime()).toBe(due);
  });

  it('reminds the owner, then alerts their team manager, one step at a time and never twice', async () => {
    const id = await capture(exec1Key);
    const before = t.mail.sent.length;

    await sla.sweep(inMinutes(10));
    expect(await escalations(id)).toHaveLength(0);

    await sla.sweep(inMinutes(31));
    const one = await escalations(id);
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ origin: 'SYSTEM', actorId: null });
    expect(one[0].data).toMatchObject({ level: 1, step: 'OWNER_REMINDED', notified: ['exec1'] });
    expect(
      mailsSince(before)
        .filter((m) => m.text.includes(id))
        .map((m) => m.to),
    ).toEqual(['exec1@sla.test']);
    expect((await lead(id)).responseSla).toMatchObject({ level: 1 });

    // The same moment again changes nothing.
    await sla.sweep(inMinutes(31));
    expect(await escalations(id)).toHaveLength(1);

    await sla.sweep(inMinutes(62));
    const two = await escalations(id);
    expect(two).toHaveLength(2);
    expect(two[1].data).toMatchObject({ level: 2, step: 'MANAGERS_ALERTED', notified: ['manager'] });
    const toManager = mailsSince(before).filter((m) => m.text.includes(id) && m.to === 'manager@sla.test');
    expect(toManager).toHaveLength(1);
    expect(toManager[0].subject).toContain('still not contacted');

    // Automatic reassignment is off, so nothing more happens.
    await sla.sweep(inMinutes(500));
    expect(await escalations(id)).toHaveLength(2);
    const row = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id } }));
    expect(row).toMatchObject({ slaLevel: 2, slaNextAt: null, ownerId: mid.exec1 });
    const audit = await ownerTx(t, (tx) =>
      tx.auditLog.count({ where: { entityId: id, action: 'lead.sla_escalated', actorType: 'SYSTEM' } }),
    );
    expect(audit).toBe(2);
  });

  it('lists overdue leads for whoever can see them', async () => {
    const id = await capture(exec1Key);
    const overdue = async (token: string) =>
      (await t.http().get(`${api}/leads?responseOverdue=true&limit=200`).auth(token, bearer).expect(200)).body.data.map(
        (l: { id: string }) => l.id,
      );
    expect(await overdue(tk.exec1)).not.toContain(id);
    await ownerTx(t, (tx) => tx.lead.update({ where: { id }, data: { responseDueAt: inMinutes(-1) } }));
    expect(await overdue(tk.exec1)).toContain(id);
    expect(await overdue(tk.exec2)).not.toContain(id);
  });

  it('stops the clock at the first logged call, even an unanswered one', async () => {
    const id = await capture(exec1Key);
    await t
      .http()
      .post(`${api}/leads/${id}/activities`)
      .auth(tk.exec1, bearer)
      .send({ type: 'CALL_LOGGED', outcome: 'NO_ANSWER' })
      .expect(201);
    expect((await lead(id)).responseSla).toMatchObject({ level: 0, overdue: false, respondedAt: expect.any(String) });
    await sla.sweep(inMinutes(120));
    expect(await escalations(id)).toHaveLength(0);
    // A note is not a response.
    const other = await capture(exec1Key);
    await t
      .http()
      .post(`${api}/leads/${other}/activities`)
      .auth(tk.exec1, bearer)
      .send({ type: 'NOTE', body: 'Will call later' })
      .expect(201);
    expect((await lead(other)).responseSla.respondedAt).toBeNull();
  });

  it('counts a stage move as a response', async () => {
    const id = await capture(exec1Key);
    await t.http().post(`${api}/leads/${id}/stage`).auth(tk.exec1, bearer).send({ stage: 'contacted' }).expect(200);
    expect((await lead(id)).responseSla.respondedAt).not.toBeNull();
    await sla.sweep(inMinutes(120));
    expect(await escalations(id)).toHaveLength(0);
  });

  it('gives a new owner a fresh deadline when an uncontacted lead is reassigned', async () => {
    const id = await capture(exec1Key);
    await sla.sweep(inMinutes(31));
    expect((await lead(id)).responseSla.level).toBe(1);
    await t.http().post(`${api}/leads/${id}/assign`).auth(tk.owner, bearer).send({ ownerId: mid.exec2 }).expect(200);
    const l = await lead(id);
    expect(l.responseSla).toMatchObject({ level: 0, overdue: false });
    expect(Math.abs(new Date(l.responseSla.dueAt).getTime() - inMinutes(30).getTime())).toBeLessThan(10_000);
  });

  it('alerts sales leaders when a captured lead has no owner at all', async () => {
    const id = await capture(await source());
    const before = t.mail.sent.length;
    await sla.sweep(inMinutes(31));
    const [step] = await escalations(id);
    expect(step.data).toMatchObject({ level: 1, step: 'OWNER_REMINDED' });
    const to = mailsSince(before)
      .filter((m) => m.text.includes(id))
      .map((m) => m.to)
      .sort();
    expect(to).toEqual(['head@sla.test', 'owner@sla.test']);
  });

  it('hands the lead to someone else through the rules when the organization allows it', async () => {
    await t.http().patch(`${api}/organization`).auth(tk.owner, bearer).send({ slaAutoReassign: true }).expect(200);
    await t
      .http()
      .post(`${api}/assignment-rules`)
      .auth(tk.owner, bearer)
      .send({ name: 'Website pool', method: 'ROUND_ROBIN', memberIds: [mid.exec1, mid.exec2] })
      .expect(201);
    const id = await capture(exec1Key);
    const before = t.mail.sent.length;
    await sla.sweep(inMinutes(31));
    await sla.sweep(inMinutes(62));
    await sla.sweep(inMinutes(93));
    const row = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id }, include: { tasks: true } }));
    expect(row.ownerId).toBe(mid.exec2);
    expect(row.slaLevel).toBe(0);
    expect(Math.abs(row.responseDueAt!.getTime() - inMinutes(123).getTime())).toBeLessThan(10_000);
    expect(row.tasks.every((task) => task.assigneeId === mid.exec2)).toBe(true);
    const steps = await escalations(id);
    expect(steps.map((s) => (s.data as { step: string }).step)).toEqual(['OWNER_REMINDED', 'MANAGERS_ALERTED', 'REASSIGNED']);
    expect(mailsSince(before).some((m) => m.to === 'exec2@sla.test' && m.text.includes(id))).toBe(true);
    const assigned = await ownerTx(t, (tx) => tx.leadActivity.findFirstOrThrow({ where: { leadId: id, type: 'ASSIGNED' } }));
    expect(assigned.data).toMatchObject({ from: mid.exec1, to: mid.exec2, reason: 'RESPONSE_SLA' });
    await t.http().patch(`${api}/organization`).auth(tk.owner, bearer).send({ slaAutoReassign: false }).expect(200);
  });

  it('stops for closed leads and can be switched off', async () => {
    const id = await capture(exec1Key);
    await t
      .http()
      .post(`${api}/leads/${id}/stage`)
      .auth(tk.exec1, bearer)
      .send({ stage: 'closed_lost', lostReason: 'Not interested' })
      .expect(200);
    await sla.sweep(inMinutes(120));
    expect(await escalations(id)).toHaveLength(0);

    await t.http().patch(`${api}/organization`).auth(tk.owner, bearer).send({ slaResponseMinutes: 0 }).expect(200);
    const off = await capture(exec1Key);
    expect((await lead(off)).responseSla).toBeNull();
    // The first-call task still comes, 30 minutes out.
    const task = await ownerTx(t, (tx) => tx.task.findFirstOrThrow({ where: { leadId: off } }));
    expect(Math.abs(task.dueAt.getTime() - inMinutes(30).getTime())).toBeLessThan(10_000);
    await t.http().patch(`${api}/organization`).auth(tk.owner, bearer).send({ slaResponseMinutes: 30 }).expect(200);
  });

  it('validates and protects the settings', async () => {
    const org = await t.http().get(`${api}/organization`).auth(tk.owner, bearer).expect(200);
    expect(org.body.data.responseSla).toEqual({
      responseMinutes: 30,
      escalateMinutes: 30,
      autoReassign: false,
      workdayStartMinute: 0,
      workdayEndMinute: 1440,
    });
    const bad = await t
      .http()
      .patch(`${api}/organization`)
      .auth(tk.owner, bearer)
      .send({ workdayStartMinute: 1200, workdayEndMinute: 540 })
      .expect(422);
    expect(bad.body.code).toBe('INVALID_WORKDAY');
    await t.http().patch(`${api}/organization`).auth(tk.owner, bearer).send({ slaEscalateMinutes: 1 }).expect(400);
    await t.http().patch(`${api}/organization`).auth(tk.owner, bearer).send({ slaResponseMinutes: -1 }).expect(400);
    await t.http().patch(`${api}/organization`).auth(tk.exec1, bearer).send({ slaResponseMinutes: 5 }).expect(403);
    const audit = await ownerTx(t, (tx) => tx.auditLog.count({ where: { organizationId: orgId, action: 'organization.updated' } }));
    expect(audit).toBeGreaterThan(0);
  });

  it('sends the person asking a test of the escalation emails, changing no lead (F-21)', async () => {
    await resetRateLimits();
    const before = t.mail.sent.length;
    const leadsBefore = await ownerTx(t, (tx) => tx.leadActivity.count({ where: { type: 'SLA_ESCALATED' } }));
    const r = (await t.http().post(`${api}/sla/test-escalation`).auth(tk.owner, bearer).expect(200)).body.data;
    expect(r).toMatchObject({ delivered: true, managers: expect.any(Array), escalateMinutes: expect.any(Number) });
    const sent = mailsSince(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: r.sentTo, subject: expect.stringMatching(/^\[Test\]/) });
    expect(sent[0].text).toContain('This is a test');
    expect(await ownerTx(t, (tx) => tx.leadActivity.count({ where: { type: 'SLA_ESCALATED' } }))).toBe(leadsBefore);
    expect(await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'sla.test_sent' } }))).toBeGreaterThan(0);
    // Only people who manage the organization's settings can send one.
    await t.http().post(`${api}/sla/test-escalation`).auth(tk.exec1, bearer).expect(403);
  });

  describe('tenant isolation', () => {
    it('escalates each organization’s leads only to its own people', async () => {
      await resetRateLimits();
      const b = await newOrg(t, 'sla-b');
      await t.http().patch(`${api}/organization`).auth(b.token, bearer).send({ workdayStartMinute: 0, workdayEndMinute: 1440 }).expect(200);
      const bExec = await addMember(t, b.token, 'sla-b', ['sales_executive'], 'exec@sla-b.test');
      const bKey = (
        await t
          .http()
          .post(`${api}/intake-sources`)
          .auth(b.token, bearer)
          .send({ name: 'B form', kind: 'API', channel: 'WEBSITE', ownerId: bExec.membershipId })
          .expect(201)
      ).body.key as string;
      const theirs = await capture(bKey);
      const ours = await capture(exec1Key);
      const before = t.mail.sent.length;
      await sla.sweep(inMinutes(31));
      const sent = mailsSince(before);
      expect(sent.filter((m) => m.text.includes(theirs)).map((m) => m.to)).toEqual(['exec@sla-b.test']);
      expect(sent.filter((m) => m.text.includes(ours)).map((m) => m.to)).toEqual(['exec1@sla.test']);
      // Neither organization can see the other's lead.
      await t.http().get(`${api}/leads/${theirs}`).auth(tk.owner, bearer).expect(404);
      await t.http().get(`${api}/leads/${ours}`).auth(b.token, bearer).expect(404);
      const ids = (await t.http().get(`${api}/leads?responseOverdue=true&limit=200`).auth(tk.owner, bearer)).body.data.map(
        (l: { id: string }) => l.id,
      );
      expect(ids).not.toContain(theirs);
    });

    it('reveals only which organizations have leads due, never the leads themselves', async () => {
      const rows = await t.owner.$queryRaw<
        { organization_id: string }[]
      >`SELECT * FROM organizations_with_sla_due(${inMinutes(1000)}::timestamptz)`;
      expect(Object.keys(rows[0] ?? { organization_id: 1 })).toEqual(['organization_id']);
    });
  });
});
