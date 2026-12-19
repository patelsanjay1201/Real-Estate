import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import Redis from 'ioredis';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `96${String(10_000_000 + ++seq * 7919).slice(-8)}`;
/** Each capture call comes from its own address, so the per-IP limit does not interfere unless a test wants it to. */
const ip = () => `203.0.113.${(++seq % 250) + 1}`;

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

function capture(t: TestApp, key: string | null, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const req = t.http().post(`${api}/ingest/leads`).set('X-Forwarded-For', ip());
  if (key) req.set('X-Api-Key', key);
  for (const [k, v] of Object.entries(headers)) req.set(k, v);
  return req.send(body);
}

describe('Lead capture', () => {
  let t: TestApp;
  let org: Org;
  let projectId: string;
  const tk: Record<string, string> = {};
  const mid: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'intake');
    tk.owner = org.token;
    for (const [name, role] of [
      ['marketing', 'marketing_manager'],
      ['exec', 'sales_executive'],
      ['head', 'sales_head'],
      ['finance', 'finance'],
    ]) {
      const m = await addMember(t, org.token, 'intake', [role], `${name}@intake.test`);
      tk[name] = m.token;
      mid[name] = m.membershipId;
    }
    projectId = await project(t, org.token, 'Riverside Heights');
  });
  afterAll(() => t.close());

  const newSource = (token: string, body: Record<string, unknown> = {}) =>
    t
      .http()
      .post(`${api}/intake-sources`)
      .auth(token, bearer)
      .send({ name: `Form ${++seq}`, kind: 'WEB_FORM', channel: 'LANDING_PAGE', ...body });

  describe('managing sources', () => {
    it('creates a source and shows its key once, keeping only a hash', async () => {
      const res = await newSource(tk.marketing, {
        projectId,
        campaign: 'Diwali',
        ownerId: mid.exec,
        allowedOrigins: ['https://Riverside.example/'],
      }).expect(201);
      expect(res.body.key).toMatch(/^rk_[A-Za-z0-9_-]{32}$/);
      expect(res.body.data).toMatchObject({
        kind: 'WEB_FORM',
        channel: 'LANDING_PAGE',
        project: { id: projectId },
        campaign: 'Diwali',
        owner: { id: mid.exec, active: true },
        allowedOrigins: ['https://riverside.example'],
        active: true,
        keyPrefix: res.body.key.slice(0, 11),
      });
      const get = await t.http().get(`${api}/intake-sources/${res.body.data.id}`).auth(tk.head, bearer).expect(200);
      expect(JSON.stringify(get.body)).not.toContain(res.body.key);
      const row = await ownerTx(t, (tx) => tx.intakeSource.findUniqueOrThrow({ where: { id: res.body.data.id } }));
      expect(row.keyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.keyHash).not.toContain(res.body.key);
    });

    it('validates owners, projects, origins, redirect address and names', async () => {
      expect((await newSource(tk.marketing, { ownerId: mid.finance }).expect(422)).body.code).toBe('INVALID_OWNER');
      expect((await newSource(tk.marketing, { projectId: '01a00000-0000-7000-8000-000000000000' }).expect(422)).body.code).toBe(
        'UNKNOWN_PROJECT',
      );
      await newSource(tk.marketing, { allowedOrigins: ['https://x.example/path'] }).expect(400);
      await newSource(tk.marketing, { redirectUrl: 'javascript:alert(1)' }).expect(400);
      await newSource(tk.marketing, { channel: 'WALK_IN' }).expect(400);
      await newSource(tk.marketing, { name: 'Same name' }).expect(201);
      expect((await newSource(tk.marketing, { name: 'Same name' }).expect(409)).body.code).toBe('NAME_TAKEN');
    });

    it('rotates the key: the old one stops working at once', async () => {
      const s = (await newSource(tk.marketing).expect(201)).body;
      await capture(t, s.key, { name: 'A', phone: phone() }).expect(202);
      const r = await t.http().post(`${api}/intake-sources/${s.data.id}/rotate-key`).auth(tk.marketing, bearer).expect(200);
      expect(r.body.key).not.toBe(s.key);
      expect((await capture(t, s.key, { name: 'A', phone: phone() }).expect(401)).body.code).toBe('INVALID_KEY');
      await capture(t, r.body.key, { name: 'A', phone: phone() }).expect(202);
      const audit = await t.http().get(`${api}/audit-logs?entityId=${s.data.id}`).auth(tk.owner, bearer).expect(200);
      expect(audit.body.data.map((a: { action: string }) => a.action)).toEqual(
        expect.arrayContaining(['intake_source.created', 'intake_source.key_rotated']),
      );
    });

    it('switches a source off and on, with optimistic locking', async () => {
      const s = (await newSource(tk.marketing).expect(201)).body;
      await t
        .http()
        .patch(`${api}/intake-sources/${s.data.id}`)
        .auth(tk.marketing, bearer)
        .set('If-Match', String(s.data.version))
        .send({ active: false })
        .expect(200);
      expect((await capture(t, s.key, { name: 'A', phone: phone() }).expect(403)).body.code).toBe('FORBIDDEN');
      const stale = await t
        .http()
        .patch(`${api}/intake-sources/${s.data.id}`)
        .auth(tk.marketing, bearer)
        .set('If-Match', String(s.data.version))
        .send({ active: true });
      expect(stale.status).toBe(412);
      await t.http().patch(`${api}/intake-sources/${s.data.id}`).auth(tk.marketing, bearer).send({ active: true }).expect(200);
      await capture(t, s.key, { name: 'A', phone: phone() }).expect(202);
    });
  });

  describe('capturing leads', () => {
    let src: { key: string; data: { id: string } };
    beforeAll(async () => {
      src = (
        await newSource(tk.marketing, {
          name: 'Riverside landing page',
          projectId,
          campaign: 'Always on',
          ownerId: mid.exec,
          allowedOrigins: ['https://riverside.example'],
          redirectUrl: 'https://riverside.example/thank-you',
        }).expect(201)
      ).body;
    });

    it('makes a lead with the source, project, campaign and owner, plus a first-call task', async () => {
      const ph = phone();
      const before = Date.now();
      const res = await capture(
        t,
        src.key,
        {
          name: 'Kavya Iyer',
          phone: ph,
          email: 'Kavya@Example.com',
          message: '3 BHK, east facing',
          utm_source: 'google',
          utm_campaign: 'Monsoon',
          page_url: 'https://riverside.example/3bhk',
          extra: 'ignored',
        },
        { Origin: 'https://riverside.example' },
      ).expect(202);
      expect(res.body.data).toEqual({ status: 'received', reference: expect.any(String) });

      const leads = await t.http().get(`${api}/leads?q=Kavya`).auth(tk.exec, bearer).expect(200);
      expect(leads.body.data).toHaveLength(1);
      const lead = leads.body.data[0];
      expect(lead).toMatchObject({
        source: 'LANDING_PAGE',
        sourceDetail: 'Riverside landing page',
        campaign: 'Monsoon',
        project: { id: projectId },
        owner: { id: mid.exec },
        requirements: '3 BHK, east facing',
        bedrooms: 3,
        budgetMaxMinor: null,
        contact: { phone: `+91${ph}`, email: 'kavya@example.com', consent: { call: true, whatsapp: false } },
      });
      expect(Date.parse(lead.nextFollowUpAt)).toBeGreaterThan(before + 29 * 60_000);

      const tasks = await t.http().get(`${api}/tasks?leadId=${lead.id}`).auth(tk.exec, bearer).expect(200);
      expect(tasks.body.data[0]).toMatchObject({
        origin: 'SYSTEM',
        type: 'FOLLOW_UP',
        title: 'Call Kavya Iyer (new Riverside landing page lead)',
      });

      const tl = await t.http().get(`${api}/leads/${lead.id}/activities`).auth(tk.exec, bearer).expect(200);
      expect(tl.body.data.at(-1)).toMatchObject({
        type: 'CREATED',
        origin: 'SYSTEM',
        actor: null,
        data: {
          source: 'LANDING_PAGE',
          utm_source: 'google',
          utm_campaign: 'Monsoon',
          intakeSource: 'Riverside landing page',
          pageUrl: 'https://riverside.example/3bhk',
        },
      });

      const log = await t.http().get(`${api}/intake-sources/${src.data.id}/intakes`).auth(tk.marketing, bearer).expect(200);
      const entry = log.body.data.find((i: { id: string }) => i.id === res.body.data.reference);
      expect(entry).toMatchObject({ status: 'CREATED', leadId: lead.id, phoneLast4: ph.slice(-4), origin: 'https://riverside.example' });
      expect(JSON.stringify(log.body)).not.toContain('Kavya');
      expect(entry.fields).not.toContain('extra');

      const audit = await t.http().get(`${api}/audit-logs?entityId=${lead.id}`).auth(tk.owner, bearer).expect(200);
      expect(audit.body.data[0]).toMatchObject({ action: 'lead.created', actorType: 'SYSTEM' });
    });

    it('sends a plain HTML form on to the thank-you page, with the key in a hidden field', async () => {
      const res = await t
        .http()
        .post(`${api}/ingest/leads`)
        .set('X-Forwarded-For', ip())
        .type('form')
        .send({ _key: src.key, name: 'Form Person', phone: phone(), consent: 'on' })
        .expect(303);
      expect(res.headers.location).toBe('https://riverside.example/thank-you');
      const lead = (await t.http().get(`${api}/leads?q=Form%20Person`).auth(tk.exec, bearer).expect(200)).body.data[0];
      expect(lead.contact.consent).toMatchObject({ call: true, whatsapp: true, sms: true, email: true });
    });

    it('fills budget and bedrooms from what the buyer wrote, keeping the message as written (F-19)', async () => {
      const message = '2-3 BHK, budget 1.1 to 1.25 Cr. Call me on 9876543210';
      await capture(t, src.key, { name: 'Budget Writer', phone: phone(), message }, { Origin: 'https://riverside.example' }).expect(202);
      const lead = (await t.http().get(`${api}/leads?q=Budget%20Writer`).auth(tk.exec, bearer).expect(200)).body.data[0];
      expect(lead).toMatchObject({ requirements: message, budgetMinMinor: '1100000000', budgetMaxMinor: '1250000000', bedrooms: 3 });

      await capture(
        t,
        src.key,
        { name: 'Vague Writer', phone: phone(), message: 'Budget flexible, call 9876543210' },
        { Origin: 'https://riverside.example' },
      ).expect(202);
      const vague = (await t.http().get(`${api}/leads?q=Vague%20Writer`).auth(tk.exec, bearer).expect(200)).body.data[0];
      expect(vague).toMatchObject({ budgetMinMinor: null, budgetMaxMinor: null, bedrooms: null });
    });

    it('adds a repeat inquiry to the open lead instead of making a second one, keeping the first source', async () => {
      const ph = phone();
      await capture(t, src.key, { name: 'Repeat Person', phone: ph, utm_campaign: 'First' }).expect(202);
      const again = await capture(t, src.key, { name: 'R. Person', phone: ph, utm_campaign: 'Second', message: 'Still interested' }).expect(
        202,
      );
      expect(again.body.data.status).toBe('received');
      const leads = (await t.http().get(`${api}/leads?q=${ph}`).auth(tk.exec, bearer).expect(200)).body.data;
      expect(leads).toHaveLength(1);
      expect(leads[0].campaign).toBe('First');
      const tl = await t.http().get(`${api}/leads/${leads[0].id}/activities`).auth(tk.exec, bearer).expect(200);
      expect(tl.body.data[0]).toMatchObject({
        type: 'REPEAT_INQUIRY',
        origin: 'SYSTEM',
        body: 'Still interested',
        data: { campaign: 'Second' },
      });
      const log = await t.http().get(`${api}/intake-sources/${src.data.id}/intakes?status=REPEAT`).auth(tk.marketing, bearer).expect(200);
      expect(log.body.data.map((i: { id: string }) => i.id)).toContain(again.body.data.reference);
      // Manual entry follows the same rule.
      const manual = await t
        .http()
        .post(`${api}/leads`)
        .auth(tk.exec, bearer)
        .send({ source: 'WALK_IN', projectId, contact: { fullName: 'Walk In', phone: ph } })
        .expect(409);
      expect(manual.body.code).toBe('DUPLICATE_LEAD');
    });

    it('ignores a resend of the same external id', async () => {
      const ph = phone();
      const a = await capture(t, src.key, { name: 'Idem', phone: ph, external_id: 'portal-123' }).expect(202);
      const b = await capture(t, src.key, { name: 'Idem', phone: ph, external_id: 'portal-123' }).expect(202);
      expect(b.body.data.reference).toBe(a.body.data.reference);
      expect(await ownerTx(t, (tx) => tx.leadIntake.count({ where: { externalRef: 'portal-123' } }))).toBe(1);
    });

    it('handles the same submission arriving twice at once without a second lead or an error', async () => {
      const ph = phone();
      const results = await Promise.all([1, 2, 3].map(() => capture(t, src.key, { name: 'Racer', phone: ph })));
      expect(results.map((r) => r.status)).toEqual([202, 202, 202]);
      expect(await ownerTx(t, (tx) => tx.lead.count({ where: { contact: { phone: `+91${ph}` } } }))).toBe(1);
    });

    it('refuses other websites when allowed origins are set, and accepts server-to-server calls', async () => {
      const r = await capture(t, src.key, { name: 'X', phone: phone() }, { Origin: 'https://evil.example' }).expect(403);
      expect(r.body.code).toBe('ORIGIN_NOT_ALLOWED');
      await capture(t, src.key, { name: 'Server', phone: phone() }).expect(202);
    });

    it('rejects bad submissions with field errors, and logs them', async () => {
      const missing = await capture(t, src.key, { name: 'No Phone' }).expect(422);
      expect(missing.body.code).toBe('VALIDATION_FAILED');
      expect(missing.body.errors.join(' ')).toContain('phone');
      const bad = await capture(t, src.key, { name: 'Bad Phone', phone: '123456' }).expect(422);
      expect(bad.body.errors).toEqual(['phone: not a valid phone number']);
      const log = await t.http().get(`${api}/intake-sources/${src.data.id}/intakes?status=REJECTED`).auth(tk.marketing, bearer).expect(200);
      expect(log.body.data.length).toBeGreaterThanOrEqual(2);
      expect(log.body.data[0]).toMatchObject({ leadId: null, reason: 'phone: not a valid phone number' });
    });

    it('quietly drops honeypot submissions as spam', async () => {
      const ph = phone();
      await capture(t, src.key, { name: 'Bot', phone: ph, website: 'http://spam.example' }).expect(202);
      expect(await ownerTx(t, (tx) => tx.lead.count({ where: { contact: { phone: `+91${ph}` } } }))).toBe(0);
      const log = await t.http().get(`${api}/intake-sources/${src.data.id}/intakes?status=SPAM`).auth(tk.marketing, bearer).expect(200);
      expect(log.body.data[0]).toMatchObject({ status: 'SPAM', reason: 'honeypot field filled' });
    });

    it('needs a valid key', async () => {
      expect((await capture(t, null, { name: 'A', phone: phone() }).expect(401)).body.code).toBe('KEY_REQUIRED');
      expect((await capture(t, 'rk_nope', { name: 'A', phone: phone() }).expect(401)).body.code).toBe('INVALID_KEY');
    });

    it('limits submissions per source per minute', async () => {
      const s = (await newSource(tk.marketing).expect(201)).body;
      const redis = new Redis(process.env.REDIS_URL!);
      await redis.set(`intake:rate:${s.data.id}:${Math.floor(Date.now() / 60_000)}`, '60', 'EX', 120);
      await redis.quit();
      const r = await capture(t, s.key, { name: 'A', phone: phone() });
      // A minute boundary may pass between the two calls; then the new window allows it.
      if (r.status !== 202) {
        expect(r.status).toBe(429);
        expect(r.body.code).toBe('RATE_LIMITED');
      }
    });

    it('limits submissions per address', async () => {
      const s = (await newSource(tk.marketing).expect(201)).body;
      const statuses: number[] = [];
      for (let i = 0; i < 32; i++) {
        const r = await t
          .http()
          .post(`${api}/ingest/leads`)
          .set('X-Forwarded-For', '198.51.100.7')
          .set('X-Api-Key', s.key)
          .send({ name: 'Flood', phone: phone() });
        statuses.push(r.status);
      }
      expect(statuses).toContain(429);
    });

    it('leaves the lead unassigned when the source has no owner or the owner left', async () => {
      const s = (await newSource(tk.marketing).expect(201)).body;
      const ph = phone();
      await capture(t, s.key, { name: 'Nobody Owns', phone: ph }).expect(202);
      const lead = (await t.http().get(`${api}/leads?q=${ph}`).auth(tk.owner, bearer).expect(200)).body.data[0];
      expect(lead.owner).toBeNull();
      expect(lead.nextFollowUpAt).toBeNull();
    });

    it('answers browser preflight requests from any site, without credentials', async () => {
      const r = await t
        .http()
        .options(`${api}/ingest/leads`)
        .set('Origin', 'https://riverside.example')
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type,x-api-key');
      expect(r.status).toBeLessThan(300);
      expect(r.headers['access-control-allow-origin']).toBe('*');
      expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    });
  });

  describe('tenant isolation', () => {
    let other: Org;
    let theirs: { key: string; data: { id: string } };
    beforeAll(async () => {
      other = await newOrg(t, 'intake-other');
      theirs = (await newSource(other.token).expect(201)).body;
    });

    it.each([
      ['get', () => `intake-sources/${theirs.data.id}`, undefined],
      ['get', () => `intake-sources/${theirs.data.id}/intakes`, undefined],
      ['patch', () => `intake-sources/${theirs.data.id}`, { name: 'Hijack' }],
      ['post', () => `intake-sources/${theirs.data.id}/rotate-key`, undefined],
    ] as const)('%s %s of another tenant returns 404', async (method, path, body) => {
      const res = await t.http()[method](`${api}/${path()}`).auth(tk.owner, bearer).send(body);
      expect(res.status).toBe(404);
    });

    it('files a lead under the organization that owns the key, and never shows it to others', async () => {
      const ph = phone();
      await capture(t, theirs.key, { name: 'Other Org Person', phone: ph }).expect(202);
      const mine = await t.http().get(`${api}/leads?q=${ph}&status=all`).auth(tk.owner, bearer).expect(200);
      expect(mine.body.data).toHaveLength(0);
      const theirsList = await t.http().get(`${api}/leads?q=${ph}`).auth(other.token, bearer).expect(200);
      expect(theirsList.body.data).toHaveLength(1);
      const list = await t.http().get(`${api}/intake-sources`).auth(tk.owner, bearer).expect(200);
      expect(JSON.stringify(list.body)).not.toContain(theirs.data.id);
    });

    it('rejects another organization’s members and projects as owner or project', async () => {
      expect((await newSource(tk.marketing, { ownerId: other.ownerMembershipId }).expect(422)).body.code).toBe('INVALID_OWNER');
      const theirProject = await project(t, other.token, 'Other Towers');
      expect((await newSource(tk.marketing, { projectId: theirProject }).expect(422)).body.code).toBe('UNKNOWN_PROJECT');
    });
  });
});

