import { SYSTEM_ROLES } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `92${String(10_000_000 + ++seq * 7919).slice(-8)}`;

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

describe('Duplicate leads and merging', () => {
  let t: TestApp;
  const tk: Record<string, string> = {};
  const mid: Record<string, string> = {};
  let p1: string;
  let p2: string;

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const o = await newOrg(t, 'mrg');
    tk.owner = o.token;
    mid.owner = o.ownerMembershipId;
    for (const [name, role] of [
      ['manager', 'sales_manager'],
      ['exec1', 'sales_executive'],
      ['exec2', 'sales_executive'],
    ]) {
      const m = await addMember(t, o.token, 'mrg', [role], `${name}@mrg.test`);
      tk[name] = m.token;
      mid[name] = m.membershipId;
    }
    p1 = await project(t, tk.owner, 'Riverside');
    p2 = await project(t, tk.owner, 'Hillview');
  });
  afterAll(() => t.close());

  /** Enters a lead by hand as `token` (who becomes its owner) and returns its id. */
  async function newLead(token: string, contact: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    const res = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({ source: 'WEBSITE', contact: { phone: phone(), ...contact }, ...extra })
      .expect(201);
    return res.body.data.id as string;
  }
  const dupes = async (id: string, token = tk.owner) =>
    (await t.http().get(`${api}/leads/${id}/duplicates`).auth(token, bearer).expect(200)).body.data as {
      lead: { id: string };
      reasons: string[];
    }[];
  const merge = (survivor: string, other: string, token = tk.owner) =>
    t.http().post(`${api}/leads/${survivor}/merge`).auth(token, bearer).send({ otherLeadId: other });

  describe('finding duplicates', () => {
    let a: string;
    let byEmail: string;
    let byPhone: string;
    let byName: string;
    let nameOnly: string;
    beforeAll(async () => {
      a = await newLead(tk.exec1, { fullName: 'Ravi Kumar', email: 'ravi@example.com', city: 'Pune' }, { projectId: p1 });
      byEmail = await newLead(tk.exec2, { fullName: 'R. Kumar', email: 'RAVI@example.com' }, { projectId: p1 });
      const aPhone = (await t.http().get(`${api}/leads/${a}`).auth(tk.owner, bearer)).body.data.contact.phone as string;
      byPhone = await newLead(tk.exec2, { fullName: 'Ravi K', altPhone: aPhone });
      byName = await newLead(tk.exec2, { fullName: '  ravi   kumar ' }, { projectId: p1 });
      nameOnly = await newLead(tk.exec2, { fullName: 'Ravi Kumar', city: 'Nagpur' }, { projectId: p2 });
    });

    it('finds the same email, a shared phone number, and the same name with the same project or city', async () => {
      const found = await dupes(a);
      const by = Object.fromEntries(found.map((d) => [d.lead.id, d.reasons]));
      expect(by[byEmail]).toEqual(['SAME_EMAIL']);
      expect(by[byPhone]).toEqual(['SAME_PHONE']);
      expect(by[byName]).toEqual(['SAME_NAME']);
      // Same name alone, with a different project and city, is not enough.
      expect(by[nameOnly]).toBeUndefined();
      expect(by[a]).toBeUndefined();
    });

    it('needs the merge permission and respects data scope', async () => {
      await t.http().get(`${api}/leads/${a}/duplicates`).auth(tk.exec1, bearer).expect(403);
      // A sales manager with no team sees only their own leads.
      await t.http().get(`${api}/leads/${a}/duplicates`).auth(tk.manager, bearer).expect(404);
      await merge(a, byEmail, tk.manager).expect(404);
    });
  });

  describe('merging', () => {
    it('merges two leads that each have an automatic follow-up, keeping one at the earlier time', async () => {
      const email = 'two-follow-ups@example.com';
      const a = await newLead(tk.exec1, { fullName: 'Follow Up A', email });
      const b = await newLead(tk.exec1, { fullName: 'Follow Up B', email });
      const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
      for (const [id, due] of [
        [a, at(3)],
        [b, at(1)],
      ]) {
        const note = { type: 'NOTE', body: 'Call later', nextFollowUpAt: due };
        await t.http().post(`${api}/leads/${id}/activities`).auth(tk.exec1, bearer).send(note).expect(201);
      }
      const due = (await t.http().get(`${api}/leads/${b}`).auth(tk.owner, bearer)).body.data.nextFollowUpAt;
      const s = (await merge(a, b).expect(200)).body.data;
      expect(s.nextFollowUpAt).toBe(due);
      const open = await ownerTx(t, (tx) => tx.task.findMany({ where: { leadId: { in: [a, b] }, status: 'OPEN' } }));
      expect(open).toEqual([expect.objectContaining({ leadId: a, type: 'FOLLOW_UP' })]);
    });

    it('keeps the survivor, closes the other, moves tasks and shows both histories', async () => {
      const a = await newLead(tk.exec1, { fullName: 'Meera Joshi', email: 'meera@example.com' }, { projectId: p1, requirements: '2 BHK' });
      const b = await newLead(
        tk.exec2,
        { fullName: 'Meera J', email: 'meera@example.com', city: 'Pune', dnd: true },
        { source: 'PORTAL_99ACRES', campaign: 'Dec push', budgetMaxMinor: '9000000000', requirements: 'Park facing' },
      );
      await t
        .http()
        .post(`${api}/leads/${b}/activities`)
        .auth(tk.exec2, bearer)
        .send({ type: 'NOTE', body: 'Prefers evenings', nextFollowUpAt: new Date(Date.now() + 86_400_000).toISOString() })
        .expect(201);
      const before = (await t.http().get(`${api}/leads/${a}`).auth(tk.owner, bearer)).body.data;

      const res = await t
        .http()
        .post(`${api}/leads/${a}/merge`)
        .auth(tk.owner, bearer)
        .set('If-Match', String(before.version))
        .send({ otherLeadId: b })
        .expect(200);
      const s = res.body.data;
      expect(s).toMatchObject({
        id: a,
        source: 'WEBSITE',
        owner: { id: mid.exec1 },
        project: { id: p1 },
        budgetMaxMinor: '9000000000',
        requirements: '2 BHK\n\nFrom the merged lead: Park facing',
        mergedIntoId: null,
      });
      expect(s.contact).toMatchObject({ fullName: 'Meera Joshi', city: 'Pune', consent: { dnd: true } });
      const bPhone = (await t.http().get(`${api}/leads/${b}`).auth(tk.owner, bearer)).body.data;
      expect(s.contact.altPhone).toBe(bPhone.contact.phone);
      // The other lead is closed, points at the survivor, and keeps its own source and campaign.
      expect(bPhone).toMatchObject({ mergedIntoId: a, source: 'PORTAL_99ACRES', campaign: 'Dec push', stage: { key: 'cancelled' } });

      const task = await ownerTx(t, (tx) => tx.task.findFirstOrThrow({ where: { title: { contains: 'Meera J' } } }));
      expect(task).toMatchObject({ leadId: a, assigneeId: mid.exec1 });
      expect(s.nextFollowUpAt).not.toBeNull();

      const timeline = (await t.http().get(`${api}/leads/${a}/activities`).auth(tk.owner, bearer).expect(200)).body.data;
      const merged = timeline.find((x: { type: string; leadId: string }) => x.type === 'MERGED' && x.leadId === a);
      expect(merged.data).toMatchObject({ mergedLeadId: b, source: 'PORTAL_99ACRES', campaign: 'Dec push', tasksMoved: 1 });
      expect(timeline.some((x: { type: string; leadId: string }) => x.type === 'CREATED' && x.leadId === b)).toBe(true);
      expect(timeline.some((x: { type: string; body: string }) => x.type === 'NOTE' && x.body === 'Prefers evenings')).toBe(true);

      const list = (await t.http().get(`${api}/leads?status=all&limit=200`).auth(tk.owner, bearer)).body.data.map(
        (l: { id: string }) => l.id,
      );
      expect(list).toContain(a);
      expect(list).not.toContain(b);

      const contacts = await ownerTx(t, (tx) =>
        tx.contact.findMany({ where: { email: 'meera@example.com' }, orderBy: { createdAt: 'asc' } }),
      );
      expect(contacts[1].mergedIntoId).toBe(contacts[0].id);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirstOrThrow({ where: { action: 'lead.merged', entityId: a } }));
      expect(audit.after).toMatchObject({ mergedLeadId: b, tasksMoved: 1, contactMerged: true });

      // A later inquiry from the merged number joins the surviving lead.
      const imp = await t
        .http()
        .post(`${api}/leads/import`)
        .auth(tk.owner, bearer)
        .set('X-Forwarded-For', '198.51.100.77')
        .send({
          fileName: 'x.csv',
          defaults: { source: 'PORTAL_MAGICBRICKS', projectId: p1 },
          rows: [{ name: 'Meera', phone: bPhone.contact.phone }],
        })
        .expect(200);
      expect(imp.body.data.results[0]).toMatchObject({ status: 'REPEAT', leadId: a });

      // Merging again is refused.
      expect((await merge(a, b).expect(422)).body.code).toBe('LEAD_ALREADY_MERGED');
      expect((await merge(b, a).expect(422)).body.code).toBe('LEAD_ALREADY_MERGED');
    });

    it('gives the merged lead to the first lead’s owner, or to the owner the manager picks (F-08)', async () => {
      // The Meta lead came in first (exec1); a phone-call entry for the same person followed (exec2).
      const first = await newLead(tk.exec1, { fullName: 'Sneha Kulkarni', email: 'sneha@example.com' }, { source: 'META_ADS' });
      const later = await newLead(tk.exec2, { fullName: 'Sneha K', email: 'sneha@example.com' }, { source: 'INCOMING_CALL' });
      await t
        .http()
        .post(`${api}/leads/${later}/activities`)
        .auth(tk.exec2, bearer)
        .send({ type: 'NOTE', body: 'Call back', nextFollowUpAt: new Date(Date.now() + 86_400_000).toISOString() })
        .expect(201);
      const merged = (await merge(later, first).expect(200)).body.data;
      expect(merged.owner).toMatchObject({ id: mid.exec1 });
      // The survivor's open task follows it to the new owner.
      const task = await ownerTx(t, (tx) =>
        tx.task.findFirstOrThrow({ where: { leadId: later, status: 'OPEN', title: { contains: 'Sneha K' } } }),
      );
      expect(task.assigneeId).toBe(mid.exec1);
      const timeline = (await t.http().get(`${api}/leads/${later}/activities`).auth(tk.owner, bearer).expect(200)).body.data;
      expect(timeline.find((x: { type: string }) => x.type === 'ASSIGNED')).toMatchObject({
        body: 'Owner chosen when the leads were merged',
        data: { from: mid.exec2, to: mid.exec1 },
      });

      // A manager can keep the later lead's owner instead, but only one of the two owners.
      const x = await newLead(tk.exec1, { fullName: 'Arjun Rao', email: 'arjun@example.com' });
      const y = await newLead(tk.exec2, { fullName: 'Arjun R', email: 'arjun@example.com' });
      const send = (ownerId: string) => t.http().post(`${api}/leads/${y}/merge`).auth(tk.owner, bearer).send({ otherLeadId: x, ownerId });
      expect((await send(mid.manager).expect(422)).body.code).toBe('OWNER_NOT_IN_MERGE');
      expect((await send(mid.exec2).expect(200)).body.data.owner).toMatchObject({ id: mid.exec2 });
    });

    it('refuses merges that would lose meaning', async () => {
      const a = await newLead(tk.exec1, { fullName: 'Asha' }, { projectId: p1 });
      const b = await newLead(tk.exec1, { fullName: 'Asha' }, { projectId: p2 });
      expect((await merge(a, b).expect(422)).body.code).toBe('DIFFERENT_PROJECTS');
      expect((await merge(a, a).expect(422)).body.code).toBe('SAME_LEAD');
      await t
        .http()
        .post(`${api}/leads/${b}/stage`)
        .auth(tk.exec1, bearer)
        .send({ stage: 'closed_lost', lostReason: 'Budget' })
        .expect(200);
      const c = await newLead(tk.exec1, { fullName: 'Asha' });
      expect((await merge(c, b).expect(422)).body.code).toBe('LEAD_CLOSED');
      await merge(a, c).set('If-Match', '99').expect(412);
      await merge(a, '01a00000-0000-7000-8000-000000000000').expect(404);
      await t.http().post(`${api}/leads/${a}/merge`).auth(tk.owner, bearer).send({ otherLeadId: 'nope' }).expect(400);
    });

    it('lets only one of two opposite merges win', async () => {
      const a = await newLead(tk.exec1, { fullName: 'Race A' });
      const b = await newLead(tk.exec2, { fullName: 'Race B' });
      const [r1, r2] = await Promise.all([merge(a, b), merge(b, a)]);
      expect([r1.status, r2.status].sort()).toEqual([200, 422]);
      const rows = await ownerTx(t, (tx) => tx.lead.findMany({ where: { id: { in: [a, b] } } }));
      expect(rows.filter((r) => r.mergedIntoId).length).toBe(1);
    });
  });

  describe('tenant isolation', () => {
    it('never finds or merges another organization’s leads', async () => {
      await resetRateLimits();
      const other = await newOrg(t, 'mrg-other');
      const theirs = (
        await t
          .http()
          .post(`${api}/leads`)
          .auth(other.token, bearer)
          .send({ source: 'WEBSITE', contact: { fullName: 'Shared Email', phone: phone(), email: 'shared@example.com' } })
          .expect(201)
      ).body.data.id;
      const ours = await newLead(tk.owner, { fullName: 'Shared Email', email: 'shared@example.com' });
      expect((await dupes(ours)).map((d) => d.lead.id)).not.toContain(theirs);
      await merge(ours, theirs).expect(404);
      await merge(theirs, ours).expect(404);
      await t.http().get(`${api}/leads/${theirs}/duplicates`).auth(tk.owner, bearer).expect(404);
      const row = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: theirs } }));
      expect(row.mergedIntoId).toBeNull();
    });
  });
});

