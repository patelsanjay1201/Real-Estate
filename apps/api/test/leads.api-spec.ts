import { PrismaClient, SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
/** A valid, unique Indian mobile number in local format. */
const phone = () => `98${String(10_000_000 + ++seq * 7919).slice(-8)}`;

type Org = Awaited<ReturnType<typeof newOrg>>;

async function project(t: TestApp, token: string, name: string) {
  const co = await t
    .http()
    .post(`${api}/companies`)
    .auth(token, bearer)
    .send({ name: `${name} Co` })
    .expect(201);
  const p = await t.http().post(`${api}/projects`).auth(token, bearer).send({ companyId: co.body.data.id, name, city: 'Pune' }).expect(201);
  const ut = await t
    .http()
    .post(`${api}/projects/${p.body.data.id}/unit-types`)
    .auth(token, bearer)
    .send({ name: '2 BHK', category: 'APARTMENT' })
    .expect(201);
  return { companyId: co.body.data.id as string, projectId: p.body.data.id as string, unitTypeId: ut.body.data.id as string };
}

function newLead(t: TestApp, token: string, body: Record<string, unknown> = {}) {
  const { contact, ...rest } = body as { contact?: Record<string, unknown> };
  return t
    .http()
    .post(`${api}/leads`)
    .auth(token, bearer)
    .send({ source: 'WEBSITE', contact: { fullName: 'Ravi Kumar', phone: phone(), ...contact }, ...rest });
}

describe('Leads and pipeline', () => {
  let t: TestApp;
  let org: Org;
  let p1: Awaited<ReturnType<typeof project>>;
  let p2: Awaited<ReturnType<typeof project>>;
  const tk: Record<string, string> = {};
  const mid: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'crm');
    tk.owner = org.token;
    mid.owner = org.ownerMembershipId;
    for (const [name, role] of [
      ['admin', 'org_admin'],
      ['head', 'sales_head'],
      ['manager', 'sales_manager'],
      ['execA', 'sales_executive'],
      ['execB', 'sales_executive'],
      ['presales', 'presales'],
      ['finance', 'finance'],
      ['marketing', 'marketing_manager'],
    ]) {
      const m = await addMember(t, org.token, 'crm', [role], `${name.toLowerCase()}@crm.test`);
      tk[name] = m.token;
      mid[name] = m.membershipId;
    }
    p1 = await project(t, org.token, 'Palm Grove');
    p2 = await project(t, org.token, 'Lake View');
  });
  afterAll(() => t.close());

  describe('entering leads', () => {
    it('normalises the phone, starts at the first stage and owns the lead by default', async () => {
      const res = await newLead(t, tk.execA, {
        contact: { phone: '098765 43210', whatsappOptIn: true },
        projectId: p1.projectId,
        campaign: 'Diwali',
      }).expect(201);
      const lead = res.body.data;
      expect(lead.contact.phone).toBe('+919876543210');
      expect(lead.stage.key).toBe('new_inquiry');
      expect(lead.owner.id).toBe(mid.execA);
      expect(lead.contact.consent).toMatchObject({ whatsapp: true, call: true, dnd: false });
      expect(lead.contact.consent.at).not.toBeNull();
      const tl = await t.http().get(`${api}/leads/${lead.id}/activities`).auth(tk.execA, bearer).expect(200);
      expect(tl.body.data.map((a: { type: string }) => a.type)).toEqual(['CREATED']);
    });

    it('rejects a number that is not a phone number', async () => {
      const res = await newLead(t, tk.execA, { contact: { phone: '123456' } }).expect(422);
      expect(res.body.code).toBe('INVALID_PHONE');
    });

    it('logs a repeat inquiry instead of creating a duplicate lead', async () => {
      const ph = phone();
      const first = await newLead(t, tk.execA, { contact: { phone: ph }, projectId: p1.projectId, source: 'PORTAL_99ACRES' }).expect(201);
      const again = await newLead(t, tk.execA, {
        contact: { phone: `+91 ${ph}`, fullName: 'R. Kumar' },
        projectId: p1.projectId,
        source: 'META_ADS',
        campaign: 'Retarget',
      }).expect(409);
      expect(again.body).toMatchObject({ code: 'DUPLICATE_LEAD', leadId: first.body.data.id });

      const tl = await t.http().get(`${api}/leads/${first.body.data.id}/activities`).auth(tk.execA, bearer).expect(200);
      expect(tl.body.data[0]).toMatchObject({ type: 'REPEAT_INQUIRY', data: { source: 'META_ADS', campaign: 'Retarget' } });
      // Original attribution and name survive.
      const lead = await t.http().get(`${api}/leads/${first.body.data.id}`).auth(tk.execA, bearer).expect(200);
      expect(lead.body.data).toMatchObject({ source: 'PORTAL_99ACRES', contact: { fullName: 'Ravi Kumar' } });

      // The same person asking about another project is a new lead on the same contact.
      const other = await newLead(t, tk.execA, { contact: { phone: ph }, projectId: p2.projectId }).expect(201);
      expect(other.body.data.contact.id).toBe(first.body.data.contact.id);
      const contacts = await ownerTx(t, (tx) => tx.contact.count({ where: { phone: `+91${ph}` } }));
      expect(contacts).toBe(1);

      // Someone who cannot see the existing lead learns only that it exists.
      const hidden = await newLead(t, tk.execB, { contact: { phone: ph }, projectId: p1.projectId }).expect(409);
      expect(hidden.body.code).toBe('DUPLICATE_LEAD');
      expect(hidden.body.leadId).toBeUndefined();
    });

    it('checks the project, unit type and budget', async () => {
      expect((await newLead(t, tk.execA, { projectId: p1.projectId, preferredUnitTypeId: p2.unitTypeId }).expect(422)).body.code).toBe(
        'UNIT_TYPE_NOT_IN_PROJECT',
      );
      expect((await newLead(t, tk.execA, { budgetMinMinor: '900000000', budgetMaxMinor: '500000000' }).expect(422)).body.code).toBe(
        'INVALID_BUDGET',
      );
      const viaType = await newLead(t, tk.execA, { preferredUnitTypeId: p1.unitTypeId }).expect(201);
      expect(viaType.body.data.project.id).toBe(p1.projectId);
    });

    it('only lets members who can assign enter leads for someone else', async () => {
      await newLead(t, tk.presales, { ownerId: mid.execA }).expect(403);
      const ok = await newLead(t, tk.admin, { ownerId: mid.execA }).expect(201);
      expect(ok.body.data.owner.id).toBe(mid.execA);
    });
  });

  describe('pipeline moves', () => {
    let leadId: string;
    beforeAll(async () => {
      leadId = (await newLead(t, tk.execA).expect(201)).body.data.id;
    });
    const move = (token: string, body: Record<string, unknown>) =>
      t.http().post(`${api}/leads/${leadId}/stage`).auth(token, bearer).send(body);

    it('allows only configured moves', async () => {
      expect((await move(tk.execA, { stage: 'negotiation' }).expect(422)).body.code).toBe('INVALID_TRANSITION');
      expect((await move(tk.execA, { stage: 'booked' }).expect(422)).body.code).toBe('STAGE_SYSTEM_CONTROLLED');
      expect((await move(tk.execA, { stage: 'nope' }).expect(422)).body.code).toBe('UNKNOWN_STAGE');
      await move(tk.execA, { stage: 'contacted', note: 'Spoke on phone' }).expect(200);
    });

    it('requires the target stage fields before entering it', async () => {
      const res = await move(tk.execA, { stage: 'qualified' }).expect(422);
      expect(res.body.code).toBe('STAGE_REQUIREMENTS_NOT_MET');
      expect(res.body.errors).toEqual(['projectId', 'budgetMaxMinor']);
      await t
        .http()
        .patch(`${api}/leads/${leadId}`)
        .auth(tk.execA, bearer)
        .send({ projectId: p1.projectId, budgetMaxMinor: '800000000' })
        .expect(200);
      const ok = await move(tk.execA, { stage: 'qualified' }).expect(200);
      expect(ok.body.data.stage.key).toBe('qualified');
    });

    it('needs a reason to close as lost, locks the lead, and can reopen it', async () => {
      expect((await move(tk.execA, { stage: 'closed_lost' }).expect(422)).body.errors).toEqual(['lostReason']);
      const lost = await move(tk.execA, { stage: 'closed_lost', lostReason: 'Bought elsewhere' }).expect(200);
      expect(lost.body.data).toMatchObject({ lostReason: 'Bought elsewhere', stage: { category: 'LOST' } });
      expect(lost.body.data.closedAt).not.toBeNull();
      expect((await t.http().patch(`${api}/leads/${leadId}`).auth(tk.execA, bearer).send({ bedrooms: 3 }).expect(422)).body.code).toBe(
        'LEAD_CLOSED',
      );
      const reopened = await move(tk.execA, { stage: 'contact_pending' }).expect(200);
      expect(reopened.body.data).toMatchObject({ lostReason: null, closedAt: null });

      const tl = await t.http().get(`${api}/leads/${leadId}/activities`).auth(tk.execA, bearer).expect(200);
      const moves = tl.body.data
        .filter((a: { type: string }) => a.type === 'STAGE_CHANGED')
        .map((a: { data: { to: string } }) => a.data.to);
      expect(moves).toEqual(['contact_pending', 'closed_lost', 'qualified', 'contacted']);
      const audit = await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'lead.stage_changed', entityId: leadId } }));
      expect(audit).toBe(4);
    });

    it('rejects an edit against a stale version', async () => {
      const cur = await t.http().get(`${api}/leads/${leadId}`).auth(tk.execA, bearer).expect(200);
      const v = cur.body.data.version;
      await t.http().patch(`${api}/leads/${leadId}`).auth(tk.execA, bearer).set('If-Match', String(v)).send({ score: 70 }).expect(200);
      const stale = await t
        .http()
        .patch(`${api}/leads/${leadId}`)
        .auth(tk.execA, bearer)
        .set('If-Match', String(v))
        .send({ score: 80 })
        .expect(412);
      expect(stale.body.code).toBe('STALE_VERSION');
    });

    it('lists the moves allowed from the current stage', async () => {
      const res = await t.http().get(`${api}/leads/${leadId}`).auth(tk.execA, bearer).expect(200);
      expect(res.body.data.allowedNext.map((s: { key: string }) => s.key)).toEqual(['contacted', 'closed_lost']);
    });
  });

  describe('activities', () => {
    it('logs notes and calls; only real conversations count as an interaction', async () => {
      const id = (await newLead(t, tk.execA).expect(201)).body.data.id;
      const log = (body: Record<string, unknown>) => t.http().post(`${api}/leads/${id}/activities`).auth(tk.execA, bearer).send(body);
      expect((await log({ type: 'NOTE' }).expect(422)).body.code).toBe('NOTE_EMPTY');
      expect((await log({ type: 'CALL_LOGGED' }).expect(422)).body.code).toBe('CALL_OUTCOME_REQUIRED');
      await log({ type: 'CALL_LOGGED', outcome: 'NO_ANSWER' }).expect(201);
      let lead = await t.http().get(`${api}/leads/${id}`).auth(tk.execA, bearer).expect(200);
      expect(lead.body.data.lastInteractionAt).toBeNull();
      const followUp = new Date(Date.now() + 86_400_000).toISOString();
      await log({ type: 'CALL_LOGGED', outcome: 'CONNECTED', durationSeconds: 240, body: 'Wants 2 BHK', nextFollowUpAt: followUp }).expect(
        201,
      );
      lead = await t.http().get(`${api}/leads/${id}`).auth(tk.execA, bearer).expect(200);
      expect(lead.body.data.lastInteractionAt).not.toBeNull();
      expect(lead.body.data.nextFollowUpAt).toBe(followUp);
    });

    it('a connected call moves a new lead to Contacted and closes the open call task; a missed call changes neither (F-03, F-04)', async () => {
      const id = (await newLead(t, tk.execA).expect(201)).body.data.id;
      const log = (body: Record<string, unknown>) => t.http().post(`${api}/leads/${id}/activities`).auth(tk.execA, bearer).send(body);
      const stage = async () => (await t.http().get(`${api}/leads/${id}`).auth(tk.execA, bearer).expect(200)).body.data.stage.key;
      const openTasks = () =>
        ownerTx(t, (tx) => tx.task.findMany({ where: { leadId: id, status: 'OPEN' }, orderBy: { createdAt: 'asc' } }));
      // An automatic call task, as lead capture makes it.
      await ownerTx(t, (tx) =>
        tx.task.create({
          data: {
            organizationId: org.org.id,
            leadId: id,
            title: 'Call Test Buyer (new Website lead)',
            type: 'FOLLOW_UP',
            origin: 'SYSTEM',
            dueAt: new Date(Date.now() + 1_800_000),
            assigneeId: mid.execA,
          },
        }),
      );
      const followUp = new Date(Date.now() + 2 * 86_400_000).toISOString();
      await log({ type: 'CALL_LOGGED', outcome: 'NO_ANSWER', nextFollowUpAt: followUp }).expect(201);
      expect(await stage()).toBe('new_inquiry');
      let open = await openTasks();
      expect(open.map((x) => x.title)).toEqual(['Call Test Buyer (new Website lead)']);
      expect(open[0].dueAt.toISOString()).toBe(followUp);

      await log({ type: 'CALL_LOGGED', outcome: 'CONNECTED', body: 'Wants 3 BHK', nextFollowUpAt: followUp }).expect(201);
      expect(await stage()).toBe('contacted');
      open = await openTasks();
      expect(open.map((x) => x.title)).toEqual([expect.stringMatching(/^Follow up with /)]);
      const done = await ownerTx(t, (tx) => tx.task.findFirstOrThrow({ where: { leadId: id, title: { startsWith: 'Call Test Buyer' } } }));
      expect(done).toMatchObject({ status: 'DONE', outcome: 'Call logged: connected', completedById: mid.execA });
      const moved = await ownerTx(t, (tx) => tx.leadActivity.findFirstOrThrow({ where: { leadId: id, type: 'STAGE_CHANGED' } }));
      expect(moved.body).toBe('Moved after a connected call');

      // Later calls leave a Contacted lead where it is.
      await log({ type: 'CALL_LOGGED', outcome: 'CONNECTED' }).expect(201);
      expect(await stage()).toBe('contacted');
    });

    it('keeps the timeline append-only at the database level', async () => {
      const app = new PrismaClient({ datasourceUrl: process.env.APP_DATABASE_URL });
      try {
        await expect(
          app.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('app.current_org', ${org.org.id}, true)`;
            await tx.$executeRaw`UPDATE lead_activities SET body = 'tampered'`;
          }),
        ).rejects.toThrow(/permission denied/);
      } finally {
        await app.$disconnect();
      }
    });
  });

  describe('contacts', () => {
    it('records consent changes and refuses a phone number in use', async () => {
      const a = (await newLead(t, tk.execA).expect(201)).body.data;
      const b = (await newLead(t, tk.execA).expect(201)).body.data;
      const res = await t
        .http()
        .patch(`${api}/leads/${a.id}/contact`)
        .auth(tk.execA, bearer)
        .send({ dnd: true, consentSource: 'Asked on call' })
        .expect(200);
      expect(res.body.data.consent).toMatchObject({ dnd: true, source: 'Asked on call' });
      expect(res.body.data.consent.at).not.toBeNull();
      const dup = await t.http().patch(`${api}/leads/${a.id}/contact`).auth(tk.execA, bearer).send({ phone: b.contact.phone }).expect(409);
      expect(dup.body.code).toBe('PHONE_IN_USE');
    });
  });

  describe('data scope', () => {
    let teamId: string;
    let leadA: string;
    let leadB: string;

    beforeAll(async () => {
      leadA = (await newLead(t, tk.execA).expect(201)).body.data.id;
      leadB = (await newLead(t, tk.execB).expect(201)).body.data.id;
      const branch = await t
        .http()
        .post(`${api}/branches`)
        .auth(tk.owner, bearer)
        .send({ companyId: p1.companyId, name: 'Pune' })
        .expect(201);
      const dept = await t
        .http()
        .post(`${api}/departments`)
        .auth(tk.owner, bearer)
        .send({ branchId: branch.body.data.id, name: 'Sales' })
        .expect(201);
      const team = await t
        .http()
        .post(`${api}/teams`)
        .auth(tk.owner, bearer)
        .send({ departmentId: dept.body.data.id, name: 'Team A', managerId: mid.manager })
        .expect(201);
      teamId = team.body.data.id;
      await t.http().post(`${api}/teams/${teamId}/members`).auth(tk.owner, bearer).send({ membershipId: mid.execA }).expect(204);
      // F-18: the team list names the manager.
      const teams = (await t.http().get(`${api}/teams`).auth(tk.execA, bearer).expect(200)).body.data;
      expect(teams.find((x: { id: string }) => x.id === teamId)).toMatchObject({ managerId: mid.manager, managerName: expect.any(String) });
    });

    it('shows a sales executive only their own leads, and hides others as not found', async () => {
      await t.http().get(`${api}/leads/${leadB}`).auth(tk.execA, bearer).expect(404);
      await t.http().post(`${api}/leads/${leadB}/stage`).auth(tk.execA, bearer).send({ stage: 'contacted' }).expect(404);
      const list = await t.http().get(`${api}/leads?limit=200`).auth(tk.execA, bearer).expect(200);
      const owners = new Set(list.body.data.map((l: { owner: { id: string } }) => l.owner.id));
      expect([...owners]).toEqual([mid.execA]);
    });

    it('shows a team manager their team’s leads', async () => {
      await t.http().get(`${api}/leads/${leadA}`).auth(tk.manager, bearer).expect(200);
      await t.http().get(`${api}/leads/${leadB}`).auth(tk.manager, bearer).expect(404);
    });

    it('lets a manager assign only within the team, and assignment moves visibility', async () => {
      const bad = await t.http().post(`${api}/leads/${leadA}/assign`).auth(tk.manager, bearer).send({ ownerId: mid.execB }).expect(422);
      expect(bad.body.code).toBe('INVALID_ASSIGNEE');
      await t.http().post(`${api}/leads/${leadA}/assign`).auth(tk.execA, bearer).send({ ownerId: mid.execA }).expect(403);
      await t.http().post(`${api}/leads/${leadA}/assign`).auth(tk.admin, bearer).send({ ownerId: mid.finance }).expect(422);
      const ok = await t
        .http()
        .post(`${api}/leads/${leadA}/assign`)
        .auth(tk.admin, bearer)
        .send({ ownerId: mid.execB, note: 'Speaks Marathi' })
        .expect(200);
      expect(ok.body.data.owner.id).toBe(mid.execB);
      await t.http().get(`${api}/leads/${leadA}`).auth(tk.execA, bearer).expect(404);
      await t.http().get(`${api}/leads/${leadA}`).auth(tk.execB, bearer).expect(200);
      const tl = await t.http().get(`${api}/leads/${leadA}/activities`).auth(tk.execB, bearer).expect(200);
      expect(tl.body.data[0]).toMatchObject({ type: 'ASSIGNED', body: 'Speaks Marathi', data: { to: mid.execB } });
    });

    it('gives a company-scoped role without a branch only their own leads, and company leads once a branch is set', async () => {
      const lead = (await newLead(t, tk.execB, { projectId: p1.projectId }).expect(201)).body.data.id;
      await t.http().get(`${api}/leads/${lead}`).auth(tk.head, bearer).expect(404);
      const branch = await t.http().get(`${api}/branches`).auth(tk.owner, bearer).expect(200);
      await t.http().patch(`${api}/members/${mid.head}`).auth(tk.owner, bearer).send({ branchId: branch.body.data[0].id }).expect(200);
      await t.http().get(`${api}/leads/${lead}`).auth(tk.head, bearer).expect(200);
    });

    it('shows the whole organization to organization-scoped roles', async () => {
      await t.http().get(`${api}/leads/${leadB}`).auth(tk.admin, bearer).expect(200);
    });

    it('lists assignees within scope who can work on leads', async () => {
      const res = await t.http().get(`${api}/leads/assignees`).auth(tk.manager, bearer).expect(200);
      expect(res.body.data.map((m: { id: string }) => m.id).sort()).toEqual([mid.execA, mid.manager].sort());
      const all = await t.http().get(`${api}/leads/assignees`).auth(tk.admin, bearer).expect(200);
      expect(all.body.data.map((m: { id: string }) => m.id)).not.toContain(mid.finance);
    });
  });

  describe('pipeline settings', () => {
    it('lets an admin rename a stage and change its moves, but not into booking stages', async () => {
      const res = await t
        .http()
        .patch(`${api}/pipeline/stages/contacted`)
        .auth(tk.admin, bearer)
        .send({ name: 'Spoke to customer', next: ['qualified', 'closed_lost'] })
        .expect(200);
      expect(res.body.data).toMatchObject({ name: 'Spoke to customer', next: ['qualified', 'closed_lost'] });
      expect(
        (
          await t
            .http()
            .patch(`${api}/pipeline/stages/negotiation`)
            .auth(tk.admin, bearer)
            .send({ next: ['booked'] })
            .expect(422)
        ).body.code,
      ).toBe('STAGE_SYSTEM_CONTROLLED');
      expect(
        (
          await t
            .http()
            .patch(`${api}/pipeline/stages/contacted`)
            .auth(tk.admin, bearer)
            .send({ requiredFields: ['shoeSize'] })
            .expect(400)
        ).body.code,
      ).toBe('VALIDATION_FAILED');
      await t.http().patch(`${api}/pipeline/stages/contacted`).auth(tk.execA, bearer).send({ name: 'X' }).expect(403);
      const stages = await t.http().get(`${api}/pipeline/stages`).auth(tk.execA, bearer).expect(200);
      expect(stages.body.data).toHaveLength(16);
    });
  });

  describe('board', () => {
    it('returns every active stage with counts within scope', async () => {
      const res = await t.http().get(`${api}/leads/board`).auth(tk.execA, bearer).expect(200);
      expect(res.body.data).toHaveLength(16);
      const total = res.body.data.reduce((n: number, c: { count: number }) => n + c.count, 0);
      const mine = await ownerTx(t, (tx) => tx.lead.count({ where: { ownerId: mid.execA } }));
      expect(total).toBe(mine);
    });
  });

  describe('tenant isolation', () => {
    let other: Org;
    let theirLead: string;
    let theirProject: string;
    beforeAll(async () => {
      other = await newOrg(t, 'crm-other');
      theirProject = (await project(t, other.token, 'Other Towers')).projectId;
      theirLead = (await newLead(t, other.token).expect(201)).body.data.id;
    });

    it.each([
      ['get', () => `leads/${theirLead}`, undefined],
      ['get', () => `leads/${theirLead}/activities`, undefined],
      ['patch', () => `leads/${theirLead}`, { bedrooms: 2 }],
      ['patch', () => `leads/${theirLead}/contact`, { fullName: 'Hijack' }],
      ['post', () => `leads/${theirLead}/stage`, { stage: 'contacted' }],
      ['post', () => `leads/${theirLead}/assign`, { ownerId: '01a00000-0000-7000-8000-000000000000' }],
      ['post', () => `leads/${theirLead}/activities`, { type: 'NOTE', body: 'x' }],
    ] as const)('%s %s of another tenant returns 404', async (method, path, body) => {
      const res = await t.http()[method](`${api}/${path()}`).auth(tk.owner, bearer).send(body);
      expect(res.status).toBe(404);
    });

    it('never lists another tenant’s leads and rejects their projects and members', async () => {
      const list = await t.http().get(`${api}/leads?status=all&limit=200`).auth(tk.owner, bearer).expect(200);
      expect(JSON.stringify(list.body)).not.toContain(theirLead);
      expect((await newLead(t, tk.owner, { projectId: theirProject }).expect(422)).body.code).toBe('UNKNOWN_PROJECT');
      const lead = (await newLead(t, tk.owner).expect(201)).body.data.id;
      const r = await t
        .http()
        .post(`${api}/leads/${lead}/assign`)
        .auth(tk.owner, bearer)
        .send({ ownerId: other.ownerMembershipId })
        .expect(422);
      expect(r.body.code).toBe('INVALID_ASSIGNEE');
    });

    it('lets the same phone number exist once in each organization', async () => {
      const ph = phone();
      await newLead(t, tk.owner, { contact: { phone: ph } }).expect(201);
      await newLead(t, other.token, { contact: { phone: ph } }).expect(201);
    });
  });
});

/** Every seeded role against every lead endpoint, generated from the permission catalog. */
describe('Leads authorization matrix', () => {
  let t: TestApp;
  let ownerLead: string;
  const tokens = new Map<string, string>();

  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  /** A lead the caller can see: created by them when they may create leads, else the owner's. */
  const leadFor = async (token: string) => {
    const r = await newLead(t, token);
    return r.status === 201 ? (r.body.data.id as string) : ownerLead;
  };
  const calls: Call[] = [
    { name: 'GET /leads', perm: 'lead:read', run: async (tk) => (await t.http().get(`${api}/leads`).auth(tk, bearer)).status },
    { name: 'GET /leads/board', perm: 'lead:read', run: async (tk) => (await t.http().get(`${api}/leads/board`).auth(tk, bearer)).status },
    {
      name: 'GET /pipeline/stages',
      perm: 'lead:read',
      run: async (tk) => (await t.http().get(`${api}/pipeline/stages`).auth(tk, bearer)).status,
    },
    { name: 'POST /leads', perm: 'lead:create', run: async (tk) => (await newLead(t, tk)).status },
    {
      name: 'PATCH /leads/:id',
      perm: 'lead:update',
      run: async (tk) =>
        (
          await t
            .http()
            .patch(`${api}/leads/${await leadFor(tk)}`)
            .auth(tk, bearer)
            .send({ bedrooms: 2 })
        ).status,
    },
    {
      name: 'POST /leads/:id/stage',
      perm: 'lead:update',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/leads/${await leadFor(tk)}/stage`)
            .auth(tk, bearer)
            .send({ stage: 'contacted' })
        ).status,
    },
    {
      name: 'POST /leads/:id/activities',
      perm: 'lead:update',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/leads/${await leadFor(tk)}/activities`)
            .auth(tk, bearer)
            .send({ type: 'NOTE', body: 'Hi' })
        ).status,
    },
    {
      name: 'GET /leads/assignees',
      perm: 'lead:assign',
      run: async (tk) => (await t.http().get(`${api}/leads/assignees`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /leads/:id/assign',
      perm: 'lead:assign',
      run: async (tk) => {
        const id = await leadFor(tk);
        const lead = await t.http().get(`${api}/leads/${id}`).auth(tk, bearer);
        const ownerId = lead.body.data?.owner?.id ?? '01a00000-0000-7000-8000-000000000000';
        return (await t.http().post(`${api}/leads/${id}/assign`).auth(tk, bearer).send({ ownerId })).status;
      },
    },
    {
      name: 'PATCH /pipeline/stages/:key',
      perm: 'pipeline:manage',
      run: async (tk) => (await t.http().patch(`${api}/pipeline/stages/negotiation`).auth(tk, bearer).send({ name: 'Negotiation' })).status,
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'crm-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'crm-matrix', [role.key], `${role.key}@crm-matrix.test`)).token);
    }
    ownerLead = (await newLead(t, owner.token).expect(201)).body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, role.permissions.includes(call.perm)] as const));

  it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
    const status = await calls.find((c) => c.name === callName)!.run(tokens.get(roleKey)!);
    if (allowed) expect(status).toBeLessThan(400);
    else expect(status).toBe(403);
  });
});
