import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { uuidv7 } from '../src/common/uuid';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { todayIn } from '../src/modules/campaigns/campaign-rules';
import { BudgetAlertsService } from '../src/modules/budgets/budget-alerts.service';
import { addDays } from '../src/modules/budgets/budget-rules';
import { addMember, createTestApp, login, newOrg, ownerTx, PASSWORD, resetDatabase, resetRateLimits, TestApp } from './harness';

/**
 * Campaign budgets with approvals and alerts (Milestone M3, ADR 0036): total exposure, routing by role
 * limit with the Owner as fallback, the stricter of the rules at request and today's, maker-checker in the
 * API and the database, versions, reductions that apply at once and must be applied on the platform within
 * the deadline, daily spend replaced not added, alerts once per version, auto-pause, currencies kept apart,
 * data scope, tenant isolation and the authorization matrix.
 */
const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
/** Rupees as paise, as a string. */
const r = (rupees: number) => String(BigInt(rupees) * 100n);
const today = () => todayIn('Asia/Kolkata');
const day = (offset: number) => addDays(today(), offset);
const HOUR = 3_600_000;

type Member = { membershipId: string; token: string };

describe('Campaign budgets (M3)', () => {
  let t: TestApp;
  let db: PrismaService;
  let alerts: BudgetAlertsService;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  const m: Record<string, Member> = {};
  const co: Record<'a' | 'b', string> = { a: '', b: '' };
  const roleId: Record<string, string> = {};

  const get = (path: string, token: string) => t.http().get(`${api}${path}`).auth(token, bearer);
  const post = (path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const patch = (path: string, token: string, body: Record<string, unknown>) =>
    t.http().patch(`${api}${path}`).auth(token, bearer).send(body);
  const put = (path: string, token: string, body: Record<string, unknown>) => t.http().put(`${api}${path}`).auth(token, bearer).send(body);

  async function member(name: string, role: string, branchId?: string) {
    const email = `${name.toLowerCase()}@budget.test`;
    const res = await post('/members', org.token, { email, fullName: name, roleKeys: [role], ...(branchId ? { branchId } : {}) }).expect(
      201,
    );
    await t
      .http()
      .post(`${api}/invitations/accept`)
      .send({ token: t.mail.tokenFor(email), password: PASSWORD })
      .expect(204);
    m[name] = { membershipId: res.body.data.id, token: await login(t, email, PASSWORD, 'budget') };
  }
  async function campaign(body: Record<string, unknown> = {}, token = m.mkt.token) {
    const res = await post('/campaigns', token, { companyId: co.a, name: `Campaign ${++seq}`, channel: 'meta_ads', ...body }).expect(201);
    return res.body.data as { id: string; code: string; status: string; version: number };
  }
  const daily = (rupees: number, days = 30, extra: Record<string, unknown> = {}) => ({
    type: 'DAILY',
    dailyMinor: r(rupees),
    startDate: day(0),
    endDate: day(days - 1),
    ...extra,
  });
  const ask = (campaignId: string, body: Record<string, unknown>, token = m.mkt.token) =>
    post(`/campaigns/${campaignId}/budgets`, token, body);
  const approve = (id: string, token: string, body: Record<string, unknown> = {}) => post(`/budgets/${id}/approve`, token, body);
  const setLimits = (limits: Record<string, number | null>) =>
    put('/approval-rules/budget', org.token, {
      limits: Object.entries(limits).map(([k, v]) => ({ roleId: roleId[k], maxAmountMinor: v === null ? null : r(v) })),
    }).expect(200);
  const notices = (memberId: string, kind: string) =>
    ownerTx(t, (tx) => tx.notification.findMany({ where: { memberId, kind }, orderBy: { id: 'asc' } }));
  const alertKeys = (campaignId: string) =>
    ownerTx(t, async (tx) => (await tx.budgetAlert.findMany({ where: { campaignId }, orderBy: { id: 'asc' } })).map((a) => a.key));
  const status = async (campaignId: string) => (await get(`/campaigns/${campaignId}`, org.token).expect(200)).body.data.status as string;
  /** A paid campaign with an approved daily budget, started. */
  async function running(rupeesPerDay = 1000, days = 10) {
    const c = await campaign();
    const b = (await ask(c.id, daily(rupeesPerDay, days)).expect(201)).body.data;
    await approve(b.id, org.token).expect(200);
    await patch(`/campaigns/${c.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(200);
    return { c, b };
  }
  const spend = (campaignId: string, entries: Record<string, unknown>[], token = m.mkt.token) =>
    put(`/campaigns/${campaignId}/spend`, token, { entries });

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    db = t.app.get(PrismaService);
    alerts = t.app.get(BudgetAlertsService);
    org = await newOrg(t, 'budget');
    other = await newOrg(t, 'budget-other');
    co.a = (await post('/companies', org.token, { name: 'Alpha Homes' }).expect(201)).body.data.id;
    co.b = (await post('/companies', org.token, { name: 'Beta Builders' }).expect(201)).body.data.id;
    const branchA = (await post('/branches', org.token, { companyId: co.a, name: 'Pune' }).expect(201)).body.data.id;
    const branchB = (await post('/branches', org.token, { companyId: co.b, name: 'Mumbai' }).expect(201)).body.data.id;
    await member('admin', 'org_admin');
    await member('mkt', 'marketing_manager', branchA);
    await member('mkt2', 'marketing_manager', branchA);
    await member('mktB', 'marketing_manager', branchB);
    await member('exec', 'marketing_executive', branchA);
    await member('finance', 'finance', branchA);
    for (const role of (await get('/roles', org.token).expect(200)).body.data as { key: string; id: string }[]) roleId[role.key] = role.id;
    await setLimits({ marketing_manager: 200_000, org_admin: 500_000 });
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  // ─── Requests and routing ──────────────────────────────────────────────────

  describe('requests and routing', () => {
    it('keeps a paid campaign from starting without an approved budget, and lets an organic one start', async () => {
      const paid = await campaign();
      const res = await patch(`/campaigns/${paid.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(422);
      expect(res.body.code).toBe('BUDGET_REQUIRED');
      const organic = await campaign({ channel: 'website' });
      await patch(`/campaigns/${organic.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(200);
    });

    it('counts a daily budget as daily × days, stores the rule snapshot and routes it to members whose limit covers it', async () => {
      const c = await campaign();
      const b = (await ask(c.id, daily(5000, 30, { note: 'Diwali push' })).expect(201)).body.data;
      expect(b).toMatchObject({
        number: 1,
        kind: 'REQUEST',
        type: 'DAILY',
        currency: 'INR',
        requestedDailyMinor: r(5000),
        requestedTotalMinor: r(150_000),
        approvedDailyMinor: null,
        approvedTotalMinor: null,
        status: 'REQUESTED',
        requestedBy: { id: m.mkt.membershipId },
        routedTo: { ownerFallback: false },
        allowed: { decide: false, withdraw: true, confirmApplied: false },
      });
      expect(b.routedTo.roles.sort()).toEqual(['marketing_manager', 'org_admin']);
      const row = await ownerTx(t, (tx) => tx.campaignBudget.findUniqueOrThrow({ where: { id: b.id } }));
      const snap = row.ruleSnapshot as { rules: { roleKey: string; maxAmountMinor: string }[] };
      expect(snap.rules.map((x) => [x.roleKey, x.maxAmountMinor]).sort()).toEqual([
        ['marketing_manager', r(200_000)],
        ['org_admin', r(500_000)],
      ]);
      // The other marketing manager and the admin are told; the requester and finance (no limit) are not.
      expect(await notices(m.mkt2.membershipId, 'budget.approval_requested')).toHaveLength(1);
      expect(await notices(m.admin.membershipId, 'budget.approval_requested')).toHaveLength(1);
      expect(await notices(m.mkt.membershipId, 'budget.approval_requested')).toHaveLength(0);
      expect(await notices(m.finance.membershipId, 'budget.approval_requested')).toHaveLength(0);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirstOrThrow({ where: { entityId: b.id, action: 'budget.requested' } }));
      expect(audit.after).toMatchObject({ requestedTotalMinor: r(150_000), ownerFallback: false });
      await post(`/budgets/${b.id}/withdraw`, m.mkt.token).expect(200);
    });

    it('sends a request no limit covers to the Owner', async () => {
      const c = await campaign();
      const b = (await ask(c.id, { type: 'LIFETIME', lifetimeMinor: r(900_000), startDate: day(1), endDate: day(20) }).expect(201)).body
        .data;
      expect(b.routedTo).toEqual({ count: 1, ownerFallback: true, roles: ['org_owner'] });
      expect(await notices(org.ownerMembershipId, 'budget.approval_requested')).toHaveLength(1);
      expect((await approve(b.id, m.admin.token).expect(403)).body.code).toBe('OVER_LIMIT');
      await approve(b.id, org.token).expect(200);
    });

    it('allows one waiting request per campaign, and only the requester withdraws it', async () => {
      const c = await campaign();
      const b = (await ask(c.id, daily(1000, 10)).expect(201)).body.data;
      expect((await ask(c.id, daily(900, 10)).expect(409)).body.code).toBe('BUDGET_REQUEST_WAITING');
      await post(`/budgets/${b.id}/withdraw`, m.mkt2.token).expect(403);
      expect((await post(`/budgets/${b.id}/withdraw`, m.mkt.token).expect(200)).body.data.status).toBe('WITHDRAWN');
      expect((await post(`/budgets/${b.id}/withdraw`, m.mkt.token).expect(409)).body.code).toBe('BUDGET_ALREADY_DECIDED');
      const again = (await ask(c.id, daily(900, 10)).expect(201)).body.data;
      expect(again.number).toBe(2);
    });

    it('validates amounts, dates and the split', async () => {
      const c = await campaign();
      const code = async (body: Record<string, unknown>, s: number) => (await ask(c.id, body).expect(s)).body.code;
      await ask(c.id, { type: 'DAILY', startDate: day(0), endDate: day(1) }).expect(400);
      await ask(c.id, { type: 'DAILY', dailyMinor: '0', startDate: day(0), endDate: day(1) }).expect(400);
      await ask(c.id, { type: 'DAILY', dailyMinor: '1.5', startDate: day(0), endDate: day(1) }).expect(400);
      await ask(c.id, { type: 'LIFETIME', startDate: day(0), endDate: day(1) }).expect(400);
      await ask(c.id, { ...daily(10), currency: 'rupees' }).expect(400);
      await ask(c.id, { ...daily(10), extra: true }).expect(400);
      expect(await code({ ...daily(10), startDate: day(5), endDate: day(1) }, 422)).toBe('INVALID_DATES');
      expect(await code({ ...daily(10), startDate: day(-10), endDate: day(-1) }, 422)).toBe('BUDGET_ENDED');
      expect(
        await code(
          {
            ...daily(10, 10),
            split: [
              { dimension: 'PLATFORM', key: 'META', amountMinor: r(80) },
              { dimension: 'PLATFORM', key: 'GOOGLE', amountMinor: r(30) },
            ],
          },
          422,
        ),
      ).toBe('INVALID_SPLIT');
      const ok = (await ask(c.id, { ...daily(10, 10), split: [{ dimension: 'PLATFORM', key: 'META', amountMinor: r(100) }] }).expect(201))
        .body.data;
      expect(ok.split).toEqual([{ dimension: 'PLATFORM', key: 'META', amountMinor: r(100) }]);
    });

    it('refuses a budget for a closed campaign', async () => {
      const c = await campaign({ channel: 'website' });
      await patch(`/campaigns/${c.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(200);
      await patch(`/campaigns/${c.id}`, m.mkt.token, { status: 'COMPLETED' }).expect(200);
      expect((await ask(c.id, daily(10)).expect(422)).body.code).toBe('CAMPAIGN_CLOSED');
    });
  });

  // ─── Decisions ─────────────────────────────────────────────────────────────

  describe('decisions', () => {
    it('never lets the requester decide, in the API or the database', async () => {
      const c = await campaign({}, org.token);
      const b = (await ask(c.id, daily(100, 5), org.token).expect(201)).body.data;
      expect((await approve(b.id, org.token).expect(403)).body.code).toBe('SELF_APPROVAL');
      expect((await post(`/budgets/${b.id}/reject`, org.token, { note: 'no' }).expect(403)).body.code).toBe('SELF_APPROVAL');
      await expect(
        ownerTx(t, (tx) =>
          tx.campaignBudget.update({
            where: { id: b.id },
            data: { status: 'REJECTED', decidedById: org.ownerMembershipId, decidedAt: new Date(), decisionNote: 'self' },
          }),
        ),
      ).rejects.toThrow(/campaign_budgets_decider_not_requester/);
      await approve(b.id, m.mkt.token).expect(200);
    });

    it('lets an approver approve within their limit, or less than asked, and keeps requested and approved apart', async () => {
      const c = await campaign();
      const b = (await ask(c.id, daily(5000, 30)).expect(201)).body.data;
      const waiting = (await get('/budgets/waiting', m.mkt2.token).expect(200)).body.data.map((x: { id: string }) => x.id);
      expect(waiting).toContain(b.id);
      expect((await get('/budgets/waiting', m.mkt.token).expect(200)).body.data.map((x: { id: string }) => x.id)).not.toContain(b.id);
      expect((await get(`/budgets/${b.id}`, m.mkt2.token).expect(200)).body.data.allowed.decide).toBe(true);
      await approve(b.id, m.mkt2.token, { approvedDailyMinor: r(6000) }).expect(422);
      const done = (await approve(b.id, m.mkt2.token, { approvedDailyMinor: r(4000), note: 'Start lower' }).expect(200)).body.data;
      expect(done).toMatchObject({
        status: 'APPROVED',
        requestedDailyMinor: r(5000),
        requestedTotalMinor: r(150_000),
        approvedDailyMinor: r(4000),
        approvedTotalMinor: r(120_000),
        decidedBy: { id: m.mkt2.membershipId },
        decisionNote: 'Start lower',
      });
      const row = await ownerTx(t, (tx) => tx.campaignBudget.findUniqueOrThrow({ where: { id: b.id } }));
      expect(row.decisionBasis).toMatchObject({ basis: { roleKey: 'marketing_manager', maxAmountMinor: r(200_000) } });
      const told = await notices(m.mkt.membershipId, 'budget.approved');
      expect(told.at(-1)?.body).toMatch(/Less than the/);
      expect((await approve(b.id, m.admin.token).expect(409)).body.code).toBe('BUDGET_ALREADY_DECIDED');
    });

    it('refuses an approver over their limit, and members with no limit', async () => {
      const c = await campaign();
      const b = (await ask(c.id, daily(10_000, 30)).expect(201)).body.data;
      expect((await approve(b.id, m.mkt2.token).expect(403)).body.code).toBe('OVER_LIMIT');
      expect((await approve(b.id, m.finance.token).expect(403)).body.code).toBe('NO_LIMIT');
      // Approving less brings it within the limit.
      await approve(b.id, m.mkt2.token, { approvedDailyMinor: r(6000) }).expect(200);
    });

    it('applies the stricter of the limit at request and today’s', async () => {
      const c1 = await campaign();
      const lowered = (await ask(c1.id, daily(5000, 30)).expect(201)).body.data; // ₹1,50,000 under a ₹2,00,000 limit
      const c2 = await campaign();
      const raised = (await ask(c2.id, daily(10_000, 30)).expect(201)).body.data; // ₹3,00,000: over it
      await setLimits({ marketing_manager: 100_000, org_admin: 500_000 });
      expect((await approve(lowered.id, m.mkt2.token).expect(403)).body.code).toBe('OVER_LIMIT');
      await setLimits({ marketing_manager: 400_000, org_admin: 500_000 });
      expect((await approve(raised.id, m.mkt2.token).expect(403)).body.code).toBe('OVER_LIMIT_AT_REQUEST');
      await approve(lowered.id, m.mkt2.token).expect(200);
      await setLimits({ marketing_manager: 200_000, org_admin: 500_000 });
      await approve(raised.id, m.admin.token).expect(200);
    });

    it('needs a reason to reject or send back, and tells the requester', async () => {
      const c = await campaign();
      const b1 = (await ask(c.id, daily(100, 5)).expect(201)).body.data;
      await post(`/budgets/${b1.id}/reject`, m.mkt2.token, {}).expect(400);
      await post(`/budgets/${b1.id}/reject`, m.mkt2.token, { note: '   ' }).expect(400);
      expect((await post(`/budgets/${b1.id}/send-back`, m.mkt2.token, { note: 'Split by platform' }).expect(200)).body.data).toMatchObject({
        status: 'SENT_BACK',
        decisionNote: 'Split by platform',
      });
      const b2 = (await ask(c.id, daily(100, 5)).expect(201)).body.data;
      expect((await post(`/budgets/${b2.id}/reject`, m.mkt2.token, { note: 'Not this quarter' }).expect(200)).body.data.status).toBe(
        'REJECTED',
      );
      expect((await notices(m.mkt.membershipId, 'budget.rejected')).at(-1)?.body).toBe('Not this quarter');
      expect(await notices(m.mkt.membershipId, 'budget.sent_back')).not.toHaveLength(0);
    });

    it('leaves one decision when two approvers act at once', async () => {
      const c = await campaign();
      const b = (await ask(c.id, daily(100, 5)).expect(201)).body.data;
      const [x, y] = await Promise.all([approve(b.id, m.mkt2.token), post(`/budgets/${b.id}/reject`, m.admin.token, { note: 'No' })]);
      expect([x.status, y.status].sort()).toEqual([200, 409]);
      const row = await ownerTx(t, (tx) => tx.campaignBudget.findUniqueOrThrow({ where: { id: b.id } }));
      expect(['APPROVED', 'REJECTED']).toContain(row.status);
    });

    it('keeps one approved version per campaign: a new approval supersedes the old one', async () => {
      const { c, b } = await running(1000, 10);
      const more = (await ask(c.id, daily(2000, 10)).expect(201)).body.data;
      expect(more.number).toBe(2);
      await approve(more.id, m.mkt2.token).expect(200);
      const list = (await get(`/campaigns/${c.id}/budgets`, m.mkt.token).expect(200)).body.data;
      expect(list.map((x: { number: number; status: string }) => [x.number, x.status])).toEqual([
        [2, 'APPROVED'],
        [1, 'SUPERSEDED'],
      ]);
      expect(list[1].id).toBe(b.id);
      // The database allows only forward moves.
      await expect(
        ownerTx(t, (tx) => tx.campaignBudget.update({ where: { id: b.id }, data: { status: 'APPROVED', supersededAt: null } })),
      ).rejects.toThrow(/cannot move/);
    });

    it('lets a marketing executive ask for their own campaign’s budget but not decide', async () => {
      const own = await campaign({ name: 'Exec campaign' }, m.exec.token);
      const b = (await ask(own.id, daily(100, 5), m.exec.token).expect(201)).body.data;
      await approve(b.id, m.exec.token).expect(403);
      await get('/budgets/waiting', m.exec.token).expect(403);
      await approve(b.id, m.mkt.token).expect(200);
    });
  });

  // ─── Reductions ────────────────────────────────────────────────────────────

  describe('lowering a budget', () => {
    it('applies a lower amount at once, needs it applied on the platform, and blocks more money until it is', async () => {
      const { c, b } = await running(1000, 10);
      const low = (await ask(c.id, daily(800, 10)).expect(201)).body.data;
      expect(low).toMatchObject({
        kind: 'REDUCTION',
        status: 'APPROVED',
        approvedDailyMinor: r(800),
        approvedTotalMinor: r(8000),
        decidedBy: null,
        allowed: { confirmApplied: true },
      });
      expect(Date.parse(low.applyDueAt) - Date.now()).toBeGreaterThan(55 * 60_000);
      expect((await get(`/budgets/${b.id}`, m.mkt.token).expect(200)).body.data.status).toBe('SUPERSEDED');
      expect((await ask(c.id, daily(1500, 10)).expect(422)).body.code).toBe('LOWER_BUDGET_NOT_APPLIED');
      await post(`/budgets/${low.id}/applied`, m.mkt.token).expect(200);
      await ask(c.id, daily(1500, 10)).expect(201);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityId: low.id }, orderBy: { id: 'asc' } }));
      expect(audit.map((a) => a.action)).toEqual(['budget.reduced', 'budget.applied_confirmed']);
    });

    it('pauses the campaign when the lowered budget is not confirmed in time, and keeps it paused until it is', async () => {
      const { c } = await running(1000, 10);
      const low = (await ask(c.id, daily(500, 10)).expect(201)).body.data;
      await alerts.runAll(new Date(Date.now() + 30 * 60_000));
      expect(await status(c.id)).toBe('ACTIVE');
      await alerts.runAll(new Date(Date.now() + 2 * HOUR));
      expect(await status(c.id)).toBe('PAUSED');
      expect(await alertKeys(c.id)).toContain('not_applied');
      const notice = (await notices(m.mkt.membershipId, 'budget.not_applied')).at(-1);
      expect(notice?.body).toMatch(/Ads Manager/);
      expect((await patch(`/campaigns/${c.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(422)).body.code).toBe('LOWER_BUDGET_NOT_APPLIED');
      await post(`/budgets/${low.id}/applied`, m.mkt.token).expect(200);
      await patch(`/campaigns/${c.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(200);
      // Raised once only.
      await alerts.runAll(new Date(Date.now() + 3 * HOUR));
      expect((await alertKeys(c.id)).filter((k) => k === 'not_applied')).toHaveLength(1);
      const paused = await ownerTx(t, (tx) => tx.auditLog.findFirstOrThrow({ where: { entityId: c.id, action: 'campaign.auto_paused' } }));
      expect(paused.actorType).toBe('SYSTEM');
    });

    it('treats a lower amount from someone who may not change budgets as a request', async () => {
      const own = await campaign({ name: 'Exec lowers' }, m.exec.token);
      const b = (await ask(own.id, daily(100, 5), m.exec.token).expect(201)).body.data;
      await approve(b.id, m.mkt.token).expect(200);
      const lower = (await ask(own.id, daily(50, 5), m.exec.token).expect(201)).body.data;
      expect(lower).toMatchObject({ kind: 'REQUEST', status: 'REQUESTED' });
    });
  });

  // ─── Spend and alerts ──────────────────────────────────────────────────────

  describe('spend and alerts', () => {
    it('replaces a day’s figure instead of adding to it, and audits every change', async () => {
      const { c } = await running(1000, 10);
      await spend(c.id, [{ date: day(0), amountMinor: r(700) }]).expect(200);
      await spend(c.id, [{ date: day(0), amountMinor: r(900), note: 'Corrected from Ads Manager' }]).expect(200);
      const same = (await spend(c.id, [{ date: day(0), amountMinor: r(900), note: 'Corrected from Ads Manager' }]).expect(200)).body.data;
      expect(same.changed).toBe(0);
      const rows = (await get(`/campaigns/${c.id}/spend`, m.mkt.token).expect(200)).body.data;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        date: day(0),
        source: 'MANUAL',
        amountMinor: r(900),
        currency: 'INR',
        enteredBy: { id: m.mkt.membershipId },
      });
      const sum = (await get(`/campaigns/${c.id}/budget-summary`, m.mkt.token).expect(200)).body.data;
      expect(sum.pacing).toMatchObject({ spentMinor: r(900), remainingMinor: r(9100) });
      expect(sum).toMatchObject({ gstIncluded: false, spendSource: 'manual', current: { approvedTotalMinor: r(10_000) } });
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findMany({ where: { entityId: c.id, action: 'campaign_spend.updated' }, orderBy: { id: 'asc' } }),
      );
      expect(audit).toHaveLength(2);
      expect(audit[1].before).toEqual([{ date: day(0), amountMinor: r(700), currency: 'INR' }]);
    });

    it('refuses future days, repeated days and draft campaigns', async () => {
      const { c } = await running(1000, 10);
      expect((await spend(c.id, [{ date: day(1), amountMinor: r(1) }]).expect(422)).body.code).toBe('FUTURE_DAY');
      expect(
        (
          await spend(c.id, [
            { date: day(0), amountMinor: r(1) },
            { date: day(0), amountMinor: r(2) },
          ]).expect(422)
        ).body.code,
      ).toBe('DUPLICATE_DAY');
      await spend(c.id, [{ date: day(0), amountMinor: '-1' }]).expect(400);
      await spend(c.id, []).expect(400);
      const draft = await campaign();
      expect((await spend(draft.id, [{ date: day(0), amountMinor: r(1) }]).expect(422)).body.code).toBe('CAMPAIGN_NOT_STARTED');
    });

    it('raises 80% and 100% once each per budget version, and over the limit', async () => {
      const { c } = await running(1000, 10);
      const r1 = (await spend(c.id, [{ date: day(0), amountMinor: r(8000) }]).expect(200)).body.data;
      expect(r1.alertsRaised).toEqual(['threshold:80', 'daily:' + day(0)]);
      const r2 = (await spend(c.id, [{ date: day(0), amountMinor: r(8100) }]).expect(200)).body.data;
      expect(r2.alertsRaised).toEqual([]);
      await spend(c.id, [{ date: day(0), amountMinor: r(9600) }]).expect(200);
      await spend(c.id, [{ date: day(0), amountMinor: r(10_500) }]).expect(200);
      expect((await alertKeys(c.id)).sort()).toEqual(['buffer', `daily:${day(0)}`, 'over_limit', 'threshold:100', 'threshold:80'].sort());
      // Alerts go to the campaign owner (the requester) once each, by key.
      const told = await ownerTx(t, (tx) =>
        tx.notification.findMany({ where: { memberId: m.mkt.membershipId, entityId: c.id, kind: 'budget.threshold' } }),
      );
      expect(told).toHaveLength(2);
      // Auto-pause is off by default: the campaign keeps running.
      expect(await status(c.id)).toBe('ACTIVE');
      const sum = (await get(`/campaigns/${c.id}/budget-summary`, m.mkt.token).expect(200)).body.data;
      expect(sum.alerts.map((a: { key: string }) => a.key)).toContain('over_limit');
    });

    it('pauses at the safety buffer when auto-pause is on, and keeps it paused until more is approved', async () => {
      const before = (await get('/marketing/budget-settings', m.mkt.token).expect(200)).body.data;
      expect(before).toMatchObject({
        thresholds: [80, 100],
        dailyOverPlanPercent: 20,
        safetyBufferPercent: 5,
        autoPause: false,
        applyWithinMinutes: 60,
      });
      const settings = {
        thresholds: [80, 100],
        dailyOverPlanPercent: 20,
        safetyBufferPercent: 5,
        autoPause: true,
        applyWithinMinutes: 60,
        notifyApprovers: true,
        email: true,
      };
      await put('/marketing/budget-settings', org.token, settings).expect(200);
      try {
        const { c } = await running(1000, 10);
        await spend(c.id, [{ date: day(0), amountMinor: r(9500) }]).expect(200);
        expect(await status(c.id)).toBe('PAUSED');
        expect((await patch(`/campaigns/${c.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(422)).body.code).toBe('BUDGET_USED_UP');
        const more = (await ask(c.id, daily(2000, 10)).expect(201)).body.data;
        await approve(more.id, m.mkt2.token).expect(200);
        await patch(`/campaigns/${c.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(200);
      } finally {
        await put('/marketing/budget-settings', org.token, { ...settings, autoPause: false }).expect(200);
      }
    });

    it('keeps a USD budget in USD: an INR limit does not cover it, and INR spend is not added to it', async () => {
      const c = await campaign();
      const b = (await ask(c.id, daily(10, 10, { currency: 'USD' })).expect(201)).body.data;
      expect(b).toMatchObject({ currency: 'USD', requestedTotalMinor: r(100), routedTo: { ownerFallback: true } });
      expect((await approve(b.id, m.mkt2.token).expect(403)).body.code).toBe('NO_LIMIT');
      await approve(b.id, org.token).expect(200);
      await patch(`/campaigns/${c.id}`, m.mkt.token, { status: 'ACTIVE' }).expect(200);
      await spend(c.id, [{ date: day(0), amountMinor: r(5) }]).expect(200);
      await spend(c.id, [{ date: day(-1), amountMinor: r(999_999), currency: 'INR' }]).expect(200);
      const sum = (await get(`/campaigns/${c.id}/budget-summary`, m.mkt.token).expect(200)).body.data;
      expect(sum.pacing.spentMinor).toBe(r(5));
      expect(sum.totalSpend.sort((x: { currency: string }, y: { currency: string }) => x.currency.localeCompare(y.currency))).toEqual([
        { currency: 'INR', amountMinor: r(999_999) },
        { currency: 'USD', amountMinor: r(5) },
      ]);
      expect(
        (await get(`/campaigns/${c.id}/spend`, m.mkt.token).expect(200)).body.data.find((x: { currency: string }) => x.currency === 'USD'),
      ).toBeTruthy();
    });

    it('validates and audits the settings', async () => {
      const ok = {
        thresholds: [100, 50, 50],
        dailyOverPlanPercent: 30,
        safetyBufferPercent: 10,
        autoPause: false,
        applyWithinMinutes: 30,
        notifyApprovers: false,
        email: false,
      };
      const saved = (await put('/marketing/budget-settings', org.token, ok).expect(200)).body.data;
      expect(saved).toMatchObject({ thresholds: [50, 100], safetyBufferPercent: 10, applyWithinMinutes: 30 });
      for (const bad of [
        { thresholds: [] },
        { thresholds: [0] },
        { safetyBufferPercent: 60 },
        { applyWithinMinutes: 1 },
        { dailyOverPlanPercent: 0 },
      ]) {
        await put('/marketing/budget-settings', org.token, { ...ok, ...bad }).expect(400);
      }
      await put('/marketing/budget-settings', m.mkt.token, ok).expect(403);
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirstOrThrow({ where: { action: 'budget_settings.updated', organizationId: org.org.id }, orderBy: { id: 'desc' } }),
      );
      expect(audit.after).toMatchObject({ thresholds: [50, 100] });
      await put('/marketing/budget-settings', org.token, {
        thresholds: [80, 100],
        dailyOverPlanPercent: 20,
        safetyBufferPercent: 5,
        autoPause: false,
        applyWithinMinutes: 60,
        notifyApprovers: true,
        email: true,
      }).expect(200);
    });
  });

  // ─── Scope and isolation ───────────────────────────────────────────────────

  describe('data scope', () => {
    it('hides another company’s campaign budgets from a company manager', async () => {
      const { c, b } = await running(100, 5);
      await get(`/campaigns/${c.id}/budgets`, m.mktB.token).expect(404);
      await get(`/budgets/${b.id}`, m.mktB.token).expect(404);
      await ask(c.id, daily(10), m.mktB.token).expect(404);
      await spend(c.id, [{ date: day(0), amountMinor: r(1) }], m.mktB.token).expect(404);
      const waitingFor = await ask(c.id, daily(200, 5)).expect(201);
      const seen = (await get('/budgets/waiting', m.mktB.token).expect(200)).body.data.map((x: { id: string }) => x.id);
      expect(seen).not.toContain(waitingFor.body.data.id);
      await post(`/budgets/${waitingFor.body.data.id}/approve`, m.mktB.token).expect(404);
    });
  });

  describe('tenant isolation', () => {
    it('treats another organization’s budgets, spend and settings as not found or separate', async () => {
      const { c, b } = await running(100, 5);
      await spend(c.id, [{ date: day(0), amountMinor: r(10) }]).expect(200);
      const tk = other.token;
      await get(`/campaigns/${c.id}/budgets`, tk).expect(404);
      await post(`/campaigns/${c.id}/budgets`, tk, daily(10)).expect(404);
      await get(`/campaigns/${c.id}/budget-summary`, tk).expect(404);
      await get(`/campaigns/${c.id}/spend`, tk).expect(404);
      await put(`/campaigns/${c.id}/spend`, tk, { entries: [{ date: day(0), amountMinor: '1' }] }).expect(404);
      await get(`/budgets/${b.id}`, tk).expect(404);
      await post(`/budgets/${b.id}/approve`, tk).expect(404);
      await post(`/budgets/${b.id}/reject`, tk, { note: 'x' }).expect(404);
      await post(`/budgets/${b.id}/send-back`, tk, { note: 'x' }).expect(404);
      await post(`/budgets/${b.id}/withdraw`, tk).expect(404);
      await post(`/budgets/${b.id}/applied`, tk).expect(404);
      expect((await get('/budgets/waiting', tk).expect(200)).body.data).toEqual([]);
      await put('/marketing/budget-settings', tk, {
        thresholds: [50],
        dailyOverPlanPercent: 20,
        safetyBufferPercent: 5,
        autoPause: true,
        applyWithinMinutes: 60,
        notifyApprovers: true,
        email: true,
      }).expect(200);
      expect((await get('/marketing/budget-settings', org.token).expect(200)).body.data).toMatchObject({
        thresholds: [80, 100],
        autoPause: false,
      });
    });

    it('keeps the rows apart in the database', async () => {
      const seen = await db.tenant({ organizationId: other.org.id, userId: '' }, async (tx) => ({
        budgets: await tx.campaignBudget.count({ where: { organizationId: org.org.id } }),
        spend: await tx.campaignSpend.count({ where: { organizationId: org.org.id } }),
        alerts: await tx.budgetAlert.count({ where: { organizationId: org.org.id } }),
        settings: await tx.budgetSettings.count({ where: { organizationId: org.org.id } }),
      }));
      expect(seen).toEqual({ budgets: 0, spend: 0, alerts: 0, settings: 0 });
      const anyCampaign = await ownerTx(t, (tx) => tx.campaign.findFirstOrThrow({ where: { organizationId: org.org.id } }));
      await expect(
        db.tenant({ organizationId: other.org.id, userId: '' }, (tx) =>
          tx.campaignSpend.create({
            data: {
              organizationId: org.org.id,
              campaignId: anyCampaign.id,
              spendDate: new Date(),
              source: 'MANUAL',
              amountMinor: 1n,
              currency: 'INR',
              enteredById: other.ownerMembershipId,
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/);
    });

    it('runs the job for each organization with its own settings', async () => {
      // The other organization's settings (threshold 50%, auto-pause on) never apply here.
      const { c } = await running(1000, 10);
      await spend(c.id, [{ date: day(0), amountMinor: r(5000) }]).expect(200);
      await alerts.runAll(new Date());
      expect(await alertKeys(c.id)).toEqual([`daily:${day(0)}`]);
      expect(await status(c.id)).toBe('ACTIVE');
    });
  });

  // ─── Authorization matrix ──────────────────────────────────────────────────

  describe('authorization matrix', () => {
    type Call = { name: string; allowed: (perms: PermissionKey[]) => boolean; run: (token: string) => Promise<number> };
    let c: { id: string };
    let budgetId: string;
    beforeAll(async () => {
      c = await campaign({ name: 'Matrix budget campaign' }, org.token);
      budgetId = (await ask(c.id, daily(100, 5), org.token).expect(201)).body.data.id;
    });
    const has =
      (...keys: PermissionKey[]) =>
      (perms: PermissionKey[]) =>
        keys.every((k) => perms.includes(k));
    const nobody = uuidv7();
    const calls: Call[] = [
      {
        name: 'GET /campaigns/:id/budgets',
        allowed: has('campaign:read'),
        run: async (tk) => (await get(`/campaigns/${c.id}/budgets`, tk)).status,
      },
      {
        name: 'POST /campaigns/:id/budgets',
        allowed: (p) => p.includes('campaign:read') && (p.includes('budget:request') || p.includes('budget:change')),
        run: async (tk) => (await post(`/campaigns/${nobody}/budgets`, tk, daily(10))).status,
      },
      {
        name: 'GET /campaigns/:id/budget-summary',
        allowed: has('campaign:read'),
        run: async (tk) => (await get(`/campaigns/${c.id}/budget-summary`, tk)).status,
      },
      {
        name: 'GET /campaigns/:id/spend',
        allowed: has('campaign:read'),
        run: async (tk) => (await get(`/campaigns/${c.id}/spend`, tk)).status,
      },
      {
        name: 'PUT /campaigns/:id/spend',
        allowed: has('campaign:read', 'spend:manage'),
        run: async (tk) => (await put(`/campaigns/${nobody}/spend`, tk, { entries: [{ date: day(0), amountMinor: '1' }] })).status,
      },
      {
        name: 'GET /budgets/waiting',
        allowed: has('campaign:read', 'budget:approve'),
        run: async (tk) => (await get('/budgets/waiting', tk)).status,
      },
      { name: 'GET /budgets/:id', allowed: has('campaign:read'), run: async (tk) => (await get(`/budgets/${budgetId}`, tk)).status },
      {
        name: 'POST /budgets/:id/approve',
        allowed: has('campaign:read', 'budget:approve'),
        run: async (tk) => (await post(`/budgets/${nobody}/approve`, tk)).status,
      },
      {
        name: 'POST /budgets/:id/reject',
        allowed: has('campaign:read', 'budget:approve'),
        run: async (tk) => (await post(`/budgets/${nobody}/reject`, tk, { note: 'x' })).status,
      },
      {
        name: 'POST /budgets/:id/send-back',
        allowed: has('campaign:read', 'budget:approve'),
        run: async (tk) => (await post(`/budgets/${nobody}/send-back`, tk, { note: 'x' })).status,
      },
      {
        name: 'POST /budgets/:id/withdraw',
        allowed: has('campaign:read', 'budget:request'),
        run: async (tk) => (await post(`/budgets/${nobody}/withdraw`, tk)).status,
      },
      {
        name: 'POST /budgets/:id/applied',
        allowed: has('campaign:read', 'budget:change'),
        run: async (tk) => (await post(`/budgets/${nobody}/applied`, tk)).status,
      },
      {
        name: 'GET /marketing/budget-settings',
        allowed: has('campaign:read'),
        run: async (tk) => (await get('/marketing/budget-settings', tk)).status,
      },
      {
        name: 'PUT /marketing/budget-settings',
        allowed: has('approval_rule:manage'),
        run: async (tk) => (await put('/marketing/budget-settings', tk, { thresholds: [0] })).status,
      },
    ];
    const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, call.allowed(role.permissions)] as const));

    const tokens = new Map<string, string>();
    it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
      if (!tokens.has(roleKey)) {
        await resetRateLimits();
        tokens.set(
          roleKey,
          roleKey === 'org_owner' ? org.token : (await addMember(t, org.token, 'budget', [roleKey], `${roleKey}-mx@budget.test`)).token,
        );
      }
      const code = await calls.find((x) => x.name === callName)!.run(tokens.get(roleKey)!);
      if (allowed) expect(code).not.toBe(403);
      else expect(code).toBe(403);
    });

    it('needs budget:request to ask for more money', async () => {
      // Finance can read campaigns but not ask for budgets.
      expect((await ask(c.id, daily(10), m.finance.token)).status).toBe(403);
    });

    it('gives budget permissions to marketing, admins and (approve only) finance', () => {
      const holders = (p: PermissionKey) =>
        SYSTEM_ROLES.filter((x) => x.permissions.includes(p))
          .map((x) => x.key)
          .sort();
      expect(holders('budget:request')).toEqual(['marketing_executive', 'marketing_manager', 'org_admin', 'org_owner']);
      expect(holders('budget:approve')).toEqual(['finance', 'marketing_manager', 'org_admin', 'org_owner']);
      expect(holders('budget:change')).toEqual(['marketing_manager', 'org_admin', 'org_owner']);
      expect(holders('spend:manage')).toEqual(['marketing_manager', 'org_admin', 'org_owner']);
    });
  });
});