describe('Lead merge authorization matrix', () => {
  let t: TestApp;
  let leadId: string;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'mrg-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'mrg-matrix', [role.key], `${role.key}@mrg-matrix.test`)).token);
    }
    leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(owner.token, bearer)
        .send({ source: 'WEBSITE', contact: { fullName: 'Matrix', phone: phone() } })
        .expect(201)
    ).body.data.id;
  });
  afterAll(() => t.close());

  for (const role of SYSTEM_ROLES) {
    const allowed = role.permissions.includes('lead:merge');
    it(`${role.key} ${allowed ? 'may' : 'may not'} GET /leads/:id/duplicates`, async () => {
      const status = (await t.http().get(`${api}/leads/${leadId}/duplicates`).auth(tokens.get(role.key)!, bearer)).status;
      // Allowed roles get the list, or 404 when the lead is outside their data scope.
      if (allowed) expect([200, 404]).toContain(status);
      else expect(status).toBe(403);
    });
    it(`${role.key} ${allowed ? 'may' : 'may not'} POST /leads/:id/merge`, async () => {
      const status = (
        await t
          .http()
          .post(`${api}/leads/${leadId}/merge`)
          .auth(tokens.get(role.key)!, bearer)
          .send({ otherLeadId: '01a00000-0000-7000-8000-000000000000' })
      ).status;
      if (allowed) expect(status).toBe(404);
      else expect(status).toBe(403);
    });
  }
});
