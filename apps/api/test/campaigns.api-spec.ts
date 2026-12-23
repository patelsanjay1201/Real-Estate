import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { uuidv7 } from '../src/common/uuid';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { CampaignBackfillService } from '../src/modules/campaigns/campaign-backfill.service';
import { enterLead } from '../src/modules/leads/lead-entry';
import { inventory, PRICE } from './booking-fixture';
import { addMember, createTestApp, login, newOrg, ownerTx, PASSWORD, resetDatabase, resetRateLimits, TestApp } from './harness';

/**
 * Campaigns and attribution (Milestone M1, ADR 0034): campaign records, ad ids entered by hand, the
 * attribution matcher, results by first, last and assisted touch, the backfill from old campaign names,
 * data scope by company, tenant isolation and the authorization matrix.
 */
const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const digits = () => String(10_000_000 + ++seq * 7919 + (Date.now() % 997) * 13).slice(-8);
const phone = () => `94${digits()}`;
const ip = () => `198.18.${(++seq % 200) + 1}.${(seq % 250) + 1}`;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

type Member = { membershipId: string; token: string };

describe('Campaigns and attribution (M1)', () => {
  let t: TestApp;
  let db: PrismaService;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  const m: Record<string, Member> = {};
  const co: Record<'a' | 'b', string> = { a: '', b: '' };
  const proj: Record<'a' | 'b' | 'a2', string> = { a: '', b: '', a2: '' };

  const get = (path: string, token: string) => t.http().get(`${api}${path}`).auth(token, bearer);
  const post = (path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const patch = (path: string, token: string, body: Record<string, unknown>) =>
    t.http().patch(`${api}${path}`).auth(token, bearer).send(body);
  const put = (path: string, token: string, body: Record<string, unknown>) => t.http().put(`${api}${path}`).auth(token, bearer).send(body);
  const del = (path: string, token: string) => t.http().delete(`${api}${path}`).auth(token, bearer);

  async function member(name: string, role: string, branchId?: string) {
    const email = `${name.toLowerCase()}@camp.test`;
    const res = await post('/members', org.token, { email, fullName: name, roleKeys: [role], ...(branchId ? { branchId } : {}) }).expect(
      201,
    );
    await t
      .http()
      .post(`${api}/invitations/accept`)
      .send({ token: t.mail.tokenFor(email), password: PASSWORD })
      .expect(204);
    m[name] = { membershipId: res.body.data.id, token: await login(t, email, PASSWORD, 'camp') };
  }
  async function campaign(body: Record<string, unknown> = {}, token = org.token) {
    const res = await post('/campaigns', token, { companyId: co.a, name: `Campaign ${++seq}`, channel: 'meta_ads', ...body }).expect(201);
    return res.body.data as { id: string; code: string; version: number; status: string; [k: string]: unknown };
  }
  async function source(body: Record<string, unknown> = {}) {
    const res = await post('/intake-sources', org.token, { name: `Form ${++seq}`, kind: 'API', channel: 'WEBSITE', ...body }).expect(201);
    return { key: res.body.key as string, id: res.body.data.id as string };
  }
  async function capture(key: string, body: Record<string, unknown>) {
    await t.http().post(`${api}/ingest/leads`).set('X-Forwarded-For', ip()).set('X-Api-Key', key).send(body).expect(202);
  }
  const leadByPhone = (p: string, orgId = org.org.id) =>
    ownerTx(
      t,
      async (tx) => (await tx.lead.findFirstOrThrow({ where: { contact: { phone: { endsWith: p } }, organizationId: orgId } })).id,
    );
  const touchesOf = (leadId: string) =>
    ownerTx(t, (tx) => tx.leadTouch.findMany({ where: { leadId }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] }));
  /** A lead from an ad platform, entered as the Meta and Google lead channels enter theirs. */
  async function adLead(attribution: Record<string, string | null>, extra: { projectId?: string | null; campaign?: string | null } = {}) {
    const p = `+91${digits()}${seq % 10}${(seq + 3) % 10}`;
    const r = await db.tenant({ organizationId: org.org.id, userId: '' }, (tx) =>
      enterLead(
        tx,
        t.app.get(AuditService),
        { organizationId: org.org.id, membershipId: null },
        {
          contact: { fullName: 'Ad Buyer', phone: p },
          source: 'META_ADS',
          campaign: extra.campaign ?? null,
          projectId: extra.projectId ?? null,
          ownerId: null,
          origin: 'SYSTEM',
          attribution,
          touch: { type: 'intake', id: uuidv7() },
        },
      ),
    );
    return r.kind === 'created' ? r.lead.id : r.leadId;
  }
  const campaignOf = async (leadId: string) => {
    const [first] = await touchesOf(leadId);
    return { campaignId: first.campaignId, match: first.campaignMatch };
  };

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    db = t.app.get(PrismaService);
    org = await newOrg(t, 'camp');
    other = await newOrg(t, 'camp-other');
    co.a = (await post('/companies', org.token, { name: 'Alpha Homes' }).expect(201)).body.data.id;
    co.b = (await post('/companies', org.token, { name: 'Beta Builders' }).expect(201)).body.data.id;
    const branchA = (await post('/branches', org.token, { companyId: co.a, name: 'Pune' }).expect(201)).body.data.id;
    const branchB = (await post('/branches', org.token, { companyId: co.b, name: 'Mumbai' }).expect(201)).body.data.id;
    proj.a = (await post('/projects', org.token, { companyId: co.a, name: 'Alpha Heights', city: 'Pune' }).expect(201)).body.data.id;
    proj.a2 = (await post('/projects', org.token, { companyId: co.a, name: 'Alpha Greens', city: 'Pune' }).expect(201)).body.data.id;
    proj.b = (await post('/projects', org.token, { companyId: co.b, name: 'Beta Towers', city: 'Mumbai' }).expect(201)).body.data.id;
    await member('admin', 'org_admin');
    await member('mktA', 'marketing_manager', branchA);
    await member('mktB', 'marketing_manager', branchB);
    await member('mktNoBranch', 'marketing_manager');
    await member('exec', 'marketing_executive', branchA);
    await member('exec2', 'marketing_executive', branchA);
    await member('finance', 'finance', branchA);
    await member('sales', 'sales_executive', branchA);
    m.otherOwner = { membershipId: other.ownerMembershipId, token: other.token };
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  // ─── Lists and settings ────────────────────────────────────────────────────

  describe('channels, objectives and settings', () => {
    it('starts every organization with the default channels and objectives', async () => {
      const channels = (await get('/marketing/channels', org.token).expect(200)).body.data;
      expect(channels.map((c: { key: string }) => c.key)).toEqual([
        'meta_ads',
        'google_ads',
        'facebook_organic',
        'instagram_organic',
        'whatsapp',
        'website',
        'property_portals',
        'referral',
        'events',
        'print',
        'hoardings',
        'other',
      ]);
      const objectives = (await get('/marketing/objectives', org.token).expect(200)).body.data;
      expect(objectives).toHaveLength(8);
      expect(objectives[0]).toEqual({ key: 'lead_generation', label: 'Lead generation', active: true, position: 0 });
    });

    it('adds, relabels and switches off channels, never deleting one a campaign uses', async () => {
      const radio = await campaign({ channel: 'print' });
      const before = (await get('/marketing/channels', org.token).expect(200)).body.data as { key: string; label: string }[];
      const items = before
        .filter((c) => c.key !== 'print')
        .map((c) => ({ key: c.key, label: c.key === 'other' ? 'Anything else' : c.label }));
      items.push({ key: 'radio', label: 'Radio' });
      const after = (await put('/marketing/channels', m.mktA.token, { items }).expect(200)).body.data;
      expect(after.find((c: { key: string }) => c.key === 'radio')).toMatchObject({ active: true });
      expect(after.find((c: { key: string }) => c.key === 'other')).toMatchObject({ label: 'Anything else' });
      expect(after.find((c: { key: string }) => c.key === 'print')).toMatchObject({ active: false });
      // A switched-off channel cannot be chosen again, but campaigns that use it keep it.
      await post('/campaigns', org.token, { companyId: co.a, name: 'New print', channel: 'print' }).expect(422);
      expect((await get(`/campaigns/${radio.id}`, org.token).expect(200)).body.data.channel).toEqual({ key: 'print', label: 'Print' });
      await campaign({ channel: 'radio' });
      // Bad lists are refused.
      await put('/marketing/channels', org.token, { items: [{ key: 'Bad Key', label: 'X' }] }).expect(400);
      await put('/marketing/channels', org.token, {
        items: [
          { key: 'radio', label: 'A' },
          { key: 'radio', label: 'B' },
        ],
      }).expect(422);
      await put('/marketing/channels', org.token, { items: [{ key: 'radio', label: 'Radio', active: false }] }).expect(422);
      // Put print back for later tests.
      await put('/marketing/channels', org.token, { items: [...items, { key: 'print', label: 'Print' }] }).expect(200);
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.count({ where: { organizationId: org.org.id, action: 'campaign_channels.updated' } }),
      );
      expect(audit).toBe(2);
    });

    it('keeps default settings until saved, then versions and audits them', async () => {
      const s = (await get('/marketing/settings', m.finance.token).expect(200)).body.data;
      expect(s).toEqual({ attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'NAME'], nameMatching: false, version: 0, updatedAt: null });
      await put('/marketing/settings', org.token, { attributionOrder: ['AD_ID', 'UTM', 'UTM', 'NAME'], nameMatching: false }).expect(400);
      await put('/marketing/settings', org.token, { attributionOrder: ['AD_ID', 'UTM', 'SOURCE'], nameMatching: false }).expect(400);
      await put('/marketing/settings', org.token, { attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'X'], nameMatching: false }).expect(400);
      const saved = (
        await put('/marketing/settings', org.token, { attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'NAME'], nameMatching: false }).expect(
          200,
        )
      ).body.data;
      expect(saved.version).toBe(1);
      await t
        .http()
        .put(`${api}/marketing/settings`)
        .auth(org.token, bearer)
        .set('If-Match', '0')
        .send({ attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'NAME'], nameMatching: true })
        .expect(412);
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirst({ where: { organizationId: org.org.id, action: 'marketing_settings.updated' } }),
      );
      expect(audit?.after).toEqual({ attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'NAME'], nameMatching: false });
    });

    it('lets only company-wide or wider campaign managers change settings', async () => {
      const body = { attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'NAME'], nameMatching: false };
      await put('/marketing/settings', m.exec.token, body).expect(403);
      await put('/marketing/channels', m.exec.token, { items: [{ key: 'other', label: 'Other' }] }).expect(403);
      await put('/marketing/settings', m.finance.token, body).expect(403);
      await put('/marketing/settings', m.mktA.token, body).expect(200);
    });
  });

  // ─── Campaign records ──────────────────────────────────────────────────────

  describe('campaign records', () => {
    it('creates a draft with a normalised code, defaults and an audit record', async () => {
      const res = await post('/campaigns', m.mktA.token, {
        companyId: co.a,
        projectId: proj.a,
        name: 'Diwali Skyvilla launch',
        code: ' diwali skyvilla ',
        channel: 'meta_ads',
        objective: 'lead_generation',
        startDate: day(-2),
        endDate: day(30),
        landingPage: 'https://example.com/skyvilla',
        utmSource: 'facebook',
        utmMedium: 'paid_social',
        targetLocation: 'Pune west',
        targetAudience: 'Families',
      }).expect(201);
      const c = res.body.data;
      expect(c).toMatchObject({
        code: 'DIWALI-SKYVILLA',
        name: 'Diwali Skyvilla launch',
        status: 'DRAFT',
        type: 'PAID',
        company: { id: co.a, name: 'Alpha Homes' },
        project: { id: proj.a, name: 'Alpha Heights' },
        channel: { key: 'meta_ads', label: 'Meta Ads' },
        objective: { key: 'lead_generation', label: 'Lead generation' },
        owner: { id: m.mktA.membershipId },
        startDate: day(-2),
        endDate: day(30),
        imported: false,
        version: 0,
        allowed: { edit: true, statuses: ['SCHEDULED', 'ACTIVE'], archive: true },
      });
      const link = new URL(c.trackingLink);
      expect([...link.searchParams.entries()]).toEqual([
        ['utm_source', 'facebook'],
        ['utm_medium', 'paid_social'],
        ['utm_campaign', 'DIWALI-SKYVILLA'],
      ]);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirstOrThrow({ where: { entityId: c.id, action: 'campaign.created' } }));
      expect(audit.after).toMatchObject({ code: 'DIWALI-SKYVILLA', companyId: co.a, status: 'DRAFT', startDate: day(-2) });
    });

    it('makes a free code from the name and refuses taken codes and names', async () => {
      const a = await campaign({ name: 'Monsoon Offer' });
      const b = await campaign({ name: 'Monsoon Offer', companyId: co.b });
      expect(a.code).toBe('MONSOON-OFFER');
      expect(b.code).toBe('MONSOON-OFFER-2');
      const r1 = await post('/campaigns', org.token, { companyId: co.a, name: 'Monsoon Offer', channel: 'website' }).expect(409);
      expect(r1.body.code).toBe('NAME_TAKEN');
      const r2 = await post('/campaigns', org.token, { companyId: co.a, name: 'Other', code: 'monsoon-offer', channel: 'website' }).expect(
        409,
      );
      expect(r2.body.code).toBe('CODE_TAKEN');
    });

    it('refuses invalid codes, channels, projects, owners and dates', async () => {
      const bad = async (body: Record<string, unknown>, code: string) => {
        const r = await post('/campaigns', org.token, { companyId: co.a, name: `Bad ${++seq}`, channel: 'website', ...body }).expect(422);
        expect(r.body.code).toBe(code);
      };
      await bad({ code: 'DIWALI.2026' }, 'INVALID_CODE');
      await bad({ code: '--' }, 'INVALID_CODE');
      await bad({ channel: 'nope' }, 'INVALID_CHANNEL');
      await bad({ objective: 'nope' }, 'INVALID_OBJECTIVE');
      await bad({ projectId: proj.b }, 'INVALID_PROJECT');
      await bad({ companyId: uuidv7() }, 'INVALID_COMPANY');
      await bad({ ownerId: m.otherOwner.membershipId }, 'INVALID_OWNER');
      await bad({ startDate: day(5), endDate: day(1) }, 'INVALID_DATES');
      await post('/campaigns', org.token, { companyId: co.a, name: 'X', channel: 'website', startDate: '2026-13-01' }).expect(400);
      await post('/campaigns', org.token, { companyId: co.a, name: 'X', channel: 'website', landingPage: 'ftp://x' }).expect(400);
      await post('/campaigns', org.token, { companyId: co.a, name: 'X', channel: 'website', organizationId: other.org.id }).expect(400);
    });

    it('keeps a company manager to their own company', async () => {
      const r = await post('/campaigns', m.mktA.token, { companyId: co.b, name: 'Not mine', channel: 'website' }).expect(422);
      expect(r.body.code).toBe('INVALID_COMPANY');
    });

    it('follows the status rules, locks the code once out of draft and archives only stopped campaigns', async () => {
      // An organic campaign: a paid one needs an approved budget to start (M3, covered in budgets.api-spec).
      const c = await campaign({ startDate: day(-1), channel: 'website' });
      const set = (status: string) => patch(`/campaigns/${c.id}`, org.token, { status });
      expect((await set('WAITING_APPROVAL').expect(422)).body.code).toBe('INVALID_STATUS_CHANGE');
      expect((await set('SCHEDULED').expect(422)).body.code).toBe('START_DATE_REQUIRED');
      const active = (await set('ACTIVE').expect(200)).body.data;
      expect(active).toMatchObject({ status: 'ACTIVE', version: 1, allowed: { statuses: ['PAUSED', 'COMPLETED'], archive: false } });
      expect((await patch(`/campaigns/${c.id}`, org.token, { code: 'NEW-CODE' }).expect(422)).body.code).toBe('CODE_LOCKED');
      expect((await patch(`/campaigns/${c.id}`, org.token, { companyId: co.b }).expect(422)).body.code).toBe('COMPANY_LOCKED');
      expect((await patch(`/campaigns/${c.id}`, org.token, { endDate: day(-1) }).expect(422)).body.code).toBe('CAMPAIGN_ENDED');
      expect((await post(`/campaigns/${c.id}/archive`, org.token).expect(422)).body.code).toBe('CAMPAIGN_RUNNING');
      await set('PAUSED').expect(200);
      await set('ACTIVE').expect(200);
      await set('COMPLETED').expect(200);
      expect((await set('ACTIVE').expect(422)).body.code).toBe('INVALID_STATUS_CHANGE');
      const archived = (await post(`/campaigns/${c.id}/archive`, org.token).expect(200)).body.data;
      expect(archived).toMatchObject({ status: 'ARCHIVED', allowed: { edit: false, statuses: [], archive: false } });
      expect((await patch(`/campaigns/${c.id}`, org.token, { name: 'Renamed' }).expect(422)).body.code).toBe('CAMPAIGN_ARCHIVED');
      // Archiving again changes nothing.
      expect((await post(`/campaigns/${c.id}/archive`, org.token).expect(200)).body.data.version).toBe(archived.version);
      const actions = await ownerTx(t, (tx) =>
        tx.auditLog.findMany({
          where: { entityId: c.id },
          orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
          select: { action: true, after: true },
        }),
      );
      expect(actions.map((a) => a.action)).toEqual([
        'campaign.created',
        'campaign.status_changed',
        'campaign.status_changed',
        'campaign.status_changed',
        'campaign.status_changed',
        'campaign.archived',
      ]);
      expect(actions[1].after).toEqual({ status: 'ACTIVE' });
    });

    it('schedules a draft that starts in the future, and lets the code change while it is a draft', async () => {
      const c = await campaign({ startDate: day(3) });
      const r = (await patch(`/campaigns/${c.id}`, org.token, { code: 'future_launch', status: 'SCHEDULED' }).expect(200)).body.data;
      expect(r).toMatchObject({ code: 'FUTURE-LAUNCH', status: 'SCHEDULED' });
    });

    it('refuses a change made to an old version (If-Match)', async () => {
      const c = await campaign();
      await t
        .http()
        .patch(`${api}/campaigns/${c.id}`)
        .auth(org.token, bearer)
        .set('If-Match', '0')
        .send({ name: 'First edit' })
        .expect(200);
      const r = await t
        .http()
        .patch(`${api}/campaigns/${c.id}`)
        .auth(org.token, bearer)
        .set('If-Match', '0')
        .send({ name: 'Second' })
        .expect(412);
      expect(r.body.code).toBe('STALE_VERSION');
      await t.http().patch(`${api}/campaigns/${c.id}`).auth(org.token, bearer).set('If-Match', 'abc').send({ name: 'Third' }).expect(422);
    });

    it('lists with filters, search and paging, newest first, leaving archived out', async () => {
      const tag = `Filter${++seq}`;
      const x = await campaign({ name: `${tag} one`, channel: 'website', projectId: proj.a2 });
      const y = await campaign({ name: `${tag} two`, channel: 'website' });
      const z = await campaign({ name: `${tag} three`, channel: 'website' });
      await post(`/campaigns/${z.id}/archive`, org.token).expect(200);
      const names = async (q: string) =>
        ((await get(`/campaigns?q=${tag}${q}`, org.token).expect(200)).body.data as { name: string }[]).map((c) => c.name);
      expect(await names('')).toEqual([`${tag} two`, `${tag} one`]);
      expect(await names('&includeArchived=true')).toEqual([`${tag} three`, `${tag} two`, `${tag} one`]);
      expect(await names('&status=ARCHIVED')).toEqual([`${tag} three`]);
      expect(await names(`&projectId=${proj.a2}`)).toEqual([`${tag} one`]);
      expect(await names('&channel=meta_ads')).toEqual([]);
      // Search finds a code as typed in a link.
      const byCode = (await get(`/campaigns?q=${encodeURIComponent(y.code.toLowerCase().replace(/-/g, ' '))}`, org.token).expect(200)).body
        .data;
      expect(byCode.map((c: { id: string }) => c.id)).toContain(y.id);
      const p1 = (await get(`/campaigns?q=${tag}&limit=1`, org.token).expect(200)).body;
      expect(p1.data.map((c: { id: string }) => c.id)).toEqual([y.id]);
      expect(p1.page.hasMore).toBe(true);
      const p2 = (await get(`/campaigns?q=${tag}&limit=1&cursor=${p1.page.nextCursor}`, org.token).expect(200)).body;
      expect(p2.data.map((c: { id: string }) => c.id)).toEqual([x.id]);
      // Running in a period.
      const dated = await campaign({ name: `${tag} dated`, startDate: day(10), endDate: day(20) });
      const inPeriod = async (from: string, to: string) =>
        ((await get(`/campaigns?q=${tag}&from=${from}&to=${to}`, org.token).expect(200)).body.data as { id: string }[]).map((c) => c.id);
      expect(await inPeriod(day(12), day(13))).toContain(dated.id);
      expect(await inPeriod(day(21), day(25))).not.toContain(dated.id);
      expect(await inPeriod(day(1), day(9))).not.toContain(dated.id);
    });
  });

  // ─── Data scope ────────────────────────────────────────────────────────────

  describe('who sees which campaigns', () => {
    let a: { id: string };
    let b: { id: string };
    beforeAll(async () => {
      a = await campaign({ name: 'Scope Alpha' });
      b = await campaign({ name: 'Scope Beta', companyId: co.b });
    });

    it('shows a company manager their company’s campaigns only; another company’s is not found', async () => {
      const ids = (await get('/campaigns?q=Scope&limit=200', m.mktA.token).expect(200)).body.data.map((c: { id: string }) => c.id);
      expect(ids).toContain(a.id);
      expect(ids).not.toContain(b.id);
      await get(`/campaigns/${b.id}`, m.mktA.token).expect(404);
      await patch(`/campaigns/${b.id}`, m.mktA.token, { name: 'Hijack' }).expect(404);
      await post(`/campaigns/${b.id}/archive`, m.mktA.token).expect(404);
      await get(`/campaigns/${b.id}/results`, m.mktA.token).expect(404);
      await get(`/campaigns/${b.id}/external-refs`, m.mktA.token).expect(404);
      await get(`/campaigns/${b.id}`, m.mktB.token).expect(200);
      await get(`/campaigns/${a.id}`, m.finance.token).expect(200);
      await get(`/campaigns/${b.id}`, m.finance.token).expect(404);
      await get(`/campaigns/${b.id}`, m.admin.token).expect(200);
    });

    it('shows a company manager with no branch only their own campaigns (the safe default)', async () => {
      await get(`/campaigns/${a.id}`, m.mktNoBranch.token).expect(404);
      const mine = await campaign({ name: 'No branch own' }, m.mktNoBranch.token);
      await get(`/campaigns/${mine.id}`, m.mktNoBranch.token).expect(200);
    });

    it('lets a Marketing Executive manage only their own drafts', async () => {
      const own = await campaign({ name: 'Exec draft', channel: 'website' }, m.exec.token);
      expect(own).toMatchObject({ owner: { id: m.exec.membershipId }, allowed: { edit: true, statuses: [], archive: true } });
      await post('/campaigns', m.exec.token, {
        companyId: co.a,
        name: 'For someone',
        channel: 'website',
        ownerId: m.mktA.membershipId,
      }).expect(403);
      await patch(`/campaigns/${own.id}`, m.exec.token, { description: 'Better words' }).expect(200);
      await patch(`/campaigns/${own.id}`, m.exec.token, { status: 'ACTIVE' }).expect(403);
      await patch(`/campaigns/${own.id}`, m.exec.token, { ownerId: m.exec2.membershipId }).expect(403);
      // Someone else's campaign is not even visible.
      await get(`/campaigns/${a.id}`, m.exec.token).expect(404);
      await get(`/campaigns/${own.id}`, m.exec2.token).expect(404);
      // Once a manager starts it, it is no longer a draft the executive may change.
      await patch(`/campaigns/${own.id}`, m.mktA.token, { status: 'ACTIVE' }).expect(200);
      const seen = (await get(`/campaigns/${own.id}`, m.exec.token).expect(200)).body.data;
      expect(seen.allowed).toEqual({ edit: false, statuses: [], archive: false });
      await patch(`/campaigns/${own.id}`, m.exec.token, { description: 'Again' }).expect(403);
      await post(`/campaigns/${own.id}/external-refs`, m.exec.token, { platform: 'META', level: 'AD', externalId: `9${++seq}` }).expect(
        403,
      );
      const draft2 = await campaign({ name: 'Exec draft 2' }, m.exec.token);
      await post(`/campaigns/${draft2.id}/archive`, m.exec.token).expect(200);
    });
  });

  // ─── Ad ids ────────────────────────────────────────────────────────────────

  describe('ad ids entered by hand', () => {
    it('saves, lists and removes ad ids, one id to one campaign, audited', async () => {
      const c = await campaign({ name: 'Ads one' });
      const d = await campaign({ name: 'Ads two' });
      const id = `12021${++seq}0001`;
      const ref = (
        await post(`/campaigns/${c.id}/external-refs`, org.token, {
          platform: 'META',
          level: 'AD',
          externalId: id,
          label: 'Carousel',
        }).expect(201)
      ).body.data;
      expect(ref).toMatchObject({ platform: 'META', level: 'AD', externalId: id, label: 'Carousel' });
      // The same id at another level, or on Google, is a different id.
      await post(`/campaigns/${c.id}/external-refs`, org.token, { platform: 'META', level: 'CAMPAIGN', externalId: id }).expect(201);
      await post(`/campaigns/${d.id}/external-refs`, org.token, { platform: 'GOOGLE', level: 'AD', externalId: id }).expect(201);
      const taken = await post(`/campaigns/${d.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: id }).expect(
        409,
      );
      expect(taken.body).toMatchObject({ code: 'EXTERNAL_ID_TAKEN' });
      expect(taken.body.detail ?? taken.body.message ?? JSON.stringify(taken.body)).toContain(c.code);
      expect(
        (await post(`/campaigns/${c.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: id }).expect(409)).body
          .code,
      ).toBe('EXTERNAL_ID_TAKEN');
      await post(`/campaigns/${c.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: 'has space' }).expect(400);
      await post(`/campaigns/${c.id}/external-refs`, org.token, { platform: 'TIKTOK', level: 'AD', externalId: '1' }).expect(400);
      const list = (await get(`/campaigns/${c.id}/external-refs`, m.finance.token).expect(200)).body.data;
      expect(list).toHaveLength(2);
      expect((await get(`/campaigns/${c.id}`, org.token).expect(200)).body.data.externalRefCount).toBe(2);
      await del(`/campaigns/${c.id}/external-refs/${ref.id}`, org.token).expect(204);
      await del(`/campaigns/${d.id}/external-refs/${ref.id}`, org.token).expect(404);
      // Now free for the other campaign.
      await post(`/campaigns/${d.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: id }).expect(201);
      const audits = await ownerTx(t, (tx) =>
        tx.auditLog.findMany({ where: { entityId: c.id, action: { startsWith: 'campaign.external_ref' } }, select: { action: true } }),
      );
      expect(audits.map((a) => a.action).sort()).toEqual([
        'campaign.external_ref_added',
        'campaign.external_ref_added',
        'campaign.external_ref_removed',
      ]);
    });

    it('does not name another company’s campaign that already holds the id', async () => {
      const b = await campaign({ name: 'Ads beta', companyId: co.b });
      const a = await campaign({ name: 'Ads alpha' });
      const id = `55${++seq}`;
      await post(`/campaigns/${b.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: id }).expect(201);
      const r = await post(`/campaigns/${a.id}/external-refs`, m.mktA.token, { platform: 'META', level: 'AD', externalId: id }).expect(409);
      expect(JSON.stringify(r.body)).not.toContain('ADS-BETA');
    });

    it('refuses ad ids on an archived campaign', async () => {
      const c = await campaign({ name: 'Ads archived' });
      await post(`/campaigns/${c.id}/archive`, org.token).expect(200);
      await post(`/campaigns/${c.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: `77${++seq}` }).expect(422);
    });
  });

  // ─── Attribution matcher ───────────────────────────────────────────────────

  describe('matching an inquiry to its campaign', () => {
    let byAd: { id: string; code: string };
    let byUtm: { id: string; code: string };
    let bySource: { id: string; code: string };
    let byName: { id: string; code: string };
    let adId: string;
    let form: { key: string; id: string };
    beforeAll(async () => {
      byAd = await campaign({ name: 'Matched by ad' });
      byUtm = await campaign({ name: 'Matched by utm', code: 'DIWALI-SKYVILLA-UTM' });
      bySource = await campaign({ name: 'Matched by source', channel: 'hoardings' });
      byName = await campaign({ name: 'Old Hoarding Name', channel: 'hoardings' });
      adId = `23850${++seq}`;
      await post(`/campaigns/${byAd.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: adId }).expect(201);
      form = await source({ projectId: proj.a, campaignId: bySource.id });
    });
    afterEach(async () => {
      await put('/marketing/settings', org.token, { attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'NAME'], nameMatching: false }).expect(
        200,
      );
    });

    it('shows the source’s campaign on the lead source', async () => {
      const s = (await get(`/intake-sources/${form.id}`, org.token).expect(200)).body.data;
      expect(s.campaignRecord).toEqual({ id: bySource.id, code: bySource.code, name: 'Matched by source', status: 'DRAFT' });
    });

    it('uses the lead source’s campaign when nothing more specific is known', async () => {
      const p = phone();
      await capture(form.key, { name: 'Source Buyer', phone: p });
      expect(await campaignOf(await leadByPhone(p))).toEqual({ campaignId: bySource.id, match: 'SOURCE' });
    });

    it('prefers utm_campaign equal to a code over the source’s campaign, reading case and spaces loosely', async () => {
      const p = phone();
      await capture(form.key, { name: 'Utm Buyer', phone: p, utm_campaign: ' diwali skyvilla_utm ' });
      const leadId = await leadByPhone(p);
      expect(await campaignOf(leadId)).toEqual({ campaignId: byUtm.id, match: 'UTM' });
      const view = (await get(`/leads/${leadId}/touches`, org.token).expect(200)).body.data[0];
      expect(view.campaign).toEqual({
        id: byUtm.id,
        code: 'DIWALI-SKYVILLA-UTM',
        name: 'Matched by utm',
        text: 'diwali skyvilla_utm',
        match: 'UTM',
      });
    });

    it('prefers a saved ad id over everything else, the ad over its campaign id', async () => {
      const campaignLevel = await campaign({ name: 'Campaign level' });
      const extCampaign = `6${++seq}`;
      await post(`/campaigns/${campaignLevel.id}/external-refs`, org.token, {
        platform: 'GOOGLE',
        level: 'CAMPAIGN',
        externalId: extCampaign,
      }).expect(201);
      const adOnly = await adLead({ meta_leadgen_id: `lg${seq}`, meta_ad_id: adId, utm_campaign: byUtm.code });
      expect(await campaignOf(adOnly)).toEqual({ campaignId: byAd.id, match: 'AD_ID' });
      const google = await adLead({ google_campaign_id: extCampaign, google_form_id: 'f1' });
      expect(await campaignOf(google)).toEqual({ campaignId: campaignLevel.id, match: 'AD_ID' });
      // An ad id saved for the other platform does not match.
      const wrongPlatform = await adLead({ google_campaign_id: 'x', google_creative_id: adId });
      expect(await campaignOf(wrongPlatform)).toEqual({ campaignId: null, match: null });
      // The ad wins over the campaign level when both are saved.
      const adLevel = await campaign({ name: 'Ad level' });
      const creative = `7${++seq}`;
      await post(`/campaigns/${adLevel.id}/external-refs`, org.token, { platform: 'GOOGLE', level: 'AD', externalId: creative }).expect(
        201,
      );
      const both = await adLead({ google_campaign_id: extCampaign, google_creative_id: creative });
      expect(await campaignOf(both)).toEqual({ campaignId: adLevel.id, match: 'AD_ID' });
    });

    it('follows the organization’s order when it is changed', async () => {
      await put('/marketing/settings', org.token, { attributionOrder: ['UTM', 'AD_ID', 'SOURCE', 'NAME'], nameMatching: false }).expect(
        200,
      );
      const lead = await adLead({ meta_leadgen_id: `lg${++seq}`, meta_ad_id: adId, utm_campaign: byUtm.code });
      expect(await campaignOf(lead)).toEqual({ campaignId: byUtm.id, match: 'UTM' });
    });

    it('matches a name only when switched on, and leaves the rest not attributed', async () => {
      const off = await adLead({}, { campaign: 'old hoarding name' });
      expect(await campaignOf(off)).toEqual({ campaignId: null, match: null });
      await put('/marketing/settings', org.token, { attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'NAME'], nameMatching: true }).expect(200);
      const on = await adLead({}, { campaign: ' old hoarding name ' });
      expect(await campaignOf(on)).toEqual({ campaignId: byName.id, match: 'NAME' });
      // The same name in two companies: the lead's project decides, and with no project nothing matches.
      const twin = await campaign({ name: 'Old Hoarding Name', companyId: co.b, channel: 'hoardings' });
      expect(await campaignOf(await adLead({}, { campaign: 'Old Hoarding Name' }))).toEqual({ campaignId: null, match: null });
      expect(await campaignOf(await adLead({}, { campaign: 'Old Hoarding Name', projectId: proj.b }))).toEqual({
        campaignId: twin.id,
        match: 'NAME',
      });
    });

    it('uses the campaign a person picks on manual entry, and fills the campaign text with its name', async () => {
      const p = phone();
      const lead = (
        await post('/leads', m.sales.token, {
          source: 'WALK_IN',
          campaignId: byName.id,
          contact: { fullName: 'Picked Buyer', phone: p },
        }).expect(201)
      ).body.data;
      expect(lead.campaign).toBe('Old Hoarding Name');
      expect(await campaignOf(lead.id)).toEqual({ campaignId: byName.id, match: 'MANUAL' });
      // The picker lists campaigns for people who enter leads, without campaign access.
      const options = (await get('/campaigns/options?q=hoarding', m.sales.token).expect(200)).body.data;
      expect(options.map((o: { id: string }) => o.id)).toContain(byName.id);
      expect(Object.keys(options[0]).sort()).toEqual(['code', 'company', 'id', 'name', 'status']);
      // An archived campaign cannot be picked.
      const gone = await campaign({ name: 'Gone' });
      await post(`/campaigns/${gone.id}/archive`, org.token).expect(200);
      const r = await post('/leads', m.sales.token, {
        source: 'WALK_IN',
        campaignId: gone.id,
        contact: { fullName: 'Gone Buyer', phone: phone() },
      }).expect(422);
      expect(r.body.code).toBe('INVALID_CAMPAIGN');
      expect((await get('/campaigns/options', m.sales.token).expect(200)).body.data.map((o: { id: string }) => o.id)).not.toContain(
        gone.id,
      );
      await post('/intake-sources', org.token, { name: `Gone src ${++seq}`, kind: 'API', channel: 'WEBSITE', campaignId: gone.id }).expect(
        422,
      );
    });

    it('adds a repeat inquiry from another campaign as a new touch, and keeps the first', async () => {
      const p = phone();
      await capture(form.key, { name: 'Repeat Buyer', phone: p });
      await capture(form.key, { name: 'Repeat Buyer', phone: p, utm_campaign: byUtm.code });
      const rows = await touchesOf(await leadByPhone(p));
      expect(rows.map((r) => [r.kind, r.campaignId, r.isFirst])).toEqual([
        ['NEW_LEAD', bySource.id, true],
        ['REPEAT_INQUIRY', byUtm.id, false],
      ]);
    });

    it('never rewrites a touch’s campaign once set, but lets an empty one be filled once', async () => {
      const app = (sql: string) => db.tenant({ organizationId: org.org.id, userId: '' }, (tx) => tx.$executeRawUnsafe(sql));
      const p = phone();
      await capture(form.key, { name: 'Locked Buyer', phone: p });
      const [set] = await touchesOf(await leadByPhone(p));
      await expect(
        app(`UPDATE lead_touches SET campaign_id = '${byUtm.id}', campaign_match = 'UTM' WHERE id = '${set.id}'`),
      ).rejects.toThrow(/cannot be changed/);
      await expect(app(`UPDATE lead_touches SET campaign_id = NULL, campaign_match = NULL WHERE id = '${set.id}'`)).rejects.toThrow(
        /cannot be changed/,
      );
      const empty = await adLead({});
      const [e] = await touchesOf(empty);
      await expect(app(`UPDATE lead_touches SET campaign_id = '${byUtm.id}' WHERE id = '${e.id}'`)).rejects.toThrow(/check/);
      expect(await app(`UPDATE lead_touches SET campaign_id = '${byUtm.id}', campaign_match = 'IMPORTED' WHERE id = '${e.id}'`)).toBe(1);
      await expect(app(`DELETE FROM campaigns WHERE id = '${byUtm.id}'`)).rejects.toThrow(/permission denied/);
      await expect(app(`UPDATE campaigns SET imported = true WHERE id = '${byUtm.id}'`)).rejects.toThrow(/permission denied/);
      await expect(app(`UPDATE campaigns SET code = 'lower' WHERE id = '${byUtm.id}'`)).rejects.toThrow(/campaigns_code/);
    });
  });

  // ─── Results ───────────────────────────────────────────────────────────────

  describe('results by attribution model', () => {
    let first: { id: string; code: string };
    let second: { id: string; code: string };
    let accounts: Member;
    let inv: Awaited<ReturnType<typeof inventory>>;
    let leadOne: string;
    let leadTwo: string;
    let survivor: string;

    const results = async (id: string, model: string, token = org.token) =>
      (await get(`/campaigns/${id}/results?model=${model}`, token).expect(200)).body.data;

    async function book(leadId: string, unitId: string) {
      const b = (await post(`/leads/${leadId}/bookings`, org.token, { unitId, agreedPriceMinor: PRICE }).expect(201)).body.data;
      await post(`/bookings/${b.id}/approve`, accounts.token).expect(200);
      return b.id as string;
    }

    async function pay(bookingId: string, amountMinor: string) {
      await put(`/bookings/${bookingId}/payment-plan`, org.token, {
        installments: [{ name: 'Full', dueDate: day(10), amountMinor: PRICE }],
      }).expect(200);
      await post(`/bookings/${bookingId}/payment-plan/submit`, org.token).expect(200);
      await post(`/bookings/${bookingId}/payment-plan/approve`, accounts.token).expect(200);
      const p = (
        await post(`/bookings/${bookingId}/payments`, org.token, {
          amountMinor,
          receivedOn: day(0),
          method: 'BANK_TRANSFER',
          reference: `UTR${++seq}`,
        }).expect(201)
      ).body.data;
      await post(`/payments/${p.id}/confirm`, accounts.token).expect(200);
    }

    beforeAll(async () => {
      await post('/roles', org.token, {
        key: 'accounts',
        name: 'Accounts',
        scope: 'ORGANIZATION',
        permissions: [
          'lead:read',
          'booking:read',
          'booking:approve',
          'price:read',
          'price:approve',
          'project:read',
          'unit:read',
          'payment:read',
          'payment:record',
          'payment:approve',
        ],
      }).expect(201);
      accounts = await addMember(t, org.token, 'camp', ['accounts'], 'accounts@camp.test');
      inv = await inventory(t, org.token, accounts.token);
      const invCompany = await ownerTx(t, async (tx) => (await tx.project.findUniqueOrThrow({ where: { id: inv.projectId } })).companyId);
      first = await campaign({ name: 'Results first', companyId: invCompany });
      second = await campaign({ name: 'Results second', companyId: invCompany });
      const src = await source({ projectId: inv.projectId });
      const [u1, u2] = await inv.units(2);

      // Lead one: first from `first`, then a repeat from `second`; booked and paid, then a refund; then a
      // third inquiry from `first` after the booking.
      const p1 = phone();
      await capture(src.key, { name: 'Result One', phone: p1, utm_campaign: first.code });
      await capture(src.key, { name: 'Result One', phone: p1, utm_campaign: second.code });
      leadOne = await leadByPhone(p1);
      const b1 = await book(leadOne, u1);
      await pay(b1, '1000000');
      // A payment recorded but not confirmed counts for nothing.
      await post(`/bookings/${b1}/payments`, org.token, {
        amountMinor: '5000',
        receivedOn: day(0),
        method: 'CASH',
        reference: `CASH${++seq}`,
      }).expect(201);
      await capture(src.key, { name: 'Result One', phone: p1, utm_campaign: first.code });

      // Lead two: from `second` only; booked and paid, then cancelled with part of the money refunded.
      const p2 = phone();
      await capture(src.key, { name: 'Result Two', phone: p2, utm_campaign: second.code });
      leadTwo = await leadByPhone(p2);
      const b2 = await book(leadTwo, u2);
      await pay(b2, '1000000');
      await post(`/bookings/${b2}/cancellation`, org.token, { reason: 'Changed mind' }).expect(200);
      await post(`/bookings/${b2}/cancellation/approve`, accounts.token).expect(200);
      const refund = (await post(`/bookings/${b2}/refunds`, org.token, { amountMinor: '250001', reason: 'Part refund' }).expect(201)).body
        .data;
      await post(`/refunds/${refund.id}/approve`, accounts.token).expect(200);
      await post(`/refunds/${refund.id}/paid`, accounts.token, { reference: 'NEFT1' }).expect(200);

      // Two leads for one person, merged: one from each campaign; the earlier inquiry came from `second`.
      const p3 = phone();
      const p4 = phone();
      await capture(src.key, { name: 'Merge Early', phone: p3, utm_campaign: second.code });
      await capture(src.key, { name: 'Merge Late', phone: p4, utm_campaign: first.code });
      survivor = await leadByPhone(p4);
      await post(`/leads/${survivor}/merge`, org.token, { otherLeadId: await leadByPhone(p3) }).expect(200);
    });

    it('counts first touch, last touch and assisted separately', async () => {
      const f1 = await results(first.id, 'first');
      expect(f1).toMatchObject({ campaign: { id: first.id, code: first.code }, model: 'first', leads: 1, bookings: 1 });
      const f2 = await results(second.id, 'first');
      // Lead two and the merged person (whose earliest inquiry came from `second`).
      expect(f2).toMatchObject({ leads: 2, bookings: 0, cancelledBookings: 1 });
      const l1 = await results(first.id, 'last');
      // Lead one's latest inquiry and the merged person's latest both came from `first`.
      expect(l1.leads).toBe(2);
      const l2 = await results(second.id, 'last');
      expect(l2.leads).toBe(1);
      const a1 = await results(first.id, 'assisted');
      const a2 = await results(second.id, 'assisted');
      expect(a1.leads).toBe(2);
      expect(a2.leads).toBe(3);
      expect((await get(`/campaigns/${first.id}/results`, org.token).expect(200)).body.data.model).toBe('first');
      await get(`/campaigns/${first.id}/results?model=linear`, org.token).expect(400);
    });

    it('adds booking value and collections in paise, leaving out cancelled bookings and netting refunds', async () => {
      const r = await results(first.id, 'first');
      expect(r.bookingValue).toEqual([{ currency: 'INR', amountMinor: PRICE }]);
      expect(r.received).toEqual([{ currency: 'INR', amountMinor: '1000000' }]);
      expect(r.refunded).toEqual([]);
      expect(r.collected).toEqual([{ currency: 'INR', amountMinor: '1000000' }]);
      const cancelled = await results(second.id, 'first');
      expect(cancelled).toMatchObject({ bookings: 0, cancelledBookings: 1, bookingValue: [] });
      expect(cancelled.received).toEqual([{ currency: 'INR', amountMinor: '1000000' }]);
      expect(cancelled.refunded).toEqual([{ currency: 'INR', amountMinor: '250001' }]);
      expect(cancelled.collected).toEqual([{ currency: 'INR', amountMinor: '749999' }]);
    });

    it('counts only inquiries before the booking as assisting it', async () => {
      // A campaign whose only touch on lead one came after its booking.
      const late = await campaign({ name: 'After booking' });
      const p = (await ownerTx(t, (tx) => tx.contact.findFirstOrThrow({ where: { leads: { some: { id: leadOne } } } }))).phone;
      const src = await source({ projectId: inv.projectId });
      await capture(src.key, { name: 'Result One', phone: p.slice(-10), utm_campaign: late.code });
      expect((await touchesOf(leadOne)).some((x) => x.campaignId === late.id)).toBe(true);
      expect((await results(late.id, 'assisted')).leads).toBe(0);
      expect((await results(late.id, 'last')).leads).toBe(1);
    });

    it('counts a merged person once, on the lead they were merged into', async () => {
      const leads = (await get(`/campaigns/${second.id}/leads?model=first`, org.token).expect(200)).body.data;
      expect(leads.map((l: { id: string }) => l.id).sort()).toEqual([leadTwo, survivor].sort());
      expect(leads[0]).toEqual(
        expect.objectContaining({
          fullName: expect.any(String),
          stage: expect.objectContaining({ key: expect.any(String) }),
          source: 'WEBSITE',
        }),
      );
      const paged = (await get(`/campaigns/${second.id}/leads?model=assisted&limit=2`, org.token).expect(200)).body;
      expect(paged.data).toHaveLength(2);
      expect(paged.page.hasMore).toBe(true);
      const rest = (
        await get(`/campaigns/${second.id}/leads?model=assisted&limit=2&cursor=${paged.page.nextCursor}`, org.token).expect(200)
      ).body;
      expect(rest.data).toHaveLength(1);
    });

    it('shows the campaign’s results only to people who may see the campaign', async () => {
      // The inventory project belongs to its own company: Alpha and Beta managers and Alpha finance do not see the campaign.
      await get(`/campaigns/${first.id}/results`, m.mktB.token).expect(404);
      await get(`/campaigns/${first.id}/results`, m.finance.token).expect(404);
      expect((await results(first.id, 'first', m.admin.token)).leads).toBe(1);
    });
  });

  describe('results follow lead data scope within a visible campaign', () => {
    it('shows a company manager only the leads of their company’s projects', async () => {
      const c = await campaign({ name: 'Scoped results' });
      const fa = await source({ projectId: proj.a, campaignId: c.id });
      const fb = await source({ projectId: proj.b, campaignId: c.id });
      await capture(fa.key, { name: 'Alpha Lead', phone: phone() });
      await capture(fb.key, { name: 'Beta Lead', phone: phone() });
      expect((await get(`/campaigns/${c.id}/results`, org.token).expect(200)).body.data.leads).toBe(2);
      expect((await get(`/campaigns/${c.id}/results`, m.mktA.token).expect(200)).body.data.leads).toBe(1);
      const leads = (await get(`/campaigns/${c.id}/leads`, m.mktA.token).expect(200)).body.data;
      expect(leads.map((l: { fullName: string }) => l.fullName)).toEqual(['Alpha Lead']);
      // Finance (Alpha) sees the Alpha project's lead in the report, but has no lead list.
      expect((await get(`/campaigns/${c.id}/results`, m.finance.token).expect(200)).body.data.leads).toBe(1);
      await get(`/campaigns/${c.id}/leads`, m.finance.token).expect(403);
    });
  });

  // ─── Backfill ──────────────────────────────────────────────────────────────

  describe('campaigns from old campaign names', () => {
    let bf: Awaited<ReturnType<typeof newOrg>>;
    let bfCo: { a: string; b: string };
    beforeAll(async () => {
      bf = await newOrg(t, 'camp-bf');
      const c = (name: string) => t.http().post(`${api}/companies`).auth(bf.token, bearer).send({ name }).expect(201);
      bfCo = { a: (await c('Old Alpha')).body.data.id, b: (await c('Old Beta')).body.data.id };
    });

    it('imports one campaign per company and old name, links their touches, never changes leads, and can run again', async () => {
      const proj = async (companyId: string, name: string) =>
        (await t.http().post(`${api}/projects`).auth(bf.token, bearer).send({ companyId, name, city: 'Pune' }).expect(201)).body.data.id;
      const pa = await proj(bfCo.a, 'Old A');
      const pb = await proj(bfCo.b, 'Old B');
      const src = async (projectId: string | null, campaignText: string | null, channel = 'WEBSITE') =>
        (
          await t
            .http()
            .post(`${api}/intake-sources`)
            .auth(bf.token, bearer)
            .send({
              name: `Old src ${++seq}`,
              kind: 'API',
              channel,
              ...(projectId ? { projectId } : {}),
              ...(campaignText ? { campaign: campaignText } : {}),
            })
            .expect(201)
        ).body.key as string;
      const fest = await src(pa, 'Old Fest', 'META_ADS');
      const festB = await src(pb, 'Old Fest');
      const noProject = await src(null, 'Walk Fest');
      const plain = await src(pa, null);
      for (let i = 0; i < 3; i++) await capture(fest, { name: `Fest ${i}`, phone: phone() });
      await capture(festB, { name: 'Fest B', phone: phone() });
      await capture(noProject, { name: 'Walk', phone: phone() });
      await capture(plain, { name: 'Plain', phone: phone() });
      // A campaign that already exists with an old name is used, not duplicated.
      const existing = (
        await t
          .http()
          .post(`${api}/campaigns`)
          .auth(bf.token, bearer)
          .send({ companyId: bfCo.a, name: 'Walk Fest', channel: 'events' })
          .expect(201)
      ).body.data;

      const leadsBefore = await ownerTx(t, (tx) => tx.lead.findMany({ where: { organizationId: bf.org.id }, orderBy: { id: 'asc' } }));
      const report0 = (await t.http().get(`${api}/marketing/backfill-report`).auth(bf.token, bearer).expect(200)).body.data;
      expect(report0.matching).toBe(false);
      expect(report0.notAttributed).toBe(5);

      const backfill = t.app.get(CampaignBackfillService);
      const r = await backfill.run(bf.org.id);
      expect(r).toEqual({ campaignsCreated: 2, campaignsReused: 1, touchesLinked: 5, touchesSkipped: 0 });
      const imported = await ownerTx(t, (tx) =>
        tx.campaign.findMany({ where: { organizationId: bf.org.id, imported: true }, orderBy: { code: 'asc' } }),
      );
      expect(imported.map((c) => [c.name, c.code, c.companyId, c.channel, c.type, c.status])).toEqual([
        ['Old Fest', 'OLD-FEST', bfCo.a, 'meta_ads', 'PAID', 'ACTIVE'],
        ['Old Fest', 'OLD-FEST-2', bfCo.b, 'website', 'ORGANIC', 'ACTIVE'],
      ]);
      const linked = await ownerTx(t, (tx) =>
        tx.leadTouch.groupBy({
          by: ['campaignId', 'campaignMatch'],
          where: { organizationId: bf.org.id, campaignId: { not: null } },
          _count: true,
        }),
      );
      expect(linked.find((g) => g.campaignId === existing.id)).toMatchObject({ campaignMatch: 'IMPORTED', _count: 1 });

      // Leads and their campaign text are untouched.
      const leadsAfter = await ownerTx(t, (tx) => tx.lead.findMany({ where: { organizationId: bf.org.id }, orderBy: { id: 'asc' } }));
      expect(leadsAfter.map((l) => [l.id, l.campaign, l.version])).toEqual(leadsBefore.map((l) => [l.id, l.campaign, l.version]));

      // The old and new counts now agree.
      const report = (await t.http().get(`${api}/marketing/backfill-report`).auth(bf.token, bearer).expect(200)).body.data;
      expect(report).toEqual({
        rows: [
          { name: 'Old Fest', oldLeads: 4, newLeads: 4, difference: 0 },
          { name: 'Walk Fest', oldLeads: 1, newLeads: 1, difference: 0 },
        ],
        matching: true,
        notAttributed: 0,
      });

      // Running again adds nothing.
      expect(await backfill.run(bf.org.id)).toEqual({ campaignsCreated: 0, campaignsReused: 0, touchesLinked: 0, touchesSkipped: 0 });
      const audits = await ownerTx(t, (tx) =>
        tx.auditLog.findMany({ where: { organizationId: bf.org.id, action: 'campaigns.backfilled' } }),
      );
      expect(audits).toHaveLength(2);
      expect(await ownerTx(t, (tx) => tx.auditLog.count({ where: { organizationId: bf.org.id, action: 'campaign.imported' } }))).toBe(2);
      // Other organizations are not touched.
      expect(await ownerTx(t, (tx) => tx.campaign.count({ where: { organizationId: other.org.id } }))).toBe(0);
    });
  });

  // ─── Tenant isolation ──────────────────────────────────────────────────────

  describe('tenant isolation', () => {
    let mine: { id: string; code: string };
    let refId: string;
    beforeAll(async () => {
      mine = await campaign({ name: 'Isolated', code: 'SHARED-CODE' });
      refId = (
        await post(`/campaigns/${mine.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: '999111' }).expect(201)
      ).body.data.id;
    });

    it('treats another organization’s campaign as not found', async () => {
      const tk = other.token;
      await get(`/campaigns/${mine.id}`, tk).expect(404);
      await patch(`/campaigns/${mine.id}`, tk, { name: 'Hijack' }).expect(404);
      await post(`/campaigns/${mine.id}/archive`, tk).expect(404);
      await get(`/campaigns/${mine.id}/external-refs`, tk).expect(404);
      await post(`/campaigns/${mine.id}/external-refs`, tk, { platform: 'META', level: 'AD', externalId: '1' }).expect(404);
      await del(`/campaigns/${mine.id}/external-refs/${refId}`, tk).expect(404);
      await get(`/campaigns/${mine.id}/results`, tk).expect(404);
      await get(`/campaigns/${mine.id}/leads`, tk).expect(404);
      const lists = JSON.stringify([
        (await get('/campaigns?includeArchived=true&limit=200', tk).expect(200)).body,
        (await get('/campaigns/options', tk).expect(200)).body,
        (await get('/marketing/backfill-report', tk).expect(200)).body,
      ]);
      expect(lists).not.toContain(mine.id);
      expect((await get('/marketing/channels', tk).expect(200)).body.data).toHaveLength(12);
    });

    it('refuses another organization’s company, campaign and records as references', async () => {
      const r1 = await post('/campaigns', other.token, { companyId: co.a, name: 'Cross', channel: 'website' }).expect(422);
      expect(r1.body.code).toBe('INVALID_COMPANY');
      const otherCo = (await post('/companies', other.token, { name: 'Other Co' }).expect(201)).body.data.id;
      await post('/campaigns', other.token, { companyId: otherCo, name: 'Cross', channel: 'website', projectId: proj.a }).expect(422);
      await post('/campaigns', other.token, { companyId: otherCo, name: 'Cross', channel: 'website', ownerId: m.mktA.membershipId }).expect(
        422,
      );
      await post('/leads', other.token, {
        source: 'WALK_IN',
        campaignId: mine.id,
        contact: { fullName: 'Cross Buyer', phone: phone() },
      }).expect(422);
      await post('/intake-sources', other.token, { name: 'X', kind: 'API', channel: 'WEBSITE', campaignId: mine.id }).expect(422);
    });

    it('keeps codes and ad ids per organization, and never matches across them', async () => {
      const otherCo = (await get('/companies', other.token).expect(200)).body.data[0].id;
      const theirs = (
        await post('/campaigns', other.token, { companyId: otherCo, name: 'Theirs', code: 'SHARED-CODE', channel: 'website' }).expect(201)
      ).body.data;
      await post(`/campaigns/${theirs.id}/external-refs`, other.token, { platform: 'META', level: 'AD', externalId: '999111' }).expect(201);
      const key = (await post('/intake-sources', other.token, { name: 'Their form', kind: 'API', channel: 'WEBSITE' }).expect(201)).body
        .key;
      const p = phone();
      await capture(key, { name: 'Their Buyer', phone: p, utm_campaign: 'shared-code' });
      const [touch] = await touchesOf(await leadByPhone(p, other.org.id));
      expect(touch.campaignId).toBe(theirs.id);
    });

    it('keeps the rows apart in the database', async () => {
      const seen = await db.tenant({ organizationId: other.org.id, userId: '' }, async (tx) => ({
        campaign: await tx.campaign.count({ where: { id: mine.id } }),
        ref: await tx.campaignExternalRef.count({ where: { id: refId } }),
        settings: await tx.marketingSettings.count({ where: { organizationId: org.org.id } }),
        channels: await tx.campaignChannel.count({ where: { organizationId: org.org.id } }),
      }));
      expect(seen).toEqual({ campaign: 0, ref: 0, settings: 0, channels: 0 });
      await expect(
        db.tenant({ organizationId: other.org.id, userId: '' }, (tx) =>
          tx.campaignChannel.create({ data: { organizationId: org.org.id, key: 'sneaky', label: 'Sneaky' } }),
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  // ─── Authorization matrix ──────────────────────────────────────────────────

  describe('authorization matrix', () => {
    type Call = { name: string; allowed: (perms: PermissionKey[], scope: string) => boolean; run: (token: string) => Promise<number> };
    let c: { id: string };
    let refId: string;
    beforeAll(async () => {
      c = await campaign({ name: 'Matrix campaign' });
      refId = (
        await post(`/campaigns/${c.id}/external-refs`, org.token, { platform: 'META', level: 'AD', externalId: '424242' }).expect(201)
      ).body.data.id;
    });
    const has =
      (...keys: PermissionKey[]) =>
      (perms: PermissionKey[]) =>
        keys.every((k) => perms.includes(k));
    const configure = (perms: PermissionKey[], scope: string) =>
      perms.includes('campaign:manage') && (scope === 'ORGANIZATION' || scope === 'COMPANY');
    const settings = { attributionOrder: ['AD_ID', 'UTM', 'SOURCE', 'NAME'], nameMatching: false };
    const calls: Call[] = [
      { name: 'GET /campaigns', allowed: has('campaign:read'), run: async (tk) => (await get('/campaigns', tk)).status },
      {
        name: 'GET /campaigns/options',
        allowed: (p) => ['campaign:read', 'lead:create', 'intake:manage'].some((k) => p.includes(k as PermissionKey)),
        run: async (tk) => (await get('/campaigns/options', tk)).status,
      },
      {
        name: 'POST /campaigns',
        allowed: has('campaign:manage'),
        run: async (tk) => (await post('/campaigns', tk, { companyId: uuidv7(), name: `M ${++seq}`, channel: 'website' })).status,
      },
      { name: 'GET /campaigns/:id', allowed: has('campaign:read'), run: async (tk) => (await get(`/campaigns/${c.id}`, tk)).status },
      {
        name: 'PATCH /campaigns/:id',
        allowed: has('campaign:manage'),
        run: async (tk) => (await patch(`/campaigns/${c.id}`, tk, { description: 'x' })).status,
      },
      {
        name: 'POST /campaigns/:id/archive',
        allowed: has('campaign:manage'),
        run: async (tk) => (await post(`/campaigns/${uuidv7()}/archive`, tk)).status,
      },
      {
        name: 'GET /campaigns/:id/external-refs',
        allowed: has('campaign:read'),
        run: async (tk) => (await get(`/campaigns/${c.id}/external-refs`, tk)).status,
      },
      {
        name: 'POST /campaigns/:id/external-refs',
        allowed: has('campaign:manage'),
        run: async (tk) =>
          (await post(`/campaigns/${uuidv7()}/external-refs`, tk, { platform: 'META', level: 'AD', externalId: '1' })).status,
      },
      {
        name: 'DELETE /campaigns/:id/external-refs/:refId',
        allowed: has('campaign:manage'),
        run: async (tk) => (await del(`/campaigns/${uuidv7()}/external-refs/${refId}`, tk)).status,
      },
      {
        name: 'GET /campaigns/:id/results',
        allowed: has('campaign:read', 'marketing_reports:read'),
        run: async (tk) => (await get(`/campaigns/${c.id}/results`, tk)).status,
      },
      {
        name: 'GET /campaigns/:id/leads',
        allowed: has('campaign:read', 'lead:read'),
        run: async (tk) => (await get(`/campaigns/${c.id}/leads`, tk)).status,
      },
      { name: 'GET /marketing/settings', allowed: has('campaign:read'), run: async (tk) => (await get('/marketing/settings', tk)).status },
      { name: 'PUT /marketing/settings', allowed: configure, run: async (tk) => (await put('/marketing/settings', tk, settings)).status },
      { name: 'GET /marketing/channels', allowed: has('campaign:read'), run: async (tk) => (await get('/marketing/channels', tk)).status },
      {
        name: 'PUT /marketing/channels',
        allowed: configure,
        run: async (tk) => (await put('/marketing/channels', tk, { items: [{ key: 'zzz_never', label: 'Never', active: false }] })).status,
      },
      {
        name: 'GET /marketing/objectives',
        allowed: has('campaign:read'),
        run: async (tk) => (await get('/marketing/objectives', tk)).status,
      },
      {
        name: 'PUT /marketing/objectives',
        allowed: configure,
        run: async (tk) =>
          (await put('/marketing/objectives', tk, { items: [{ key: 'zzz_never', label: 'Never', active: false }] })).status,
      },
      {
        name: 'GET /marketing/backfill-report',
        allowed: has('campaign:read', 'marketing_reports:read'),
        run: async (tk) => (await get('/marketing/backfill-report', tk)).status,
      },
    ];
    const cases = SYSTEM_ROLES.flatMap((role) =>
      calls.map((call) => [role.key, call.name, call.allowed(role.permissions, role.scope)] as const),
    );

    const tokens = new Map<string, string>();
    it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
      if (!tokens.has(roleKey)) {
        await resetRateLimits();
        tokens.set(
          roleKey,
          roleKey === 'org_owner' ? org.token : (await addMember(t, org.token, 'camp', [roleKey], `${roleKey}-mx@camp.test`)).token,
        );
      }
      const token = tokens.get(roleKey)!;
      const status = await calls.find((x) => x.name === callName)!.run(token);
      if (allowed) expect(status).not.toBe(403);
      else expect(status).toBe(403);
    });

    it('gives campaign access to marketing, admins and (read only) finance', () => {
      const holders = (p: PermissionKey) =>
        SYSTEM_ROLES.filter((r) => r.permissions.includes(p))
          .map((r) => r.key)
          .sort();
      expect(holders('campaign:manage')).toEqual(['marketing_executive', 'marketing_manager', 'org_admin', 'org_owner']);
      expect(holders('campaign:read')).toEqual(['finance', 'marketing_executive', 'marketing_manager', 'org_admin', 'org_owner']);
      expect(holders('marketing_reports:read')).toEqual(['finance', 'marketing_executive', 'marketing_manager', 'org_admin', 'org_owner']);
      const exec = SYSTEM_ROLES.find((r) => r.key === 'marketing_executive')!;
      expect(exec.scope).toBe('OWN');
      expect(exec.permissions).not.toContain('customer:pii:read');
      expect(exec.permissions).not.toContain('lead:read');
    });
  });
});