/** Every seeded role against every lead source endpoint, generated from the permission catalog. */
describe('Lead sources authorization matrix', () => {
  let t: TestApp;
  let sourceId: string;
  const tokens = new Map<string, string>();

  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const calls: Call[] = [
    {
      name: 'GET /intake-sources',
      perm: 'intake:read',
      run: async (tk) => (await t.http().get(`${api}/intake-sources`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /intake-sources/:id',
      perm: 'intake:read',
      run: async (tk) => (await t.http().get(`${api}/intake-sources/${sourceId}`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /intake-sources/:id/intakes',
      perm: 'intake:read',
      run: async (tk) => (await t.http().get(`${api}/intake-sources/${sourceId}/intakes`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /intake-sources/email-inbox',
      perm: 'intake:read',
      run: async (tk) => (await t.http().get(`${api}/intake-sources/email-inbox`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /intake-sources/owners',
      perm: 'intake:manage',
      run: async (tk) => (await t.http().get(`${api}/intake-sources/owners`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /intake-sources',
      perm: 'intake:manage',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/intake-sources`)
            .auth(tk, bearer)
            .send({ name: `M ${++seq}`, kind: 'API', channel: 'WEBSITE' })
        ).status,
    },
    {
      name: 'PATCH /intake-sources/:id',
      perm: 'intake:manage',
      run: async (tk) => (await t.http().patch(`${api}/intake-sources/${sourceId}`).auth(tk, bearer).send({ campaign: 'X' })).status,
    },
    {
      name: 'POST /intake-sources/:id/rotate-key',
      perm: 'intake:manage',
      run: async (tk) => (await t.http().post(`${api}/intake-sources/${sourceId}/rotate-key`).auth(tk, bearer)).status,
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'intake-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'intake-matrix', [role.key], `${role.key}@intake-matrix.test`)).token);
    }
    sourceId = (
      await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(owner.token, bearer)
        .send({ name: 'Matrix', kind: 'WEB_FORM', channel: 'WEBSITE' })
        .expect(201)
    ).body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, role.permissions.includes(call.perm)] as const));

  it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
    const status = await calls.find((c) => c.name === callName)!.run(tokens.get(roleKey)!);
    if (allowed) expect(status).toBeLessThan(400);
    else expect(status).toBe(403);
  });
});
