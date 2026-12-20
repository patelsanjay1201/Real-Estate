import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';
import { inventory, PRICE } from './booking-fixture';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9197${String(30_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const shift = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

type Member = { membershipId: string; token: string };

describe('Analytics', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: Member;
  let exec2: Member;
  let analystOwn: Member;
  let inv: Awaited<ReturnType<typeof inventory>>;
  let report: Record<string, any>;

  const lead = async (token: string, source: string, campaign?: string) =>
    (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(token, bearer)
        .send({ source, ...(campaign ? { campaign } : {}), contact: { fullName: `Buyer ${++seq}`, phone: phone() } })
        .expect(201)
    ).body.data.id as string;
  const overview = (token: string, query: Record<string, string> = {}) =>
    t
      .http()
      .get(`${api}/analytics/overview`)
      .query({ from: shift(today(), -7), to: today(), ...query })
      .auth(token, bearer);

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'stats');
    other = await newOrg(t, 'stats-x');
    exec = await addMember(t, org.token, 'stats', ['sales_executive'], 'exec@stats.test');
    exec2 = await addMember(t, org.token, 'stats', ['sales_executive'], 'exec2@stats.test');
    await t
      .http()
      .post(`${api}/roles`)
      .auth(org.token, bearer)
      .send({ key: 'analyst_own', name: 'Analyst (own)', scope: 'OWN', permissions: ['lead:read', 'lead:create', 'analytics:read'] })
      .expect(201);
    analystOwn = await addMember(t, org.token, 'stats', ['analyst_own'], 'analyst@stats.test');
    const head = await addMember(t, org.token, 'stats', ['sales_head'], 'head@stats.test');
    inv = await inventory(t, org.token, head.token);

    // exec: 3 website leads from the Diwali campaign, one booked and paid; exec2: 2 Meta leads, one visited; a walk-in.
    const w1 = await lead(exec.token, 'WEBSITE', 'Diwali');
    await lead(exec.token, 'WEBSITE', 'Diwali');
    await lead(exec.token, 'WEBSITE', 'Diwali');
    const m1 = await lead(exec2.token, 'META_ADS', 'Launch');
    await lead(exec2.token, 'META_ADS', 'Launch');
    await lead(analystOwn.token, 'WALK_IN');
    // Not counted: a lead from before the period, and another organization's lead.
    const old = await lead(exec.token, 'WEBSITE', 'Diwali');
    await ownerTx(t, (tx) => tx.lead.update({ where: { id: old }, data: { createdAt: new Date(Date.now() - 40 * 86_400_000) } }));
    await t
      .http()
      .post(`${api}/leads`)
      .auth(other.token, bearer)
      .send({ source: 'WEBSITE', campaign: 'Diwali', contact: { fullName: 'Other', phone: phone() } })
      .expect(201);

    // Response deadlines: w1 answered in 10 minutes (on time); m1 answered after 3 hours (late).
    const created = new Date(Date.now() - 2 * 86_400_000);
    await ownerTx(t, async (tx) => {
      await tx.lead.update({
        where: { id: w1 },
        data: {
          createdAt: created,
          responseDueAt: new Date(created.getTime() + 3_600_000),
          respondedAt: new Date(created.getTime() + 600_000),
        },
      });
      await tx.lead.update({
        where: { id: m1 },
        data: {
          createdAt: created,
          responseDueAt: new Date(created.getTime() + 3_600_000),
          respondedAt: new Date(created.getTime() + 3 * 3_600_000),
        },
      });
    });

    // w1 books a unit (approved by the owner) and pays; m1 has a completed site visit.
    const [unit] = await inv.units(1);
    const b = (
      await t
        .http()
        .post(`${api}/leads/${w1}/bookings`)
        .auth(exec.token, bearer)
        .send({ unitId: unit, agreedPriceMinor: PRICE })
        .expect(201)
    ).body.data.id;
    await t.http().post(`${api}/bookings/${b}/approve`).auth(org.token, bearer).expect(200);
    const pay = (
      await t
        .http()
        .post(`${api}/bookings/${b}/payments`)
        .auth(exec.token, bearer)
        .send({ amountMinor: '50000000', receivedOn: today(), method: 'UPI' })
        .expect(201)
    ).body.data.id;
    await t.http().post(`${api}/payments/${pay}/confirm`).auth(org.token, bearer).expect(200);
    const v = (
      await t
        .http()
        .post(`${api}/leads/${m1}/site-visits`)
        .auth(exec2.token, bearer)
        .send({ projectId: inv.projectId, scheduledAt: new Date(Date.now() + 30 * 60_000).toISOString() })
        .expect(201)
    ).body.data.id;
    await t
      .http()
      .post(`${api}/site-visits/${v}/complete`)
      .auth(exec2.token, bearer)
      .send({ interest: 'HOT', feedback: 'Liked it' })
      .expect(200);

    report = (await overview(org.token).expect(200)).body.data;
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  it('counts the period’s leads by source and campaign, and how far they got', () => {
    // A step counts every lead that reached it or a later one (F-10): the booked lead had no visit but counts as visited.
    expect(report.funnel).toMatchObject({ created: 6, qualified: 2, visitScheduled: 2, visitCompleted: 2, bookingRequested: 1, booked: 1 });
    expect(report.funnel.contacted).toBeGreaterThanOrEqual(2);
    expect(report.sources).toEqual([
      { source: 'WEBSITE', leads: 3, qualified: 1, visited: 1, booked: 1, merged: 0 },
      { source: 'META_ADS', leads: 2, qualified: 1, visited: 1, booked: 0, merged: 0 },
      { source: 'WALK_IN', leads: 1, qualified: 0, visited: 0, booked: 0, merged: 0 },
    ]);
    expect(report.campaigns).toEqual([
      { campaign: 'Diwali', source: 'WEBSITE', leads: 3, booked: 1, merged: 0 },
      { campaign: 'Launch', source: 'META_ADS', leads: 2, booked: 0, merged: 0 },
    ]);
  });

  it('measures first responses against the deadline', () => {
    expect(report.response).toMatchObject({
      leadsWithDeadline: 2,
      responded: 2,
      respondedOnTime: 1,
      respondedLate: 1,
      missed: 0,
      medianMinutes: 10,
      p90Minutes: 180,
      sampled: false,
    });
  });

  it('shows open leads by stage, the team, bookings, visits and money in the period', () => {
    const total = report.pipeline.reduce((s: number, p: { leads: number }) => s + p.leads, 0);
    expect(total).toBe(7); // open leads now, including the one created before the period
    expect(report.pipeline[0]).toMatchObject({ key: 'new_inquiry' });
    const byOwner = Object.fromEntries(report.team.map((r: { owner: { id: string }; leads: number; booked: number }) => [r.owner.id, r]));
    expect(byOwner[exec.membershipId]).toMatchObject({ leads: 3, booked: 1 });
    expect(byOwner[exec2.membershipId]).toMatchObject({ leads: 2, visited: 1 });
    expect(report.team[0].owner.id).toBe(exec.membershipId);
    expect(report.sales).toMatchObject({
      booked: 1,
      bookedValue: [{ currency: 'INR', amountMinor: PRICE }],
      discounts: [{ currency: 'INR', amountMinor: '0' }],
      cancelled: 0,
      waitingForApproval: 0,
    });
    expect(report.visits).toEqual({ scheduled: 1, completed: 1, noShow: 0, cancelled: 0, upcoming: 0 });
    expect(report.collections).toEqual({
      payments: 1,
      received: [{ currency: 'INR', amountMinor: '50000000' }],
      refunded: [],
      awaitingConfirmation: [],
    });
    expect(report.period).toMatchObject({ timezone: 'Asia/Kolkata', to: today() });
  });

  it('filters by project', async () => {
    const r = (await overview(org.token, { projectId: inv.projectId }).expect(200)).body.data;
    // Leads count when they are interested in the project (booking or visiting sets it).
    const interested = await ownerTx(t, (tx) =>
      tx.lead.count({
        where: { organizationId: org.org.id, projectId: inv.projectId, createdAt: { gt: new Date(Date.now() - 8 * 86_400_000) } },
      }),
    );
    expect(interested).toBeGreaterThan(0);
    expect(r.funnel.created).toBe(interested);
    expect(r.sales.booked).toBe(1); // the booking is for a unit of this project
    expect(r.visits.completed).toBe(1);
  });

  it('keeps to the member’s data scope, and leaves money out without payment access', async () => {
    const mine = (await overview(analystOwn.token).expect(200)).body.data;
    expect(mine.funnel.created).toBe(1);
    expect(mine.sources).toEqual([{ source: 'WALK_IN', leads: 1, qualified: 0, visited: 0, booked: 0, merged: 0 }]);
    expect(mine.sales.booked).toBe(0);
    expect(mine.team).toHaveLength(1);
    expect(mine.collections).toBeNull();
  });

  it('validates the period', async () => {
    await t.http().get(`${api}/analytics/overview`).auth(org.token, bearer).expect(400);
    await overview(org.token, { from: '2026-13-01' }).expect(400);
    await overview(org.token, { projectId: 'nope' }).expect(400);
    await overview(org.token, { extra: '1' }).expect(400);
    expect((await overview(org.token, { from: today(), to: shift(today(), -1) }).expect(422)).body.code).toBe('INVALID_PERIOD');
    expect((await overview(org.token, { from: shift(today(), -400) }).expect(422)).body.code).toBe('PERIOD_TOO_LONG');
    await overview(org.token, { from: shift(today(), -365) }).expect(200);
  });

  it('never counts another organization’s data', async () => {
    const r = (await overview(other.token).expect(200)).body.data;
    expect(r.funnel.created).toBe(1);
    expect(r.sales.booked).toBe(0);
    expect(r.collections.received).toEqual([]);
    const withOurProject = (await overview(other.token, { projectId: inv.projectId }).expect(200)).body.data;
    expect(withOurProject.sales.booked).toBe(0);
    expect(withOurProject.visits.completed).toBe(0);
  });

  it('counts a merged lead once, so sources add up to the funnel, and still credits the merged-away source (F-09)', async () => {
    const before = (await overview(org.token).expect(200)).body.data;
    const meta = await lead(exec2.token, 'META_ADS', 'Retarget');
    const call = await lead(exec.token, 'INCOMING_CALL');
    await ownerTx(t, (tx) => tx.lead.update({ where: { id: call }, data: { qualification: 'QUALIFIED' } }));
    await t.http().post(`${api}/leads/${call}/merge`).auth(org.token, bearer).send({ otherLeadId: meta }).expect(200);

    const r = (await overview(org.token).expect(200)).body.data;
    type Row = { source: string; leads: number; merged: number };
    const total = (rows: Row[]) => rows.reduce((n, x) => n + x.leads, 0);
    // One person, one lead: the funnel and the sources both count them once, under the surviving lead's source.
    expect(r.funnel.created).toBe(before.funnel.created + 1);
    expect(total(r.sources)).toBe(r.funnel.created);
    expect(total(before.sources)).toBe(before.funnel.created);
    expect(r.sources).toEqual(
      expect.arrayContaining([
        { source: 'META_ADS', leads: 2, qualified: 1, visited: 1, booked: 0, merged: 1 },
        { source: 'INCOMING_CALL', leads: 1, qualified: 1, visited: 0, booked: 0, merged: 0 },
      ]),
    );
    // The merged-away lead keeps its own source and campaign on its record.
    const kept = await ownerTx(t, (tx) =>
      tx.lead.findUniqueOrThrow({ where: { id: meta }, select: { source: true, campaign: true, mergedIntoId: true } }),
    );
    expect(kept).toEqual({ source: 'META_ADS', campaign: 'Retarget', mergedIntoId: call });
    expect(r.campaigns).toContainEqual({ campaign: 'Retarget', source: 'META_ADS', leads: 0, booked: 0, merged: 1 });
    // A member who cannot see the surviving lead does not see the merged one either.
    const mine = (await overview(analystOwn.token).expect(200)).body.data;
    expect(mine.sources).toEqual([{ source: 'WALK_IN', leads: 1, qualified: 0, visited: 0, booked: 0, merged: 0 }]);
  });
});

describe('Analytics authorization matrix', () => {
  let t: TestApp;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const cases_: Call[] = [
    {
      name: 'GET /analytics/overview',
      perm: 'analytics:read',
      run: (tk) => status(t.http().get(`${api}/analytics/overview`).query({ from: '2026-12-01', to: '2026-12-02' }).auth(tk, bearer)),
    },
  ];
  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'stats-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'stats-matrix', [role.key], `${role.key}@stats-matrix.test`)).token);
    }
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const code = await cases_.find((c) => c.name === name)!.run(tokens.get(roleKey)!);
    if (allowed) expect(code).toBe(200);
    else expect(code).toBe(403);
  });
});
