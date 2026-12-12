import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { MAX_META_ATTEMPTS, MetaLeadsService } from '../src/modules/intake/meta/meta-leads.service';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const APP_SECRET = process.env.META_APP_SECRET!;
const VERIFY = process.env.META_VERIFY_TOKEN!;
let seq = 0;
const num = () => String(9_000_000_000 + ++seq * 7919 + (Date.now() % 1000) * 100_000);
const phone = () => `+9198${String(10_000_000 + ++seq * 7919).slice(-8)}`;

/**
 * A stand-in for Meta's Graph API (GET /v25.0/{lead} and POST /v25.0/{page}/subscribed_apps), with the
 * response shapes from Meta's documentation. It records the tokens it was given so tests can check
 * which source's token was used.
 */
class FakeGraph {
  server!: Server;
  leads = new Map<string, { token: string; body: unknown }>();
  /** A status and body to answer with instead, for the next N lead reads. */
  failures: { status: number; body: unknown }[] = [];
  calls: { path: string; token: string | null }[] = [];

  start() {
    this.server = createServer((req, res) => void this.handle(req, res));
    return new Promise<void>((ok) => this.server.listen(47811, '127.0.0.1', ok));
  }
  stop() {
    return new Promise<void>((ok) => this.server.close(() => ok()));
  }
  private async handle(req: IncomingMessage, res: import('node:http').ServerResponse) {
    const url = new URL(req.url!, 'http://x');
    let body = '';
    for await (const c of req) body += String(c);
    const token = url.searchParams.get('access_token') ?? new URLSearchParams(body).get('access_token');
    this.calls.push({ path: url.pathname, token });
    const send = (status: number, b: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(b));
    };
    const sub = /^\/v25\.0\/(\d+)\/subscribed_apps$/.exec(url.pathname);
    if (sub && req.method === 'POST') {
      return token === 'page-token-good-0123456789'
        ? send(200, { success: true })
        : send(400, { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190 } });
    }
    const m = /^\/v25\.0\/(\d+)$/.exec(url.pathname);
    if (m && req.method === 'GET') {
      const f = this.failures.shift();
      if (f) return send(f.status, f.body);
      const lead = this.leads.get(m[1]);
      if (!lead) return send(400, { error: { message: 'Unsupported get request.', type: 'GraphMethodException', code: 100 } });
      if (lead.token !== token) return send(400, { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190 } });
      return send(200, lead.body);
    }
    send(404, { error: { message: 'Unknown path', code: 803 } });
  }
}

function signed(body: unknown, secret = APP_SECRET) {
  const raw = JSON.stringify(body);
  return { raw, sig: `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` };
}
const notification = (pageId: string, leadgenId: string, formId = '7000001', extra: Record<string, unknown> = {}) => ({
  object: 'page',
  entry: [
    {
      id: pageId,
      time: Math.floor(Date.now() / 1000),
      changes: [
        {
          field: 'leadgen',
          value: {
            leadgen_id: leadgenId,
            page_id: pageId,
            form_id: formId,
            adgroup_id: '6000001',
            ad_id: '6000001',
            created_time: 1765500000,
            ...extra,
          },
        },
      ],
    },
  ],
});
const leadBody = (id: string, fields: Record<string, string>, formId = '7000001') => ({
  id,
  created_time: '2026-12-12T08:00:00+0000',
  ad_id: '6000001',
  form_id: formId,
  field_data: Object.entries(fields).map(([name, v]) => ({ name, values: [v] })),
});

