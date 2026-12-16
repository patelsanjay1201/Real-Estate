import { Prisma, SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { ScoringService } from '../src/modules/scoring/scoring.service';
import { inventory, PRICE } from './booking-fixture';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const DAY = 86_400_000;
let seq = 0;
const phone = () => `+9196${String(50_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;

type Org = Awaited<ReturnType<typeof newOrg>>;

describe('Predictive lead scoring', () => {
  let t: TestApp;
  let org: Org;
  let other: Org;
  let admin: { membershipId: string; token: string };
  let exec: { membershipId: string; token: string };
  let exec2: { membershipId: string; token: string };
  let projectId: string;
  let hotLead: string;
  let coldLead: string;
  let otherLead: string;

  async function newLead(token: string, source: string, extra: Record<string, unknown> = {}) {
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({ source, contact: { fullName: `Lead ${++seq}`, phone: phone() }, ...extra })
      .expect(201);
    return r.body.data.id as string;
  }

  /** Past leads with known outcomes, written straight into the database as history (test setup only). */
  async function history(o: Org, decider: string, n: { hot: number; hotBooked: number; cold: number; coldBooked: number; late: number }) {
    const inv = await inventory(t, o.token, decider);
    const units: string[] = [];
    for (let i = 0; i < n.hotBooked + n.coldBooked + n.late; i++) units.push(await inv.unpriced());
    const now = Date.now();
    const plan: { source: string; hot: boolean; bookedAfterDays: number | null }[] = [
      ...Array.from({ length: n.hot }, (_, i) => ({ source: 'WALK_IN', hot: true, bookedAfterDays: i < n.hotBooked ? 30 : null })),
      ...Array.from({ length: n.cold }, (_, i) => ({
        source: 'FACEBOOK',
        hot: false,
        bookedAfterDays: i < n.coldBooked ? 40 : i < n.coldBooked + n.late ? 120 : null,
      })),
    ];
    const ids: string[] = [];
    for (const p of plan) ids.push(await newLead(o.token, p.source, p.hot ? { projectId: inv.projectId } : {}));
    await ownerTx(t, async (tx) => {
      const deciderId = (await tx.membership.findFirstOrThrow({ where: { organizationId: o.org.id, id: { not: o.ownerMembershipId } } }))
        .id;
      const lost = await tx.pipelineStage.findFirstOrThrow({ where: { organizationId: o.org.id, key: 'closed_lost' } });
      let unit = 0;
      let number = 1000;
      for (const [i, p] of plan.entries()) {
        const created = new Date(now - (200 + i) * DAY);
        await tx.lead.update({
          where: { id: ids[i] },
          data: {
            createdAt: created,
            stageId: lost.id,
            respondedAt: p.hot ? new Date(created.getTime() + 10 * 60_000) : null,
          },
        });
        if (p.hot)
          await tx.leadActivity.createMany({
            data: [
              {
                organizationId: o.org.id,
                leadId: ids[i],
                type: 'CALL_LOGGED',
                body: 'Called',
                createdAt: new Date(created.getTime() + 10 * 60_000),
              },
              {
                organizationId: o.org.id,
                leadId: ids[i],
                type: 'MESSAGE_RECEIVED',
                body: 'Interested',
                createdAt: new Date(created.getTime() + DAY),
              },
              {
                organizationId: o.org.id,
                leadId: ids[i],
                type: 'MESSAGE_SENT',
                body: 'Details sent',
                createdAt: new Date(created.getTime() + DAY),
              },
            ],
          });
        else
          // Activity after the first week is not part of the facts, whatever it is.
          await tx.leadActivity.create({
            data: {
              organizationId: o.org.id,
              leadId: ids[i],
              type: 'MESSAGE_RECEIVED',
              body: 'Late reply',
              createdAt: new Date(created.getTime() + 20 * DAY),
            },
          });
        if (p.bookedAfterDays !== null)
          await tx.booking.create({
            data: {
              organizationId: o.org.id,
              number: ++number,
              leadId: ids[i],
              unitId: units[unit++],
              projectId: inv.projectId,
              status: 'CONFIRMED',
              listPriceMinor: BigInt(PRICE),
              agreedPriceMinor: BigInt(PRICE),
              currency: 'INR',
              requestedById: o.ownerMembershipId,
              decidedById: deciderId,
              decidedAt: new Date(created.getTime() + p.bookedAfterDays * DAY),
            },
          });
      }
    });
    return inv.projectId;
  }

  const train = (token: string) => t.http().post(`${api}/lead-scoring/train`).auth(token, bearer);
  const predictionOf = (id: string, token = org.token) => t.http().get(`${api}/leads/${id}/prediction`).auth(token, bearer);

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'score');
    other = await newOrg(t, 'score-other');
    admin = await addMember(t, org.token, 'score', ['org_admin'], 'admin@score.test');
    exec = await addMember(t, org.token, 'score', ['sales_executive'], 'exec@score.test');
    exec2 = await addMember(t, org.token, 'score', ['sales_executive'], 'exec2@score.test');
    projectId = await history(org, admin.token, { hot: 25, hotBooked: 15, cold: 35, coldBooked: 1, late: 2 });

    // Open leads to score: one that looks like the leads that booked, one that does not.
    hotLead = await newLead(exec.token, 'WALK_IN', { projectId });
    coldLead = await newLead(exec2.token, 'FACEBOOK');
    await ownerTx(t, async (tx) => {
      const now = Date.now();
      await tx.lead.update({ where: { id: hotLead }, data: { respondedAt: new Date(now + 60_000) } });
      await tx.leadActivity.createMany({
        data: [
          { organizationId: org.org.id, leadId: hotLead, type: 'CALL_LOGGED', body: 'Called', createdAt: new Date(now) },
          { organizationId: org.org.id, leadId: hotLead, type: 'MESSAGE_RECEIVED', body: 'Yes please', createdAt: new Date(now) },
          { organizationId: org.org.id, leadId: hotLead, type: 'MESSAGE_SENT', body: 'Brochure', createdAt: new Date(now) },
        ],
      });
    });
    otherLead = await newLead(other.token, 'WALK_IN');
  });
  afterAll(() => t.close());
  beforeEach(() => resetRateLimits());

  it('refuses to train without enough history and says what it found', async () => {
    const r = await train(other.token).expect(422);
    expect(r.body.code).toBe('NOT_ENOUGH_HISTORY');
    expect(r.body.detail).toContain('Found 0 leads and 0 bookings');
    const models = await t.http().get(`${api}/lead-scoring/models`).auth(other.token, bearer).expect(200);
    expect(models.body.data).toEqual([]);
    const p = await predictionOf(otherLead, other.token).expect(200);
    expect(p.body).toEqual({ data: null, model: null });
  });

  it('trains on past leads with known outcomes, measures itself and scores open leads', async () => {
    const r = await train(admin.token).expect(201);
    const m = r.body.data;
    expect(m).toMatchObject({ version: 1, status: 'ACTIVE', horizonDays: 90, windowDays: 7, trainedBy: { fullName: 'admin' } });
    // 60 past leads; the 2 booked after 120 days are not counted as bookings.
    expect(m.metrics).toMatchObject({ trainingLeads: 60, bookings: 16, baseRate: 0.2667, weak: false });
    expect(m.metrics.auc).toBeGreaterThan(0.8);
    expect(m.scoredLeads).toBe(2);
    const visit = m.weights.find((w: { feature: string }) => w.feature === 'inbound');
    expect(visit).toMatchObject({ label: 'Customer sent messages' });
    expect(visit.weight).toBeGreaterThan(0);

    const audit = await ownerTx(t, (tx) =>
      tx.auditLog.findFirst({ where: { organizationId: org.org.id, action: 'lead_scoring.trained' } }),
    );
    expect(audit!.after).toMatchObject({ version: 1, trainingLeads: 60, bookings: 16 });
  });

  it("shows each lead's likelihood as an AI suggestion with its reasons, leaving the lead's own score alone", async () => {
    const hot = (await predictionOf(hotLead).expect(200)).body;
    const cold = (await predictionOf(coldLead).expect(200)).body;
    expect(hot.data).toMatchObject({ origin: 'AI_SUGGESTED', band: 'HIGH', early: true, modelVersion: 1, baseRate: 0.2667 });
    expect(cold.data).toMatchObject({ band: 'LOW', early: true });
    expect(hot.data.probability).toBeGreaterThan(cold.data.probability);
    expect(hot.data.factors.length).toBeGreaterThan(0);
    expect(hot.data.factors.every((f: { effect: string }) => f.effect === 'up')).toBe(true);
    expect(hot.data.factors.map((f: { label: string }) => f.label)).toContain('Answered within 15 minutes');
    expect(cold.data.factors.find((f: { label: string }) => f.label === 'No calls or messages yet')).toMatchObject({ effect: 'down' });
    expect(hot.model.weights).toBeUndefined();
    const lead = await t.http().get(`${api}/leads/${hotLead}`).auth(org.token, bearer).expect(200);
    expect(lead.body.data.score).toBeNull();
  });

  it('lists open leads most likely to book first, within data scope', async () => {
    const all = await t.http().get(`${api}/lead-scoring/top`).auth(org.token, bearer).expect(200);
    expect(all.body.data.map((r: { lead: { id: string } }) => r.lead.id)).toEqual([hotLead, coldLead]);
    expect(all.body.data[0].lead).toMatchObject({ source: 'WALK_IN', stage: 'New inquiry' });
    const own = await t.http().get(`${api}/lead-scoring/top`).auth(exec.token, bearer).expect(200);
    expect(own.body.data.map((r: { lead: { id: string } }) => r.lead.id)).toEqual([hotLead]);
    const byProject = await t.http().get(`${api}/lead-scoring/top?projectId=${projectId}`).auth(org.token, bearer).expect(200);
    expect(byProject.body.data).toHaveLength(1);
    await t.http().get(`${api}/lead-scoring/top?limit=500`).auth(org.token, bearer).expect(400);
    const outside = await t.http().get(`${api}/lead-scoring/top`).auth(other.token, bearer).expect(200);
    expect(outside.body).toEqual({ data: [], model: null });
  });

  it("treats leads out of scope and other organizations' leads as not found", async () => {
    await predictionOf(coldLead, exec.token).expect(404);
    await predictionOf(otherLead).expect(404);
    await predictionOf(hotLead, other.token).expect(404);
    await predictionOf(hotLead, exec.token).expect(200);
  });

  it('retires the old model when a new one is trained, keeping its history', async () => {
    const r = await train(org.token).expect(201);
    expect(r.body.data.version).toBe(2);
    const models = await t.http().get(`${api}/lead-scoring/models`).auth(org.token, bearer).expect(200);
    expect(models.body.data.map((m: { version: number; status: string }) => `${m.version}:${m.status}`)).toEqual(['2:ACTIVE', '1:RETIRED']);
    expect(models.body.data[1].retiredAt).not.toBeNull();
    expect((await predictionOf(hotLead).expect(200)).body.data.modelVersion).toBe(2);
  });

  it('trains once at a time when two people press Train together', async () => {
    const [a, b] = await Promise.all([train(org.token), train(admin.token)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const versions = [a.body.data.version, b.body.data.version].sort();
    expect(versions).toEqual([3, 4]);
    const active = await ownerTx(t, (tx) => tx.leadScoreModel.count({ where: { organizationId: org.org.id, status: 'ACTIVE' } }));
    expect(active).toBe(1);
  });

  it('rescores open leads daily in every organization with a model, and only there', async () => {
    const later = new Date(Date.now() + 8 * DAY);
    const r = await t.app.get(ScoringService).rescoreAll(later);
    expect(r).toEqual({ organizations: 1, leads: 2 });
    const hot = (await predictionOf(hotLead).expect(200)).body.data;
    expect(new Date(hot.scoredAt).getTime()).toBe(later.getTime());
    expect(hot.early).toBe(false);
    const theirs = await ownerTx(t, (tx) => tx.leadPrediction.count({ where: { organizationId: other.org.id } }));
    expect(theirs).toBe(0);
  });

  it('enforces one active model and valid probabilities in the database', async () => {
    await expect(
      ownerTx(t, async (tx) => {
        await tx.leadScoreModel.create({
          data: {
            organizationId: org.org.id,
            version: 99,
            status: 'ACTIVE',
            weights: {},
            metrics: {},
            horizonDays: 90,
            windowDays: 7,
            trainedById: org.ownerMembershipId,
          },
        });
      }),
    ).rejects.toThrow(/Unique constraint/);
    await expect(
      ownerTx(t, async (tx) => {
        const m = await tx.leadScoreModel.findFirstOrThrow({ where: { organizationId: org.org.id, status: 'ACTIVE' } });
        await tx.leadPrediction.updateMany({ where: { modelId: m.id }, data: { probabilityBp: 10001 } });
      }),
    ).rejects.toThrow(/lead_predictions_probability/);
  });

  it('stops scoring a lead once it has a confirmed booking', async () => {
    await ownerTx(t, async (tx) => {
      const copy: Record<string, unknown> = {
        ...(await tx.unit.findFirstOrThrow({ where: { organizationId: org.org.id, projectId } })),
      };
      for (const k of ['id', 'createdAt', 'updatedAt', 'version']) delete copy[k];
      const unit = await tx.unit.create({ data: { ...(copy as Prisma.UnitUncheckedCreateInput), unitNumber: 'SCORE-NEW' } });
      await tx.booking.create({
        data: {
          organizationId: org.org.id,
          number: 5000,
          leadId: hotLead,
          unitId: unit.id,
          projectId,
          status: 'CONFIRMED',
          listPriceMinor: BigInt(PRICE),
          agreedPriceMinor: BigInt(PRICE),
          currency: 'INR',
          requestedById: exec.membershipId,
          decidedById: admin.membershipId,
          decidedAt: new Date(),
        },
      });
    });
    expect((await predictionOf(hotLead).expect(200)).body.data).toBeNull();
    const top = await t.http().get(`${api}/lead-scoring/top`).auth(org.token, bearer).expect(200);
    expect(top.body.data.map((r: { lead: { id: string } }) => r.lead.id)).toEqual([coldLead]);
    expect(await t.app.get(ScoringService).scoreOpenLeads(org.org.id)).toBe(1);
  });

  it('lets only members with scoring:manage train or see the models', async () => {
    await train(exec.token).expect(403);
    await t.http().get(`${api}/lead-scoring/models`).auth(exec.token, bearer).expect(403);
  });
});

describe('Lead scoring authorization matrix', () => {
  let t: TestApp;
  const tokens = new Map<string, string>();
  let leadId: string;
  type Call = { name: string; perm: PermissionKey; ok: number; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const cases_: Call[] = [
    {
      name: 'GET /lead-scoring/models',
      perm: 'scoring:manage',
      ok: 200,
      run: (tk) => status(t.http().get(`${api}/lead-scoring/models`).auth(tk, bearer)),
    },
    // Allowed callers reach the history check, which this organization does not pass.
    {
      name: 'POST /lead-scoring/train',
      perm: 'scoring:manage',
      ok: 422,
      run: (tk) => status(t.http().post(`${api}/lead-scoring/train`).auth(tk, bearer)),
    },
    {
      name: 'GET /lead-scoring/top',
      perm: 'lead:read',
      ok: 200,
      run: (tk) => status(t.http().get(`${api}/lead-scoring/top`).auth(tk, bearer)),
    },
    {
      name: 'GET /leads/:id/prediction',
      perm: 'lead:read',
      ok: 200,
      run: (tk) => status(t.http().get(`${api}/leads/${leadId}/prediction`).auth(tk, bearer)),
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'score-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'score-matrix', [role.key], `${role.key}@score-matrix.test`)).token);
    }
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(owner.token, bearer)
      .send({ source: 'WEBSITE', contact: { fullName: 'Matrix Lead', phone: phone() } })
      .expect(201);
    leadId = r.body.data.id;
  });
  afterAll(() => t.close());
  beforeEach(() => resetRateLimits());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const c = cases_.find((x) => x.name === name)!;
    const code = await c.run(tokens.get(roleKey)!);
    // Members with own-leads scope see the owner's lead as not found: allowed through the guard, then scoped.
    if (allowed) expect([c.ok, 404]).toContain(code);
    else expect(code).toBe(403);
  });
});