describe('Meta lead ads', () => {
  let t: TestApp;
  let meta: MetaLeadsService;
  const graph = new FakeGraph();
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: { membershipId: string; token: string };
  let pageId: string;
  let src: string;

  const hook = (body: unknown, secret?: string) => {
    const { raw, sig } = signed(body, secret);
    return t.http().post(`${api}/ingest/meta-lead-ads`).set('Content-Type', 'application/json').set('X-Hub-Signature-256', sig).send(raw);
  };
  const leadsNamed = async (q: string, token = org.token) =>
    (
      await t
        .http()
        .get(`${api}/leads?q=${encodeURIComponent(q)}`)
        .auth(token, bearer)
        .expect(200)
    ).body.data;
  const events = async (sourceId: string, token = org.token, status = '') =>
    (
      await t
        .http()
        .get(`${api}/intake-sources/${sourceId}/meta-events${status ? `?status=${status}` : ''}`)
        .auth(token, bearer)
        .expect(200)
    ).body.data;
  async function newSource(token: string, body: Record<string, unknown>) {
    const res = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(token, bearer)
      .send({ name: `Meta ${++seq}`, kind: 'META_LEAD_ADS', channel: 'FACEBOOK', ...body })
      .expect(201);
    return res.body.data as { id: string; hasPageToken: boolean; metaPageId: string; metaFormIds: string[] };
  }
  /** Sends a lead through the webhook and the background step, as Meta and the job would. */
  async function deliver(leadgenId: string, fields: Record<string, string>, opts: { page?: string; token?: string; formId?: string } = {}) {
    graph.leads.set(leadgenId, { token: opts.token ?? 'page-token-good-0123456789', body: leadBody(leadgenId, fields, opts.formId) });
    await hook(notification(opts.page ?? pageId, leadgenId, opts.formId)).expect(200);
    return meta.drain(new Date());
  }

  beforeAll(async () => {
    await graph.start();
    t = await createTestApp();
    await resetDatabase(t);
    meta = t.app.get(MetaLeadsService);
    org = await newOrg(t, 'metaads');
    other = await newOrg(t, 'metaads-other');
    exec = await addMember(t, org.token, 'metaads', ['sales_executive'], 'exec@metaads.test');
    pageId = num();
    src = (
      await newSource(org.token, {
        name: 'Facebook: Lakeview',
        metaPageId: pageId,
        metaPageToken: 'page-token-good-0123456789',
        ownerId: exec.membershipId,
        campaign: 'Lakeview launch',
      })
    ).id;
  });
  afterAll(async () => {
    await t.close();
    await graph.stop();
  });

  describe('connecting a Page', () => {
    it('saves the Page token encrypted and never returns it', async () => {
      const s = await t.http().get(`${api}/intake-sources/${src}`).auth(org.token, bearer).expect(200);
      expect(s.body.data).toMatchObject({ kind: 'META_LEAD_ADS', metaPageId: pageId, metaFormIds: [], hasPageToken: true });
      expect(JSON.stringify(s.body)).not.toContain('page-token-good');
      const row = await ownerTx(t, (tx) => tx.intakeSource.findUniqueOrThrow({ where: { id: src } }));
      expect(row.secretCiphertext).toMatch(/^v1:/);
      expect(row.secretCiphertext).not.toContain('page-token');
      const audit = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityId: src } }));
      expect(JSON.stringify(audit)).not.toContain('page-token-good');
    });

    it('a token encrypted for one source cannot be used by another', async () => {
      const s2 = await newSource(org.token, { metaPageId: num(), metaPageToken: 'page-token-good-0123456789' });
      const a = await ownerTx(t, (tx) => tx.intakeSource.findUniqueOrThrow({ where: { id: src } }));
      await ownerTx(t, (tx) => tx.intakeSource.update({ where: { id: s2.id }, data: { secretCiphertext: a.secretCiphertext } }));
      const lid = num();
      graph.leads.set(lid, {
        token: 'page-token-good-0123456789',
        body: leadBody(lid, { full_name: 'Swapped Token', phone_number: phone() }),
      });
      const page = (await ownerTx(t, (tx) => tx.intakeSource.findUniqueOrThrow({ where: { id: s2.id } }))).metaPageId!;
      await hook(notification(page, lid)).expect(200);
      await meta.drain(new Date());
      const [ev] = await events(s2.id);
      expect(ev).toMatchObject({ status: 'FAILED', lastError: 'Could not read the saved Page token' });
    });

    it('needs a Page id, and rejects Meta fields on other kinds of source', async () => {
      const r = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: 'No page', kind: 'META_LEAD_ADS', channel: 'FACEBOOK' })
        .expect(422);
      expect(r.body.code).toBe('META_PAGE_REQUIRED');
      await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: 'Bad page', kind: 'META_LEAD_ADS', channel: 'FACEBOOK', metaPageId: 'my-page' })
        .expect(400);
      const form = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: `Form ${++seq}`, kind: 'WEB_FORM', channel: 'WEBSITE' })
        .expect(201);
      const p = await t
        .http()
        .patch(`${api}/intake-sources/${form.body.data.id}`)
        .auth(org.token, bearer)
        .send({ metaPageId: '123' })
        .expect(422);
      expect(p.body.code).toBe('NOT_A_META_SOURCE');
    });

    it('subscribes the Page to the app with the saved token, and reports Meta’s refusal', async () => {
      const ok = await t.http().post(`${api}/intake-sources/${src}/meta-subscribe`).auth(org.token, bearer).expect(200);
      expect(ok.body.data).toEqual({ subscribed: true, pageId });
      expect(graph.calls.at(-1)).toEqual({ path: `/v25.0/${pageId}/subscribed_apps`, token: 'page-token-good-0123456789' });
      const bad = await newSource(org.token, { metaPageId: num(), metaPageToken: 'page-token-expired-000000' });
      const r = await t.http().post(`${api}/intake-sources/${bad.id}/meta-subscribe`).auth(org.token, bearer).expect(422);
      expect(r.body).toMatchObject({ code: 'META_ERROR' });
      expect(JSON.stringify(r.body)).not.toContain('page-token');
      const none = await newSource(org.token, { metaPageId: num() });
      expect((await t.http().post(`${api}/intake-sources/${none.id}/meta-subscribe`).auth(org.token, bearer).expect(422)).body.code).toBe(
        'META_TOKEN_MISSING',
      );
    });

    it('answers Meta’s verification only with the right verify token', async () => {
      const ok = await t
        .http()
        .get(`${api}/ingest/meta-lead-ads?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=1158201444`)
        .expect(200);
      expect(ok.text).toBe('1158201444');
      await t.http().get(`${api}/ingest/meta-lead-ads?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`).expect(403);
      await t.http().get(`${api}/ingest/meta-lead-ads?hub.mode=unsubscribe&hub.verify_token=${VERIFY}&hub.challenge=1`).expect(403);
    });

    it('reports the server set-up', async () => {
      const r = await t.http().get(`${api}/intake-sources/meta-status`).auth(org.token, bearer).expect(200);
      expect(r.body.data).toMatchObject({ provider: 'graph', secretsConfigured: true, callbackPath: '/api/v1/ingest/meta-lead-ads' });
    });
  });

  describe('receiving leads', () => {
    it('reads the lead from Meta with the Page token and enters it with answers, ad ids and call-back consent only', async () => {
      const lid = num();
      const ph = phone();
      const r = await deliver(lid, {
        full_name: 'Rohan Kulkarni',
        phone_number: ph,
        email: 'Rohan.K@Example.com',
        city: 'Pune',
        'preferred_configuration?': '3 BHK',
      });
      expect(r).toMatchObject({ done: 1 });
      const [lead] = await leadsNamed('Rohan Kulkarni', exec.token);
      expect(lead).toMatchObject({
        source: 'FACEBOOK',
        sourceDetail: 'Facebook: Lakeview',
        campaign: 'Lakeview launch',
        owner: { id: exec.membershipId },
        requirements: 'Preferred configuration?: 3 BHK',
        contact: {
          phone: ph,
          email: 'rohan.k@example.com',
          city: 'Pune',
          consent: { call: true, whatsapp: false, sms: false, email: false },
        },
      });
      expect(graph.calls.find((c) => c.path === `/v25.0/${lid}`)?.token).toBe('page-token-good-0123456789');
      const [ev] = await events(src);
      expect(ev).toMatchObject({ leadgenId: lid, status: 'DONE', attempts: 1, intakeId: expect.any(String) });
      const log = (await t.http().get(`${api}/intake-sources/${src}/intakes`).auth(org.token, bearer).expect(200)).body.data[0];
      expect(log).toMatchObject({
        status: 'CREATED',
        leadId: lead.id,
        externalRef: `meta:${lid}`,
        ad: { platform: 'meta', formId: '7000001', adId: '6000001' },
      });
    });

    it('stores a resent notification once and makes one lead', async () => {
      const lid = num();
      graph.leads.set(lid, {
        token: 'page-token-good-0123456789',
        body: leadBody(lid, { full_name: 'Resent Lead', phone_number: phone() }),
      });
      await hook(notification(pageId, lid)).expect(200);
      const again = await hook(notification(pageId, lid)).expect(200);
      expect(again.body).toEqual({ received: true, stored: 0 });
      await meta.drain(new Date());
      expect(await leadsNamed('Resent Lead')).toHaveLength(1);
    });

    it('refuses a notification with a missing or wrong signature and stores nothing', async () => {
      const before = await ownerTx(t, (tx) => tx.metaLeadEvent.count());
      const body = notification(pageId, num());
      await hook(body, 'not-the-app-secret-000000000').expect(401);
      await t.http().post(`${api}/ingest/meta-lead-ads`).set('Content-Type', 'application/json').send(JSON.stringify(body)).expect(401);
      // A valid signature over different bytes than were sent.
      const { sig } = signed(body);
      await t
        .http()
        .post(`${api}/ingest/meta-lead-ads`)
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(JSON.stringify({ ...body, object: 'page ' }))
        .expect(401);
      expect(await ownerTx(t, (tx) => tx.metaLeadEvent.count())).toBe(before);
    });

    it('ignores other webhook fields, unknown Pages and malformed ids', async () => {
      const before = await ownerTx(t, (tx) => tx.metaLeadEvent.count());
      expect(
        (await hook({ object: 'page', entry: [{ changes: [{ field: 'feed', value: { page_id: pageId } }] }] }).expect(200)).body.stored,
      ).toBe(0);
      expect((await hook(notification(num(), num())).expect(200)).body.stored).toBe(0);
      expect((await hook(notification(pageId, 'abc')).expect(200)).body.stored).toBe(0);
      expect((await hook({ object: 'user', entry: [] }).expect(200)).body.stored).toBe(0);
      expect(await ownerTx(t, (tx) => tx.metaLeadEvent.count())).toBe(before);
    });

    it('logs a lead without a name or phone as rejected', async () => {
      await deliver(num(), { email: 'only@example.com', full_name: 'Email Only Meta' });
      expect(await leadsNamed('Email Only Meta')).toHaveLength(0);
      const rejected = (await t.http().get(`${api}/intake-sources/${src}/intakes?status=REJECTED`).auth(org.token, bearer).expect(200)).body
        .data;
      expect(rejected[0]).toMatchObject({ reason: 'the lead form has no phone number field (phone_number)' });
    });

    it('retries when Meta is unavailable, with growing waits, then gives up', async () => {
      const lid = num();
      graph.leads.set(lid, {
        token: 'page-token-good-0123456789',
        body: leadBody(lid, { full_name: 'Flaky Meta', phone_number: phone() }),
      });
      await hook(notification(pageId, lid)).expect(200);
      graph.failures.push({ status: 503, body: { error: { message: 'Service temporarily unavailable', code: 2 } } });
      const t0 = new Date();
      expect(await meta.drain(t0)).toMatchObject({ retry: 1 });
      let [ev] = (await events(src)).filter((e: { leadgenId: string }) => e.leadgenId === lid);
      expect(ev).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'Meta error 2: Service temporarily unavailable' });
      expect(Date.parse(ev.nextAttemptAt) - t0.getTime()).toBe(60_000);
      // Not due yet: nothing happens.
      expect(await meta.drain(new Date(t0.getTime() + 30_000))).toMatchObject({ done: 0, retry: 0 });
      // Then it succeeds.
      expect(await meta.drain(new Date(t0.getTime() + 61_000))).toMatchObject({ done: 1 });
      expect(await leadsNamed('Flaky Meta')).toHaveLength(1);

      const lid2 = num();
      graph.leads.set(lid2, {
        token: 'page-token-good-0123456789',
        body: leadBody(lid2, { full_name: 'Never Meta', phone_number: phone() }),
      });
      await hook(notification(pageId, lid2)).expect(200);
      let at = new Date();
      for (let i = 0; i < MAX_META_ATTEMPTS; i++) {
        graph.failures.push({ status: 500, body: { error: { message: 'An unknown error occurred', code: 1 } } });
        await meta.drain(at);
        at = new Date(at.getTime() + 61 * 60_000);
      }
      graph.failures = [];
      [ev] = (await events(src)).filter((e: { leadgenId: string }) => e.leadgenId === lid2);
      expect(ev).toMatchObject({ status: 'FAILED', attempts: MAX_META_ATTEMPTS });
    });

    it('fails at once on a token Meta refuses, and can be tried again after a new token is saved', async () => {
      const s = await newSource(org.token, { metaPageId: num(), metaPageToken: 'page-token-expired-000000' });
      const lid = num();
      await deliver(lid, { full_name: 'Token Fixed', phone_number: phone() }, { page: s.metaPageId });
      const [ev] = await events(s.id, org.token, 'FAILED');
      expect(ev).toMatchObject({ attempts: 1, lastError: expect.stringContaining('Meta error 190') });
      expect(ev.lastError).not.toContain('page-token');

      const src2 = await t.http().get(`${api}/intake-sources/${s.id}`).auth(org.token, bearer).expect(200);
      await t
        .http()
        .patch(`${api}/intake-sources/${s.id}`)
        .auth(org.token, bearer)
        .set('If-Match', String(src2.body.data.version))
        .send({ metaPageToken: 'page-token-good-0123456789' })
        .expect(200);
      await t.http().post(`${api}/intake-sources/${s.id}/meta-events/${ev.id}/retry`).auth(org.token, bearer).expect(200);
      expect(
        (await t.http().post(`${api}/intake-sources/${s.id}/meta-events/${ev.id}/retry`).auth(org.token, bearer).expect(422)).body.code,
      ).toBe('NOT_RETRYABLE');
      await meta.drain(new Date());
      expect(await leadsNamed('Token Fixed')).toHaveLength(1);
    });

    it('skips lead forms the source does not take, and leads that arrive after it is switched off', async () => {
      const s = await newSource(org.token, { metaPageId: num(), metaFormIds: ['7000099'], metaPageToken: 'page-token-good-0123456789' });
      await deliver(num(), { full_name: 'Other Form', phone_number: phone() }, { page: s.metaPageId, formId: '7000001' });
      await deliver(num(), { full_name: 'Right Form', phone_number: phone() }, { page: s.metaPageId, formId: '7000099' });
      expect(await leadsNamed('Other Form')).toHaveLength(0);
      expect(await leadsNamed('Right Form')).toHaveLength(1);
      expect((await events(s.id, org.token, 'IGNORED'))[0].lastError).toBe('Lead form 7000001 is not one this source takes');

      const lid = num();
      graph.leads.set(lid, {
        token: 'page-token-good-0123456789',
        body: leadBody(lid, { full_name: 'After Off', phone_number: phone() }, '7000099'),
      });
      await hook(notification(s.metaPageId, lid, '7000099')).expect(200);
      const v = (await t.http().get(`${api}/intake-sources/${s.id}`).auth(org.token, bearer).expect(200)).body.data.version;
      await t
        .http()
        .patch(`${api}/intake-sources/${s.id}`)
        .auth(org.token, bearer)
        .set('If-Match', String(v))
        .send({ active: false })
        .expect(200);
      await meta.drain(new Date());
      expect(await leadsNamed('After Off')).toHaveLength(0);
    });
  });

  describe('tenant isolation', () => {
    it('two organizations connecting the same Page each read it with their own token; only a token Meta accepts gets the lead', async () => {
      const theirs = await newSource(other.token, { metaPageId: pageId, metaPageToken: 'page-token-of-someone-else' });
      const lid = num();
      const r = await deliver(lid, { full_name: 'Shared Page Lead', phone_number: phone() });
      expect(r).toMatchObject({ done: 1, failed: 1 });
      expect(await leadsNamed('Shared Page Lead', org.token)).toHaveLength(1);
      expect(await leadsNamed('Shared Page Lead', other.token)).toHaveLength(0);
      expect((await events(theirs.id, other.token))[0]).toMatchObject({ status: 'FAILED' });
    });

    it('another organization cannot see or act on a source’s Meta events', async () => {
      const [ev] = await events(src);
      await t.http().get(`${api}/intake-sources/${src}/meta-events`).auth(other.token, bearer).expect(404);
      await t.http().post(`${api}/intake-sources/${src}/meta-events/${ev.id}/retry`).auth(other.token, bearer).expect(404);
      await t.http().post(`${api}/intake-sources/${src}/meta-subscribe`).auth(other.token, bearer).expect(404);
    });
  });
});

describe('Meta lead ads authorization matrix', () => {
  let t: TestApp;
  let sourceId: string;
  let eventId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const calls: Call[] = [
    {
      name: 'GET /intake-sources/meta-status',
      perm: 'intake:read',
      run: async (tk) => (await t.http().get(`${api}/intake-sources/meta-status`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /intake-sources/:id/meta-events',
      perm: 'intake:read',
      run: async (tk) => (await t.http().get(`${api}/intake-sources/${sourceId}/meta-events`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /intake-sources/:id/meta-events/:eventId/retry',
      perm: 'intake:manage',
      run: async (tk) => (await t.http().post(`${api}/intake-sources/${sourceId}/meta-events/${eventId}/retry`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /intake-sources/:id/meta-subscribe',
      perm: 'intake:manage',
      run: async (tk) => (await t.http().post(`${api}/intake-sources/${sourceId}/meta-subscribe`).auth(tk, bearer)).status,
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'meta-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'meta-matrix', [role.key], `${role.key}@meta-matrix.test`)).token);
    }
    const s = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(owner.token, bearer)
      .send({ name: 'Matrix Meta', kind: 'META_LEAD_ADS', channel: 'FACEBOOK', metaPageId: '1234567' })
      .expect(201);
    sourceId = s.body.data.id;
    eventId = await ownerTx(t, async (tx) => {
      const e = await tx.metaLeadEvent.create({
        data: { organizationId: owner.org.id, sourceId, leadgenId: '999', pageId: '1234567', status: 'FAILED' },
      });
      return e.id;
    });
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, role.permissions.includes(call.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
    const status = await calls.find((c) => c.name === callName)!.run(tokens.get(roleKey)!);
    // Allowed callers get past authorization; some calls then fail a business rule (no token, already retried).
    if (allowed) expect(status).not.toBe(403);
    else expect(status).toBe(403);
  });
});
