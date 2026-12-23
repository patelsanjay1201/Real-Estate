import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import sharp from 'sharp';
import { uuidv7 } from '../src/common/uuid';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { MediaService } from '../src/modules/social/media.service';
import { SocialAccountsService } from '../src/modules/social/social-accounts.service';
import { SocialPublisherService } from '../src/modules/social/social-publisher.service';
import { SocialSettingsService } from '../src/modules/social/social-settings.service';
import { addMember, createTestApp, login, newOrg, ownerTx, PASSWORD, resetDatabase, resetRateLimits, TestApp } from './harness';

/**
 * Scheduled Facebook and Instagram posts (Milestone M2, ADR 0035): Facebook Login and connected accounts,
 * the media library and its signed links, posts with checks and two-person approval, the publisher
 * against a stand-in for Meta's Graph API, festival reminders, tenant isolation and the authorization matrix.
 */
const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const V = '/v25.0';
const PUBLIC_PORT = 47815;
let seq = 0;
const HOUR = 3_600_000;

type Fail = { match: RegExp; method?: string; status: number; body: unknown; times?: number; afterDoing?: boolean };

/**
 * A stand-in for the Graph API endpoints the app uses to connect accounts and publish, with response
 * shapes from Meta's documentation. Every image URL it is given is fetched, as Meta does, so a broken
 * signed link fails the publish. It can fail a call, or do the work and then lose the reply (as when the
 * connection drops after Meta made the post).
 */
class FakeMeta {
  server!: Server;
  calls: { method: string; path: string; token: string | null; body: Record<string, string> }[] = [];
  fails: Fail[] = [];
  /** Facebook posts and Instagram media made, by account. */
  pagePosts = new Map<string, { id: string; message: string; photos: string[] }[]>();
  igMedia = new Map<string, { id: string; caption: string; timestamp: string }[]>();
  containers = new Map<string, { ig: string; status: string; caption?: string; children?: string[] }>();
  fetched: { url: string; status: number; type: string | null }[] = [];
  /** Tokens Meta considers valid; anything else gets error 190. */
  valid = new Set<string>();
  scopes = new Map<string, string[]>();
  publishLimit = { used: 0, total: 100 };
  /** Status reported for new Instagram containers until they are polled this many times. */
  igPollsBeforeFinished = 0;
  /** Runs before Meta answers a publish call (to take over a lease, for example). */
  beforePublish?: () => Promise<void>;
  private n = 0;
  pages = [
    { id: '1110001', name: 'Alpha Homes Pune', ig: { id: '17841400000001', username: 'alphahomes' } },
    { id: '1110002', name: 'Alpha Homes Mumbai', ig: null },
  ];

  start() {
    this.server = createServer((req, res) => void this.handle(req, res));
    return new Promise<void>((ok) => this.server.listen(47811, '127.0.0.1', ok));
  }
  stop() {
    return new Promise<void>((ok) => this.server.close(() => ok()));
  }
  reset() {
    this.calls = [];
    this.fails = [];
    this.fetched = [];
    this.publishLimit = { used: 0, total: 100 };
    this.igPollsBeforeFinished = 0;
    this.beforePublish = undefined;
  }
  pageToken = (pageId: string) => `page-token-${pageId}-0123456789abcdef`;
  count = (method: string, re: RegExp) => this.calls.filter((c) => c.method === method && re.test(c.path)).length;

  private id() {
    return String(900_000_000 + ++this.n);
  }

  private async fetchImage(url: string) {
    let status = 0;
    let type: string | null = null;
    try {
      const r = await fetch(url);
      status = r.status;
      type = r.headers.get('content-type');
      await r.arrayBuffer();
    } catch {
      status = -1;
    }
    this.fetched.push({ url, status, type });
    return status === 200 && type === 'image/jpeg';
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://x');
    let raw = '';
    for await (const c of req) raw += String(c);
    const body = Object.fromEntries(new URLSearchParams(raw));
    const auth = req.headers.authorization?.replace(/^Bearer /, '') ?? null;
    const token = auth ?? url.searchParams.get('access_token') ?? body.access_token ?? null;
    const path = url.pathname;
    const method = req.method!;
    this.calls.push({ method, path, token, body });
    const send = (status: number, b: unknown) => {
      if (res.writableEnded) return;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(b));
    };
    const badToken = () =>
      send(400, { error: { message: 'Error validating access token: Session has expired.', type: 'OAuthException', code: 190 } });

    const f = this.fails.find((x) => x.match.test(path) && (!x.method || x.method === method));
    if (f && !f.afterDoing) {
      if (f.times === undefined || --f.times <= 0) this.fails.splice(this.fails.indexOf(f), 1);
      return send(f.status, f.body);
    }
    // After doing the work, the reply is lost: answer with the failure instead.
    const lose = f?.afterDoing ? f : null;
    if (lose && (lose.times === undefined || --lose.times <= 0)) this.fails.splice(this.fails.indexOf(lose), 1);
    const reply = (status: number, b: unknown) => (lose ? send(lose.status, lose.body) : send(status, b));

    if (path === `${V}/oauth/access_token`) {
      const q = url.searchParams;
      if (q.get('client_id') !== process.env.META_APP_ID || q.get('client_secret') !== process.env.META_APP_SECRET)
        return send(400, { error: { message: 'Error validating client secret.', code: 1 } });
      if (q.get('grant_type') === 'fb_exchange_token')
        return send(200, { access_token: 'user-long-token-0123456789', token_type: 'bearer' });
      if (q.get('code') !== 'good-code') return send(400, { error: { message: 'Invalid verification code format.', code: 100 } });
      return send(200, { access_token: 'user-short-token-0123456789', token_type: 'bearer', expires_in: 5000 });
    }
    if (path === `${V}/debug_token`) {
      const input = url.searchParams.get('input_token')!;
      const isUser = input.startsWith('user-');
      const ok = isUser || this.valid.has(input);
      return send(200, {
        data: {
          app_id: process.env.META_APP_ID,
          is_valid: ok,
          expires_at: 0,
          scopes: this.scopes.get(input) ?? [
            'pages_show_list',
            'pages_read_engagement',
            'pages_manage_posts',
            'instagram_basic',
            'instagram_content_publish',
          ],
          user_id: isUser ? '5550001' : undefined,
        },
      });
    }
    if (path === `${V}/me` && method === 'GET') {
      if (token?.startsWith('user-')) return send(200, { id: '5550001', name: 'Sanjay Admin' });
      const page = this.pages.find((p) => token === this.pageToken(p.id));
      if (!page || !this.valid.has(token)) return badToken();
      return send(200, {
        id: page.id,
        name: page.name,
        ...(page.ig ? { instagram_business_account: { id: page.ig.id, username: page.ig.username } } : {}),
      });
    }
    if (path === `${V}/me/accounts`) {
      if (token !== 'user-long-token-0123456789') return badToken();
      return send(200, {
        data: this.pages.map((p) => ({
          id: p.id,
          name: p.name,
          access_token: this.pageToken(p.id),
          tasks: ['CREATE_CONTENT', 'MANAGE'],
          ...(p.ig ? { instagram_business_account: { id: p.ig.id, username: p.ig.username } } : {}),
        })),
      });
    }
    let m: RegExpExecArray | null;
    if ((m = /^\/v25\.0\/(\d+)\/subscribed_apps$/.exec(path)) && method === 'DELETE') return send(200, { success: true });
    if ((m = /^\/v25\.0\/(\d+)\/permissions$/.exec(path)) && method === 'DELETE') return send(200, { success: true });

    // Everything below publishes with a Page token.
    if (!token || !this.valid.has(token)) return badToken();

    if ((m = /^\/v25\.0\/(\d+)\/photos$/.exec(path)) && method === 'POST') {
      await this.beforePublish?.();
      if (!(await this.fetchImage(body.url))) return send(400, { error: { message: 'Missing or invalid image file', code: 324 } });
      const photoId = this.id();
      if (body.published === 'false') return reply(200, { id: photoId });
      const postId = `${m[1]}_${this.id()}`;
      const list = this.pagePosts.get(m[1]) ?? [];
      list.push({ id: postId, message: body.caption ?? '', photos: [photoId] });
      this.pagePosts.set(m[1], list);
      return reply(200, { id: photoId, post_id: postId });
    }
    if ((m = /^\/v25\.0\/(\d+)\/feed$/.exec(path)) && method === 'POST') {
      await this.beforePublish?.();
      const photos = Object.keys(body)
        .filter((k) => k.startsWith('attached_media'))
        .map((k) => (JSON.parse(body[k]) as { media_fbid: string }).media_fbid);
      const postId = `${m[1]}_${this.id()}`;
      const list = this.pagePosts.get(m[1]) ?? [];
      list.push({ id: postId, message: body.message ?? '', photos });
      this.pagePosts.set(m[1], list);
      return reply(200, { id: postId });
    }
    if ((m = /^\/v25\.0\/(\d+)\/published_posts$/.exec(path))) {
      return send(200, {
        data: [...(this.pagePosts.get(m[1]) ?? [])]
          .reverse()
          .map((p) => ({ id: p.id, message: p.message, created_time: new Date().toISOString() })),
      });
    }
    if ((m = /^\/v25\.0\/(\d+)\/content_publishing_limit$/.exec(path))) {
      return send(200, {
        data: [{ quota_usage: this.publishLimit.used, config: { quota_total: this.publishLimit.total, quota_duration: 86400 } }],
      });
    }
    if ((m = /^\/v25\.0\/(\d+)\/media$/.exec(path)) && method === 'POST') {
      if (body.media_type === 'CAROUSEL') {
        const id = this.id();
        this.containers.set(id, { ig: m[1], status: 'FINISHED', caption: body.caption, children: body.children.split(',') });
        return reply(200, { id });
      }
      if (!(await this.fetchImage(body.image_url)))
        return send(400, { error: { message: 'Only photo or video can be accepted as media type.', code: 9004 } });
      const id = this.id();
      this.containers.set(id, { ig: m[1], status: this.igPollsBeforeFinished ? 'IN_PROGRESS' : 'FINISHED', caption: body.caption });
      return reply(200, { id });
    }
    if ((m = /^\/v25\.0\/(\d+)\/media$/.exec(path)) && method === 'GET') {
      return send(200, { data: [...(this.igMedia.get(m[1]) ?? [])].reverse() });
    }
    if ((m = /^\/v25\.0\/(\d+)\/media_publish$/.exec(path)) && method === 'POST') {
      await this.beforePublish?.();
      const c = this.containers.get(body.creation_id);
      if (!c || c.status !== 'FINISHED') return send(400, { error: { message: 'Media ID is not available', code: 9007 } });
      c.status = 'PUBLISHED';
      const id = this.id();
      const list = this.igMedia.get(m[1]) ?? [];
      list.push({ id, caption: c.caption ?? '', timestamp: new Date().toISOString() });
      this.igMedia.set(m[1], list);
      return reply(200, { id });
    }
    if ((m = /^\/v25\.0\/(\d+(_\d+)?)$/.exec(path)) && method === 'GET') {
      const fields = url.searchParams.get('fields');
      const c = this.containers.get(m[1]);
      if (fields === 'status_code' && c) {
        if (c.status === 'IN_PROGRESS' && --this.igPollsBeforeFinished <= 0) c.status = 'FINISHED';
        return send(200, { status_code: c.status, id: m[1] });
      }
      if (fields === 'permalink_url') return send(200, { permalink_url: `https://www.facebook.com/${m[1]}`, id: m[1] });
      if (fields === 'permalink') return send(200, { permalink: `https://www.instagram.com/p/${m[1]}/`, id: m[1] });
    }
    send(404, { error: { message: `Unknown path ${method} ${path}`, code: 803 } });
  }
}

const jpeg = (w: number, h: number, color = '#3366aa') =>
  sharp({ create: { width: w, height: h, channels: 3, background: color } })
    .jpeg()
    .toBuffer();
const png = (w: number, h: number, color = '#aa6633') =>
  sharp({ create: { width: w, height: h, channels: 4, background: color } })
    .png()
    .toBuffer();

type Member = { membershipId: string; token: string };

describe('Scheduled social posts (M2)', () => {
  let t: TestApp;
  let db: PrismaService;
  let publisher: SocialPublisherService;
  const meta = new FakeMeta();
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  const m: Record<string, Member> = {};
  let projectId: string;
  let reraProjectId: string;
  /** Connected accounts: the Pune Page, its Instagram account, the Mumbai Page. */
  const acc: Record<'fb' | 'ig' | 'fb2', string> = { fb: '', ig: '', fb2: '' };
  const img: Record<string, string> = {};

  const get = (path: string, token: string) => t.http().get(`${api}${path}`).auth(token, bearer);
  const post = (path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const patch = (path: string, token: string, body: Record<string, unknown>) =>
    t.http().patch(`${api}${path}`).auth(token, bearer).send(body);
  const put = (path: string, token: string, body: Record<string, unknown>) => t.http().put(`${api}${path}`).auth(token, bearer).send(body);
  const upload = (token: string, buf: Buffer, name: string, fields: Record<string, string> = {}) => {
    let r = t.http().post(`${api}/media`).auth(token, bearer).attach('file', buf, name);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r;
  };

  async function member(name: string, role: string) {
    const email = `${name.toLowerCase()}@social.test`;
    const res = await post('/members', org.token, { email, fullName: name, roleKeys: [role] }).expect(201);
    await t
      .http()
      .post(`${api}/invitations/accept`)
      .send({ token: t.mail.tokenFor(email), password: PASSWORD })
      .expect(204);
    m[name] = { membershipId: res.body.data.id, token: await login(t, email, PASSWORD, 'social') };
  }
  const soon = (hours = 2) => new Date(Date.now() + hours * HOUR).toISOString();
  async function draft(body: Record<string, unknown> = {}, token = m.mgr.token) {
    const res = await post('/social/posts', token, {
      caption: `Homes in Pune ${++seq}`,
      mediaIds: [img.square],
      accountIds: [acc.fb, acc.ig],
      scheduledAt: soon(),
      ...body,
    }).expect(201);
    return res.body.data as {
      id: string;
      status: string;
      version: number;
      targets: { id: string; account: { id: string } }[];
      [k: string]: unknown;
    };
  }
  /** A post submitted by the manager and approved by the second manager. */
  async function scheduled(body: Record<string, unknown> = {}) {
    const p = await draft(body);
    await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(200);
    const r = await post(`/social/posts/${p.id}/approve`, m.mgr2.token).expect(200);
    expect(r.body.data.status).toBe('SCHEDULED');
    return r.body.data as typeof p & { scheduledAt: string };
  }
  const read = async (id: string) => (await get(`/social/posts/${id}`, org.token).expect(200)).body.data;
  const targetOf = (p: { targets: { id: string; account: { id: string }; status: string; [k: string]: unknown }[] }, accountId: string) =>
    p.targets.find((x) => x.account.id === accountId)!;
  /** Runs the publisher as if it were `ms` after the post's time. */
  const runAt = (scheduledAt: string, ms = 5_000) => publisher.drain(new Date(new Date(scheduledAt).getTime() + ms));
  const setTarget = (id: string, data: Record<string, unknown>) => ownerTx(t, (tx) => tx.socialPostTarget.update({ where: { id }, data }));
  const notices = (memberId: string, kind: string) => ownerTx(t, (tx) => tx.notification.findMany({ where: { memberId, kind } }));

  beforeAll(async () => {
    await meta.start();
    t = await createTestApp();
    await t.app.listen(PUBLIC_PORT, '127.0.0.1');
    await resetDatabase(t);
    db = t.app.get(PrismaService);
    publisher = t.app.get(SocialPublisherService);
    publisher.pollDelayMs = 0;
    org = await newOrg(t, 'social');
    other = await newOrg(t, 'social-other');
    const company = (await post('/companies', org.token, { name: 'Alpha Homes' }).expect(201)).body.data.id;
    projectId = (await post('/projects', org.token, { companyId: company, name: 'Alpha Heights', city: 'Pune' }).expect(201)).body.data.id;
    reraProjectId = (
      await post('/projects', org.token, { companyId: company, name: 'Alpha Greens', city: 'Pune', reraNumber: 'P52100012345' }).expect(201)
    ).body.data.id;
    await member('mgr', 'marketing_manager');
    await member('mgr2', 'marketing_manager');
    await member('exec', 'marketing_executive');
    await member('admin', 'org_admin');
    await member('sales', 'sales_executive');
    for (const p of meta.pages) meta.valid.add(meta.pageToken(p.id));
  });
  beforeEach(async () => {
    meta.reset();
    await resetRateLimits();
    // Each test publishes only its own posts: whatever earlier tests left queued is taken off.
    await ownerTx(t, (tx) =>
      tx.socialPostTarget.updateMany({
        where: { status: { in: ['QUEUED', 'PUBLISHING'] } },
        data: { status: 'CANCELLED', leaseToken: null, leaseUntil: null },
      }),
    );
  });
  afterAll(async () => {
    await t.close();
    await meta.stop();
  });

  // ─── Connecting accounts ───────────────────────────────────────────────────

  describe('connecting accounts', () => {
    it('shows how the server is set up, without any secret', async () => {
      const r = await get('/social/accounts', org.token).expect(200);
      expect(r.body.setup).toMatchObject({
        provider: 'graph',
        connected: true,
        facebookLogin: true,
        secretsConfigured: true,
        publicUrl: { set: true },
      });
      expect(r.body.setup.redirectUri).toMatch(/\/social\/accounts\/facebook$/);
      expect(JSON.stringify(r.body)).not.toContain(process.env.META_APP_SECRET!);
    });

    it('starts Facebook Login with a one-time state and the publishing permissions', async () => {
      const r = await post('/social/accounts/facebook/start', m.mgr.token).expect(200);
      const u = new URL(r.body.data.url);
      expect(u.origin).toBe('https://www.facebook.com');
      expect(u.pathname).toBe('/v25.0/dialog/oauth');
      expect(u.searchParams.get('client_id')).toBe(process.env.META_APP_ID);
      expect(u.searchParams.get('scope')).toContain('instagram_content_publish');
      expect(u.searchParams.get('scope')).toContain('pages_manage_posts');
      expect(u.searchParams.get('state')!.length).toBeGreaterThan(20);
      expect(r.body.data.url).not.toContain(process.env.META_APP_SECRET!);
    });

    it('exchanges the code on the server, lists the granted Pages and Instagram accounts, and connects the chosen ones', async () => {
      const state = new URL((await post('/social/accounts/facebook/start', m.mgr.token).expect(200)).body.data.url).searchParams.get(
        'state',
      )!;
      const cb = await post('/social/accounts/facebook/callback', m.mgr.token, { code: 'good-code', state }).expect(200);
      expect(cb.body.data.pages).toEqual([
        {
          id: '1110001',
          name: 'Alpha Homes Pune',
          alreadyConnected: false,
          instagram: { id: '17841400000001', username: 'alphahomes', name: null, alreadyConnected: false },
        },
        { id: '1110002', name: 'Alpha Homes Mumbai', alreadyConnected: false, instagram: null },
      ]);
      expect(cb.body.data.missingPermissions).toEqual([]);
      expect(JSON.stringify(cb.body)).not.toContain('page-token');
      // The code was exchanged with the app secret on the server, then for a long-lived token.
      expect(meta.calls.filter((c) => c.path === `${V}/oauth/access_token`)).toHaveLength(2);

      const conn = await post('/social/accounts/connect', m.mgr.token, {
        selectionId: cb.body.data.selectionId,
        accounts: [
          { platform: 'FACEBOOK_PAGE', externalId: '1110001' },
          { platform: 'INSTAGRAM', externalId: '17841400000001' },
          { platform: 'FACEBOOK_PAGE', externalId: '1110002' },
        ],
      }).expect(201);
      expect(conn.body.data).toHaveLength(3);
      for (const a of conn.body.data) {
        expect(a).toMatchObject({ status: 'CONNECTED', connectMethod: 'FACEBOOK_LOGIN', hasToken: true });
        expect(a).not.toHaveProperty('tokenCiphertext');
      }
      const byExt = (x: string) => conn.body.data.find((a: { externalId: string }) => a.externalId === x).id as string;
      acc.fb = byExt('1110001');
      acc.ig = byExt('17841400000001');
      acc.fb2 = byExt('1110002');
      const ig = conn.body.data.find((a: { platform: string }) => a.platform === 'INSTAGRAM');
      expect(ig).toMatchObject({ username: 'alphahomes', pageExternalId: '1110001' });
      // Tokens are stored sealed and bound to their row.
      const rows = await ownerTx(t, (tx) => tx.socialAccount.findMany({ where: { organizationId: org.org.id } }));
      for (const r of rows) {
        expect(r.tokenCiphertext).toMatch(/^v1:/);
        expect(r.tokenCiphertext).not.toContain('page-token');
      }
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findMany({ where: { organizationId: org.org.id, action: 'social_account.connected' } }),
      );
      expect(audit).toHaveLength(3);
      expect(JSON.stringify(audit)).not.toContain('page-token');
    });

    it('uses a selection once, only for the member who signed in', async () => {
      const state = new URL((await post('/social/accounts/facebook/start', m.mgr.token).expect(200)).body.data.url).searchParams.get(
        'state',
      )!;
      const cb = await post('/social/accounts/facebook/callback', m.mgr.token, { code: 'good-code', state }).expect(200);
      expect(cb.body.data.pages[0]).toMatchObject({ alreadyConnected: true, instagram: { alreadyConnected: true } });
      const r = await post('/social/accounts/connect', org.token, {
        selectionId: cb.body.data.selectionId,
        accounts: [{ platform: 'FACEBOOK_PAGE', externalId: '1110001' }],
      }).expect(422);
      expect(r.body.code).toBe('SELECTION_EXPIRED');
      await post('/social/accounts/connect', m.mgr.token, {
        selectionId: cb.body.data.selectionId,
        accounts: [{ platform: 'FACEBOOK_PAGE', externalId: '9999' }],
      }).expect(422);
    });

    it('refuses a state that was used, made up or started by someone else', async () => {
      const state = new URL((await post('/social/accounts/facebook/start', m.mgr.token).expect(200)).body.data.url).searchParams.get(
        'state',
      )!;
      const r1 = await post('/social/accounts/facebook/callback', org.token, { code: 'good-code', state }).expect(422);
      expect(r1.body.code).toBe('LOGIN_STATE_INVALID');
      // Spent by that try: even the right member cannot use it now.
      await post('/social/accounts/facebook/callback', m.mgr.token, { code: 'good-code', state }).expect(422);
      await post('/social/accounts/facebook/callback', m.mgr.token, { code: 'good-code', state: 'made-up-state-value' }).expect(422);
    });

    it('reports a code Meta refuses', async () => {
      const state = new URL((await post('/social/accounts/facebook/start', m.mgr.token).expect(200)).body.data.url).searchParams.get(
        'state',
      )!;
      const r = await post('/social/accounts/facebook/callback', m.mgr.token, { code: 'bad-code', state }).expect(422);
      expect(r.body.code).toBe('META_REFUSED');
    });

    it('connects a pasted Page token (for testing) and refuses one Meta does not accept', async () => {
      const r = await post('/social/accounts/connect', other.token, {
        pageToken: meta.pageToken('1110001'),
        includeInstagram: true,
      }).expect(201);
      expect(r.body.data.map((a: { platform: string; connectMethod: string }) => `${a.platform}:${a.connectMethod}`).sort()).toEqual([
        'FACEBOOK_PAGE:PASTED_TOKEN',
        'INSTAGRAM:PASTED_TOKEN',
      ]);
      const bad = await post('/social/accounts/connect', other.token, { pageToken: 'expired-token-0123456789abc' }).expect(422);
      expect(bad.body.code).toBe('META_REFUSED');
      const noIg = await post('/social/accounts/connect', other.token, {
        pageToken: meta.pageToken('1110002'),
        includeInstagram: true,
      }).expect(422);
      expect(noIg.body.code).toBe('NO_INSTAGRAM');
    });

    it('limits an account to projects and people', async () => {
      const r = await put(`/social/accounts/${acc.fb2}/projects`, m.mgr.token, {
        projectIds: [reraProjectId],
        posterIds: [m.mgr2.membershipId],
      }).expect(200);
      expect(r.body.data.projects).toEqual([{ id: reraProjectId, name: 'Alpha Greens' }]);
      expect(r.body.data.posters).toEqual([{ id: m.mgr2.membershipId, fullName: 'mgr2' }]);
      await put(`/social/accounts/${acc.fb2}/projects`, m.mgr.token, { projectIds: [uuidv7()], posterIds: [] }).expect(422);
    });
  });

  // ─── Media library ─────────────────────────────────────────────────────────

  describe('media library', () => {
    it('stores an image with a JPEG copy, its size and tags', async () => {
      const r = await upload(m.mgr.token, await png(1080, 1080), 'square.png', {
        projectId,
        category: 'elevation',
        rightsOwner: 'Alpha Homes',
        licence: 'Own photo',
      }).expect(201);
      expect(r.body.data).toMatchObject({
        contentType: 'image/png',
        width: 1080,
        height: 1080,
        category: 'elevation',
        rightsOwner: 'Alpha Homes',
        project: { id: projectId, name: 'Alpha Heights' },
        virusScan: { status: 'NOT_SCANNED' },
      });
      img.square = r.body.data.id;
      const file = await get(`/media/${img.square}/file`, m.mgr.token).expect(200);
      expect(file.headers['content-type']).toBe('image/jpeg');
      expect((await sharp(file.body as Buffer).metadata()).format).toBe('jpeg');
      const original = await get(`/media/${img.square}/file?variant=original`, m.mgr.token).expect(200);
      expect(original.headers['content-type']).toBe('image/png');
      img.portrait = (await upload(m.mgr.token, await jpeg(1080, 1350), 'portrait.jpg').expect(201)).body.data.id;
      img.second = (await upload(m.mgr.token, await jpeg(1080, 1080, '#22aa22'), 'green.jpg').expect(201)).body.data.id;
      img.tall = (await upload(m.mgr.token, await jpeg(1080, 1920, '#aa2222'), 'story.jpg').expect(201)).body.data.id;
      const audit = await ownerTx(t, (tx) => tx.auditLog.count({ where: { organizationId: org.org.id, action: 'media.uploaded' } }));
      expect(audit).toBe(4);
    });

    it('warns of a duplicate instead of storing it twice', async () => {
      const buf = await jpeg(1080, 1350);
      const r = await upload(m.mgr.token, buf, 'again.jpg').expect(409);
      expect(r.body).toMatchObject({ code: 'DUPLICATE_MEDIA', mediaId: img.portrait });
    });

    it('takes only images, within the size limit', async () => {
      expect((await upload(m.mgr.token, Buffer.from('%PDF-1.4 hello'), 'a.pdf').expect(422)).body.code).toBe('FILE_TYPE_NOT_ALLOWED');
      expect((await upload(m.mgr.token, Buffer.from('just text'), 'a.jpg').expect(422)).body.code).toBe('FILE_TYPE_NOT_ALLOWED');
      const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
      expect((await upload(m.mgr.token, broken, 'broken.jpg').expect(422)).body.code).toBe('IMAGE_UNREADABLE');
      const big = Buffer.concat([await jpeg(10, 10), Buffer.alloc(5 * 1024 * 1024 + 10)]);
      expect((await upload(m.mgr.token, big, 'big.jpg').expect(422)).body.code).toBe('FILE_TOO_LARGE');
    });

    it('lists, filters, tags and archives', async () => {
      const list = await get(`/media?projectId=${projectId}`, m.exec.token).expect(200);
      expect(list.body.data.map((x: { id: string }) => x.id)).toEqual([img.square]);
      const r = await patch(`/media/${img.tall}`, m.mgr.token, {
        category: 'story',
        consentNote: 'Model release on file',
        archived: true,
      }).expect(200);
      expect(r.body.data).toMatchObject({ category: 'story', archived: true });
      expect((await get('/media', m.mgr.token).expect(200)).body.data.map((x: { id: string }) => x.id)).not.toContain(img.tall);
      expect((await get('/media?archived=yes', m.mgr.token).expect(200)).body.data.map((x: { id: string }) => x.id)).toContain(img.tall);
      await patch(`/media/${img.tall}`, m.mgr.token, { archived: false }).expect(200);
    });

    it('serves the JPEG copy through a signed link without signing in, and nothing else', async () => {
      const ms = t.app.get(MediaService);
      const url = ms.signedUrl(org.org.id, img.square)!;
      expect(url.startsWith(`${process.env.PUBLIC_API_URL}/api/v1/media/signed/`)).toBe(true);
      const path = url.replace(process.env.PUBLIC_API_URL!, '');
      const ok = await t.http().get(path).expect(200);
      expect(ok.headers['content-type']).toBe('image/jpeg');
      // Expired.
      const token = ms.links.sign(org.org.id, img.square, new Date(Date.now() - 1000));
      await t.http().get(`${api}/media/signed/${token}`).expect(404);
      // Tampered: another file of the same organization with the old signature.
      const [body, sig] = path.split('/').pop()!.split('.');
      const swapped = Buffer.from(Buffer.from(body, 'base64url').toString().replace(img.square, img.second)).toString('base64url');
      await t.http().get(`${api}/media/signed/${swapped}.${sig}`).expect(404);
      // A real signature for a file of another organization finds nothing.
      await t
        .http()
        .get(`${api}/media/signed/${ms.links.sign(other.org.id, img.square, new Date(Date.now() + 60_000))}`)
        .expect(404);
      await t.http().get(`${api}/media/signed/not-a-token`).expect(404);
    });
  });

  // ─── Posts, checks and approval ────────────────────────────────────────────

  describe('preparing and approving posts', () => {
    it('makes a draft with its checks and what the member may do next', async () => {
      const p = await draft({ hashtags: ['#Pune', 'Homes', 'pune'], campaignId: null });
      expect(p).toMatchObject({ status: 'DRAFT', hashtags: ['Pune', 'Homes'], needsApproval: true, offerDetected: false, checks: [] });
      expect(p.targets.map((x) => (x as unknown as { status: string }).status)).toEqual(['WAITING', 'WAITING']);
      expect(p.allowed).toMatchObject({ edit: true, submit: true, approve: false });
    });

    it('stores the moment in UTC and keeps it when the organization changes timezone', async () => {
      const p = await draft({ scheduledAt: '2030-01-15T19:00:00+05:30' });
      expect(p.scheduledAt).toBe('2030-01-15T13:30:00.000Z');
      await t.http().patch(`${api}/organization`).auth(org.token, bearer).send({ timezone: 'Asia/Dubai' }).expect(200);
      expect((await read(p.id)).scheduledAt).toBe('2030-01-15T13:30:00.000Z');
      await t.http().patch(`${api}/organization`).auth(org.token, bearer).send({ timezone: 'Asia/Kolkata' }).expect(200);
    });

    it('refuses to submit a post that fails its checks, and says why', async () => {
      const p = await draft({ projectId: reraProjectId, mediaIds: [img.tall], accountIds: [acc.ig] });
      expect((p.checks as { code: string }[]).map((c) => c.code).sort()).toEqual(['IMAGE_RATIO', 'RERA_MISSING']);
      const r = await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(422);
      expect(r.body.code).toBe('CHECKS_FAILED');
      expect(r.body.errors.map((e: { code: string }) => e.code).sort()).toEqual(['IMAGE_RATIO', 'RERA_MISSING']);
      const fixed = await patch(`/social/posts/${p.id}`, m.mgr.token, {
        caption: 'Alpha Greens. RERA P52100012345',
        mediaIds: [img.portrait],
      }).expect(200);
      expect(fixed.body.data.checks).toEqual([]);
      await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(200);
    });

    it('applies the organization’s compliance rules', async () => {
      await put('/compliance-rules', m.mgr.token, { items: [{ kind: 'BANNED_WORDS', value: 'guaranteed returns' }] }).expect(200);
      const p = await draft({ caption: 'Guaranteed returns on every home' });
      expect((p.checks as { code: string }[]).map((c) => c.code)).toContain('BANNED_WORDS');
      await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(422);
      await put('/compliance-rules', m.mgr.token, { items: [] }).expect(200);
      const rules = (await get('/compliance-rules', m.mgr.token).expect(200)).body.data;
      expect(rules.every((r: { active: boolean }) => !r.active)).toBe(true);
    });

    it('needs a second person: the author and the submitter cannot approve, in the API or the database', async () => {
      const p = await draft();
      const sub = await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(200);
      expect(sub.body.data.status).toBe('WAITING_APPROVAL');
      expect(sub.body.data.targets.every((x: { status: string }) => x.status === 'WAITING')).toBe(true);
      expect((await notices(m.mgr2.membershipId, 'social.post_waiting_approval')).some((n) => n.entityId === p.id)).toBe(true);
      expect((await notices(m.mgr.membershipId, 'social.post_waiting_approval')).some((n) => n.entityId === p.id)).toBe(false);
      await post(`/social/posts/${p.id}/approve`, m.mgr.token).expect(403);
      // The database refuses it too, whatever the application does.
      await expect(
        ownerTx(t, (tx) => tx.socialPost.update({ where: { id: p.id }, data: { decidedById: m.mgr.membershipId, decidedAt: new Date() } })),
      ).rejects.toThrow(/social_posts_decider_not_author/);
      await expect(ownerTx(t, (tx) => tx.socialPost.update({ where: { id: p.id }, data: { status: 'SCHEDULED' } }))).rejects.toThrow(
        /social_posts_approved_before_publishing/,
      );
      const ok = await post(`/social/posts/${p.id}/approve`, m.mgr2.token, { note: 'Looks good' }).expect(200);
      expect(ok.body.data).toMatchObject({ status: 'SCHEDULED', decidedBy: { id: m.mgr2.membershipId }, decisionNote: 'Looks good' });
      expect(ok.body.data.targets.map((x: { status: string }) => x.status)).toEqual(['QUEUED', 'QUEUED']);
      expect((await notices(m.mgr.membershipId, 'social.post_approved')).some((n) => n.entityId === p.id)).toBe(true);
    });

    it('lists posts waiting for my decision, never my own', async () => {
      const p = await draft();
      await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(200);
      const mine = (await get('/social/posts?waitingForMe=true&limit=200', m.mgr.token).expect(200)).body.data.map(
        (x: { id: string }) => x.id,
      );
      const theirs = (await get('/social/posts?waitingForMe=true&limit=200', m.mgr2.token).expect(200)).body.data.map(
        (x: { id: string }) => x.id,
      );
      expect(mine).not.toContain(p.id);
      expect(theirs).toContain(p.id);
      await post(`/social/posts/${p.id}/cancel`, m.mgr.token).expect(200);
    });

    it('always needs approval for a price or offer, even when approval is switched off', async () => {
      await put('/social/settings', m.mgr.token, { postApproval: 'PRICE_ONLY', latePublishMinutes: 120, publishMaxAttempts: 6 }).expect(
        200,
      );
      try {
        const plain = await draft({ caption: 'Happy Diwali from Alpha Homes' });
        expect(plain.needsApproval).toBe(false);
        const s1 = await post(`/social/posts/${plain.id}/submit`, m.mgr.token).expect(200);
        expect(s1.body.data.status).toBe('SCHEDULED');
        expect(s1.body.data.decidedBy).toBeNull();

        const offer = await draft({ caption: 'Diwali offer: 2 BHK from ₹65 lakh' });
        expect(offer).toMatchObject({ needsApproval: true, offerDetected: true });
        expect((await post(`/social/posts/${offer.id}/submit`, m.mgr.token).expect(200)).body.data.status).toBe('WAITING_APPROVAL');
        // The database will not let an offer skip approval.
        await expect(ownerTx(t, (tx) => tx.socialPost.update({ where: { id: offer.id }, data: { needsApproval: false } }))).rejects.toThrow(
          /social_posts_offer_needs_approval/,
        );
        // An offer added to an approved plain post sends it back for approval.
        const edited = await patch(`/social/posts/${plain.id}`, m.mgr.token, { caption: 'Happy Diwali! Flat 10% discount' }).expect(200);
        expect(edited.body.data).toMatchObject({ status: 'WAITING_APPROVAL', offerDetected: true, needsApproval: true });
      } finally {
        await put('/social/settings', m.mgr.token, { postApproval: 'ALWAYS', latePublishMinutes: 120, publishMaxAttempts: 6 }).expect(200);
      }
    });

    it('sends an approved post back for approval when anything that goes out changes', async () => {
      const p = await scheduled();
      const r = await patch(`/social/posts/${p.id}`, m.mgr.token, { scheduledAt: soon(3) }).expect(200);
      expect(r.body.data).toMatchObject({ status: 'WAITING_APPROVAL', decidedBy: null, submittedBy: { id: m.mgr.membershipId } });
      expect(r.body.data.targets.every((x: { status: string }) => x.status === 'WAITING')).toBe(true);
      // Whoever changed it can no longer approve it, even if someone else wrote it.
      const q = await scheduled();
      const byOther = await patch(`/social/posts/${q.id}`, m.mgr2.token, { caption: 'Changed by the approver' }).expect(200);
      expect(byOther.body.data.status).toBe('WAITING_APPROVAL');
      await post(`/social/posts/${q.id}/approve`, m.mgr2.token).expect(403);
      await post(`/social/posts/${q.id}/approve`, m.admin.token).expect(200);
      // A change that does not go out (the campaign) keeps the approval.
      const s = await scheduled();
      const camp = await patch(`/social/posts/${s.id}`, m.mgr.token, { festivalId: null }).expect(200);
      expect(camp.body.data.status).toBe('SCHEDULED');
    });

    it('sends back with a reason, and the author can fix and submit again', async () => {
      const p = await draft();
      await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(200);
      await post(`/social/posts/${p.id}/send-back`, m.mgr2.token, { reason: 'x' }).expect(400);
      const r = await post(`/social/posts/${p.id}/send-back`, m.mgr2.token, { reason: 'Use the new elevation photo' }).expect(200);
      expect(r.body.data).toMatchObject({ status: 'DRAFT', decisionNote: 'Use the new elevation photo' });
      expect((await notices(m.mgr.membershipId, 'social.post_sent_back')).some((n) => n.entityId === p.id)).toBe(true);
      expect((await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(200)).body.data.status).toBe('WAITING_APPROVAL');
    });

    it('keeps optimistic locking on edits', async () => {
      const p = await draft();
      await t
        .http()
        .patch(`${api}/social/posts/${p.id}`)
        .auth(m.mgr.token, bearer)
        .set('If-Match', String(p.version))
        .send({ caption: 'One' })
        .expect(200);
      await t
        .http()
        .patch(`${api}/social/posts/${p.id}`)
        .auth(m.mgr.token, bearer)
        .set('If-Match', String(p.version))
        .send({ caption: 'Two' })
        .expect(412);
    });

    it('lets a Marketing Executive prepare and submit only their own posts, never approve', async () => {
      const mine = await draft({}, m.exec.token);
      const theirs = await draft();
      await patch(`/social/posts/${theirs.id}`, m.exec.token, { caption: 'Not mine' }).expect(403);
      await post(`/social/posts/${theirs.id}/cancel`, m.exec.token).expect(403);
      await post(`/social/posts/${mine.id}/submit`, m.exec.token).expect(200);
      await post(`/social/posts/${mine.id}/approve`, m.exec.token).expect(403);
      await post(`/social/posts/${mine.id}/approve`, m.mgr.token).expect(200);
    });

    it('keeps accounts to their projects and people', async () => {
      const r = await post('/social/posts', m.mgr.token, {
        caption: 'Heights',
        mediaIds: [img.square],
        accountIds: [acc.fb2],
        scheduledAt: soon(),
        projectId,
      }).expect(403);
      expect(JSON.stringify(r.body)).toMatch(/not one of the people/);
      const r2 = await post('/social/posts', m.mgr2.token, {
        caption: 'Heights',
        mediaIds: [img.square],
        accountIds: [acc.fb2],
        scheduledAt: soon(),
        projectId,
      }).expect(422);
      expect(r2.body.code).toBe('ACCOUNT_NOT_FOR_PROJECT');
      await post('/social/posts', m.mgr2.token, {
        caption: 'Greens. RERA P52100012345',
        mediaIds: [img.square],
        accountIds: [acc.fb2],
        scheduledAt: soon(),
        projectId: reraProjectId,
      }).expect(201);
    });

    it('refuses a time in the past', async () => {
      const p = await draft({ scheduledAt: new Date(Date.now() - 10 * 60_000).toISOString() });
      expect((await post(`/social/posts/${p.id}/submit`, m.mgr.token).expect(422)).body.code).toBe('SCHEDULE_IN_PAST');
    });

    it('cancels what has not gone out', async () => {
      const p = await scheduled();
      const r = await post(`/social/posts/${p.id}/cancel`, m.mgr.token).expect(200);
      expect(r.body.data.status).toBe('CANCELLED');
      expect(r.body.data.targets.every((x: { status: string }) => x.status === 'CANCELLED')).toBe(true);
      await runAt(p.scheduledAt);
      expect(meta.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
      await post(`/social/posts/${p.id}/cancel`, m.mgr.token).expect(422);
    });

    it('shows posts in a date range for the calendar', async () => {
      const p = await draft({ scheduledAt: '2031-03-10T04:30:00Z' });
      const inRange = await get('/social/posts?from=2031-03-01T00:00:00Z&to=2031-04-01T00:00:00Z', m.exec.token).expect(200);
      expect(inRange.body.data.map((x: { id: string }) => x.id)).toEqual([p.id]);
      expect((await get('/social/posts?from=2031-04-01T00:00:00Z&to=2031-05-01T00:00:00Z', m.exec.token).expect(200)).body.data).toEqual(
        [],
      );
    });
  });

  // ─── Publishing ────────────────────────────────────────────────────────────

  describe('publishing', () => {
    it('publishes one post to several accounts, each with its own result and link', async () => {
      const p = await scheduled({ accountIds: [acc.fb, acc.ig] });
      expect(await runAt(p.scheduledAt, -60_000)).toMatchObject({ published: 0 }); // not due yet
      const r = await runAt(p.scheduledAt);
      expect(r.published).toBe(2);
      const after = await read(p.id);
      expect(after.status).toBe('PUBLISHED');
      const fb = targetOf(after, acc.fb);
      const ig = targetOf(after, acc.ig);
      expect(fb).toMatchObject({ status: 'PUBLISHED', attempts: 1, lastError: null });
      expect(fb.permalink).toMatch(/^https:\/\/www\.facebook\.com\/1110001_/);
      expect(ig.permalink).toMatch(/^https:\/\/www\.instagram\.com\/p\//);
      // Meta fetched the JPEG copy through a signed link.
      expect(meta.fetched.length).toBe(2);
      expect(meta.fetched.every((f) => f.status === 200 && f.type === 'image/jpeg' && f.url.includes('/api/v1/media/signed/'))).toBe(true);
      // Instagram: the limit was read from Meta, the container checked, then published.
      expect(meta.count('GET', /content_publishing_limit$/)).toBe(1);
      expect(meta.count('POST', /\/17841400000001\/media_publish$/)).toBe(1);
      expect((await notices(m.mgr.membershipId, 'social.post_published')).some((n) => n.entityId === p.id)).toBe(true);
      const ev = await ownerTx(t, (tx) => tx.domainEvent.findMany({ where: { entityId: p.id, type: 'social_post.published' } }));
      expect(ev).toHaveLength(1);
      // Nothing more on the next run.
      await runAt(p.scheduledAt, 120_000);
      expect(meta.count('POST', /photos$|media_publish$/)).toBe(2);
    });

    it('publishes carousels: Facebook as one post with several photos, Instagram as a carousel container', async () => {
      const p = await scheduled({ mediaIds: [img.square, img.second], accountIds: [acc.fb, acc.ig] });
      await runAt(p.scheduledAt);
      expect((await read(p.id)).status).toBe('PUBLISHED');
      const fbPost = meta.pagePosts.get('1110001')!.at(-1)!;
      expect(fbPost.photos).toHaveLength(2);
      expect(
        meta.calls.filter((c) => c.method === 'POST' && /1110001\/photos$/.test(c.path)).every((c) => c.body.published === 'false'),
      ).toBe(true);
      const carousel = meta.calls.find((c) => c.method === 'POST' && c.body.media_type === 'CAROUSEL')!;
      expect(carousel.body.children.split(',')).toHaveLength(2);
      expect(meta.calls.filter((c) => c.body.is_carousel_item === 'true')).toHaveLength(2);
    });

    it('sends each platform its caption with the hashtags', async () => {
      const p = await scheduled({ caption: 'For Facebook', captionInstagram: 'For Instagram', hashtags: ['Pune'] });
      await runAt(p.scheduledAt);
      expect(meta.calls.find((c) => /1110001\/photos$/.test(c.path))!.body.caption).toBe('For Facebook\n\n#Pune');
      expect(meta.calls.find((c) => /17841400000001\/media$/.test(c.path))!.body.caption).toBe('For Instagram\n\n#Pune');
    });

    it('retries a Meta outage with growing waits, then fails and tells the author', async () => {
      await put('/social/settings', m.mgr.token, { postApproval: 'ALWAYS', latePublishMinutes: 120, publishMaxAttempts: 3 }).expect(200);
      try {
        const p = await scheduled({ accountIds: [acc.fb] });
        const fbt = targetOf(p as never, acc.fb).id;
        meta.fails.push({
          match: /photos$/,
          status: 503,
          body: { error: { message: 'Service temporarily unavailable', code: 2 } },
          times: 10,
        });
        const t0 = new Date(p.scheduledAt).getTime() + 1000;
        expect((await publisher.drain(new Date(t0))).retry).toBe(1);
        let row = await ownerTx(t, (tx) => tx.socialPostTarget.findUniqueOrThrow({ where: { id: fbt } }));
        expect(row).toMatchObject({ status: 'QUEUED', attempts: 1 });
        expect(row.lastError).toMatch(/Service temporarily unavailable/);
        expect(row.nextAttemptAt!.getTime()).toBe(t0 + 60_000);
        expect((await read(p.id)).status).toBe('PUBLISHING');
        // Not due before its wait.
        expect((await publisher.drain(new Date(t0 + 30_000))).retry).toBe(0);
        await publisher.drain(new Date(t0 + 61_000));
        row = await ownerTx(t, (tx) => tx.socialPostTarget.findUniqueOrThrow({ where: { id: fbt } }));
        expect(row).toMatchObject({ status: 'QUEUED', attempts: 2 });
        expect(row.nextAttemptAt!.getTime()).toBe(t0 + 61_000 + 2 * 60_000);
        await publisher.drain(new Date(t0 + 61_000 + 2 * 60_000 + 1000));
        row = await ownerTx(t, (tx) => tx.socialPostTarget.findUniqueOrThrow({ where: { id: fbt } }));
        expect(row).toMatchObject({ status: 'FAILED', attempts: 3 });
        const after = await read(p.id);
        expect(after.status).toBe('FAILED');
        expect(targetOf(after, acc.fb).allowed).toEqual({ retry: true, markPublished: true });
        expect((await notices(m.mgr.membershipId, 'social.post_failed')).some((n) => n.entityId === p.id)).toBe(true);
        // Before each retry the publisher asked Meta whether the post was already there.
        expect(meta.count('GET', /1110001\/published_posts$/)).toBe(2);

        // Try again: the person asks for it, and it goes.
        meta.fails = [];
        await post(`/social/targets/${fbt}/retry`, m.mgr.token).expect(200);
        await publisher.drain(new Date(Date.now() + 1000));
        expect((await read(p.id)).status).toBe('PUBLISHED');
      } finally {
        await put('/social/settings', m.mgr.token, { postApproval: 'ALWAYS', latePublishMinutes: 120, publishMaxAttempts: 6 }).expect(200);
      }
    });

    it('makes no second Facebook post when Meta made it but the reply was lost', async () => {
      const p = await scheduled({ accountIds: [acc.fb] });
      meta.fails.push({
        match: /1110001\/photos$/,
        status: 500,
        body: { error: { message: 'An unexpected error has occurred.', code: 1 } },
        afterDoing: true,
      });
      const before = meta.pagePosts.get('1110001')?.length ?? 0;
      await runAt(p.scheduledAt);
      expect(meta.pagePosts.get('1110001')!.length).toBe(before + 1);
      expect(targetOf(await read(p.id), acc.fb).status).toBe('QUEUED');
      await runAt(p.scheduledAt, 5 * 60_000);
      const after = await read(p.id);
      expect(after.status).toBe('PUBLISHED');
      // Found on the Page and adopted: still exactly one post.
      expect(meta.pagePosts.get('1110001')!.length).toBe(before + 1);
      expect(targetOf(after, acc.fb).metaPostId).toBe(meta.pagePosts.get('1110001')!.at(-1)!.id);
    });

    it('makes no second Instagram post when the publish reply was lost', async () => {
      const p = await scheduled({ accountIds: [acc.ig] });
      meta.fails.push({ match: /media_publish$/, status: 500, body: { error: { message: 'Fatal', code: 1 } }, afterDoing: true });
      const before = meta.igMedia.get('17841400000001')?.length ?? 0;
      await runAt(p.scheduledAt);
      await runAt(p.scheduledAt, 5 * 60_000);
      const after = await read(p.id);
      expect(targetOf(after, acc.ig).lastError).toBeNull();
      expect(after.status).toBe('PUBLISHED');
      expect(meta.igMedia.get('17841400000001')!.length).toBe(before + 1);
      expect(meta.count('POST', /media_publish$/)).toBe(1);
      expect(meta.count('POST', /17841400000001\/media$/)).toBe(1); // the container was saved and reused
    });

    it('picks up a publish whose process stopped, reusing what it saved, without counting a new try', async () => {
      const p = await scheduled({ accountIds: [acc.ig] });
      const igt = targetOf(p as never, acc.ig).id;
      // A first process claimed it, made the container and stopped before publishing.
      const container = '777000111';
      meta.containers.set(container, { ig: '17841400000001', status: 'FINISHED', caption: p.caption as string });
      await setTarget(igt, {
        status: 'PUBLISHING',
        attempts: 1,
        leaseToken: uuidv7(),
        leaseUntil: new Date(new Date(p.scheduledAt).getTime() + 1000),
        attemptStartedAt: new Date(p.scheduledAt),
        metaContainerId: container,
      });
      await runAt(p.scheduledAt, 2 * 60_000);
      const row = await ownerTx(t, (tx) => tx.socialPostTarget.findUniqueOrThrow({ where: { id: igt } }));
      expect(row).toMatchObject({ status: 'PUBLISHED', attempts: 1 });
      expect(meta.count('POST', /17841400000001\/media$/)).toBe(0);
      expect(meta.calls.find((c) => /media_publish$/.test(c.path))!.body.creation_id).toBe(container);
    });

    it('does not let a process whose lease was taken over save anything', async () => {
      const p = await scheduled({ accountIds: [acc.fb] });
      const fbt = targetOf(p as never, acc.fb).id;
      meta.beforePublish = async () => {
        meta.beforePublish = undefined;
        // Another process took the target over while Meta was answering.
        await setTarget(fbt, { leaseToken: uuidv7() });
      };
      const r = await runAt(p.scheduledAt);
      expect(r.lost).toBe(1);
      const row = await ownerTx(t, (tx) => tx.socialPostTarget.findUniqueOrThrow({ where: { id: fbt } }));
      expect(row.status).toBe('PUBLISHING');
      expect(row.metaPostId).toBeNull();
    });

    it('renews the lease at every saved step', async () => {
      const p = await scheduled({ mediaIds: [img.square, img.second], accountIds: [acc.fb] });
      const fbt = targetOf(p as never, acc.fb).id;
      const leases: (Date | null)[] = [];
      meta.beforePublish = async () => {
        leases.push((await ownerTx(t, (tx) => tx.socialPostTarget.findUniqueOrThrow({ where: { id: fbt } }))).leaseUntil);
      };
      const at = new Date(new Date(p.scheduledAt).getTime() + 1000);
      await publisher.drain(at);
      // Claimed with a lease from the run's clock; each saved photo pushed it on from the real clock.
      expect(leases[0]!.getTime()).toBe(at.getTime() + 3 * 60_000);
      expect(leases[1]!.getTime()).not.toBe(leases[0]!.getTime());
    });

    it('waits for Instagram to finish processing, and respects its publishing limit read from Meta', async () => {
      const p = await scheduled({ accountIds: [acc.ig] });
      meta.igPollsBeforeFinished = 2;
      await runAt(p.scheduledAt);
      expect((await read(p.id)).status).toBe('PUBLISHED');
      expect(meta.count('GET', /^\/v25\.0\/\d+$/)).toBeGreaterThanOrEqual(2);

      const q = await scheduled({ accountIds: [acc.ig] });
      meta.publishLimit = { used: 50, total: 50 };
      const r = await runAt(q.scheduledAt);
      expect(r.retry).toBe(1);
      const row = await ownerTx(t, (tx) => tx.socialPostTarget.findUniqueOrThrow({ where: { id: targetOf(q as never, acc.ig).id } }));
      expect(row).toMatchObject({ status: 'QUEUED', attempts: 0 });
      expect(row.lastError).toMatch(/limit of 50/);
      expect(meta.count('POST', /media$/)).toBe(1); // only the first post's container
    });

    it('stops at once on an expired token, holds the account’s other posts and asks for a reconnect', async () => {
      const a = await scheduled({ accountIds: [acc.fb] });
      const b = await scheduled({ accountIds: [acc.fb], scheduledAt: soon(5) });
      const token = meta.pageToken('1110001');
      meta.valid.delete(token);
      try {
        const r = await runAt(a.scheduledAt);
        expect(r.failed).toBe(1);
        const after = await read(a.id);
        expect(targetOf(after, acc.fb)).toMatchObject({ status: 'FAILED', attempts: 1 });
        expect(targetOf(after, acc.fb).lastError).toMatch(/190/);
        const account = (await get('/social/accounts', org.token).expect(200)).body.data.find((x: { id: string }) => x.id === acc.fb);
        expect(account).toMatchObject({ status: 'NEEDS_RECONNECT' });
        expect(targetOf(await read(b.id), acc.fb)).toMatchObject({ status: 'HELD' });
        // The person who connected it and the account admins are told.
        expect((await notices(m.mgr.membershipId, 'social.account_needs_reconnect')).length).toBeGreaterThan(0);
        expect((await notices(m.admin.membershipId, 'social.account_needs_reconnect')).length).toBeGreaterThan(0);
        // Trying again is refused until it is reconnected.
        expect((await post(`/social/targets/${targetOf(after, acc.fb).id}/retry`, m.mgr.token).expect(422)).body.code).toBe(
          'ACCOUNT_NOT_CONNECTED',
        );
      } finally {
        meta.valid.add(token);
        await post(`/social/accounts/${acc.fb}/check`, m.mgr.token).expect(200);
      }
      expect((await get('/social/accounts', org.token).expect(200)).body.data.find((x: { id: string }) => x.id === acc.fb).status).toBe(
        'CONNECTED',
      );
      // Held posts wait for a person, who sends them on.
      const held = targetOf(await read(b.id), acc.fb);
      await post(`/social/targets/${held.id}/retry`, m.mgr.token).expect(200);
      expect(targetOf(await read(b.id), acc.fb).status).toBe('QUEUED');
    });

    it('shows partly published when one account fails and another succeeds', async () => {
      const p = await scheduled({ accountIds: [acc.fb, acc.ig] });
      meta.fails.push({
        match: /17841400000001\/media$/,
        method: 'POST',
        status: 400,
        body: { error: { message: 'The user is not an Instagram Business', code: 100 } },
      });
      await runAt(p.scheduledAt);
      const after = await read(p.id);
      expect(after.status).toBe('PARTLY_PUBLISHED');
      expect(targetOf(after, acc.fb).status).toBe('PUBLISHED');
      expect(targetOf(after, acc.ig).status).toBe('FAILED');
    });

    it('marks a post made by hand as published, with its link, audited', async () => {
      const p = await scheduled({ accountIds: [acc.ig] });
      meta.fails.push({ match: /media$/, method: 'POST', status: 400, body: { error: { message: 'Unsupported format', code: 100 } } });
      await runAt(p.scheduledAt);
      const tg = targetOf(await read(p.id), acc.ig);
      expect(tg.status).toBe('FAILED');
      await post(`/social/targets/${tg.id}/mark-published`, m.mgr.token, { permalink: 'http://example.com/x' }).expect(400);
      const r = await post(`/social/targets/${tg.id}/mark-published`, m.mgr.token, {
        permalink: 'https://www.instagram.com/p/AbC123/',
      }).expect(200);
      expect(r.body.data.status).toBe('PUBLISHED');
      expect(targetOf(r.body.data, acc.ig)).toMatchObject({
        status: 'PUBLISHED',
        manual: true,
        permalink: 'https://www.instagram.com/p/AbC123/',
      });
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'social_post.marked_published', entityId: p.id } }));
      expect(audit).not.toBeNull();
    });

    it('holds a post that is past its late window for a person to decide', async () => {
      const p = await scheduled({ accountIds: [acc.fb] });
      const r = await runAt(p.scheduledAt, 3 * HOUR);
      expect(r.held).toBe(1);
      const tg = targetOf(await read(p.id), acc.fb);
      expect(tg.status).toBe('HELD');
      expect(tg.lastError).toMatch(/late window/);
      expect(meta.count('POST', /photos$/)).toBe(0);
    });

    it('does not publish without a public address for the images', async () => {
      const p = await scheduled({ accountIds: [acc.fb] });
      // As when PUBLIC_API_URL is not set.
      const spy = jest.spyOn(t.app.get(MediaService), 'signedUrl').mockReturnValue(null);
      try {
        await runAt(p.scheduledAt);
      } finally {
        spy.mockRestore();
      }
      const tg = targetOf(await read(p.id), acc.fb);
      expect(tg.status).toBe('FAILED');
      expect(tg.lastError).toMatch(/PUBLIC_API_URL/);
    });
  });

  // ─── Accounts over time ────────────────────────────────────────────────────

  describe('token health and disconnecting', () => {
    it('checks every connected token daily and flags one missing a permission', async () => {
      const svc = t.app.get(SocialAccountsService);
      const ig = meta.pageToken('1110001');
      meta.scopes.set(ig, ['pages_show_list', 'pages_manage_posts']);
      try {
        const r = await svc.checkAll(new Date());
        expect(r.checked).toBeGreaterThanOrEqual(3);
        const list = (await get('/social/accounts', org.token).expect(200)).body.data;
        expect(list.find((x: { id: string }) => x.id === acc.ig)).toMatchObject({
          status: 'NEEDS_RECONNECT',
          statusReason: 'Missing the instagram_content_publish permission',
        });
        expect(list.find((x: { id: string }) => x.id === acc.fb).status).toBe('CONNECTED');
      } finally {
        meta.scopes.delete(ig);
        await post(`/social/accounts/${acc.ig}/check`, m.mgr.token).expect(200);
      }
    });

    it('leaves accounts alone when Meta cannot be reached', async () => {
      meta.fails.push({ match: /debug_token/, status: 503, body: { error: { message: 'down', code: 2 } }, times: 20 });
      await t.app.get(SocialAccountsService).checkAll(new Date());
      const list = (await get('/social/accounts', org.token).expect(200)).body.data;
      expect(list.filter((x: { status: string }) => x.status === 'CONNECTED').length).toBe(3);
    });

    it('disconnects in order: hold posts, remove the subscription, revoke, then delete the token', async () => {
      const q = await draft({ accountIds: [acc.fb] });
      await post(`/social/posts/${q.id}/submit`, m.mgr.token).expect(200);
      await post(`/social/posts/${q.id}/approve`, m.mgr2.token).expect(200);
      const r = await post(`/social/accounts/${acc.fb2}/disconnect`, m.mgr.token).expect(200);
      expect(r.body.steps.map((s: { step: string }) => s.step)).toEqual(['hold_posts', 'remove_subscription', 'revoke', 'delete_token']);
      // The other accounts still use the same Facebook user's grant, so it was not revoked.
      expect(r.body.steps[2]).toMatchObject({ ok: true, error: 'Kept: other connected accounts use the same grant' });
      expect(r.body.data).toMatchObject({ status: 'DISCONNECTED', hasToken: false });
      expect(meta.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE ${V}/1110002/subscribed_apps`]);
      const row = await ownerTx(t, (tx) => tx.socialAccount.findUniqueOrThrow({ where: { id: acc.fb2 } }));
      expect(row.tokenCiphertext).toBeNull();
      await post(`/social/accounts/${acc.fb2}/disconnect`, m.mgr.token).expect(422);
      await post('/social/posts', m.mgr2.token, {
        caption: 'x',
        mediaIds: [img.square],
        accountIds: [acc.fb2],
        scheduledAt: soon(),
      }).expect(422);
    });

    it('holds queued posts and revokes the grant when the last account using it goes', async () => {
      // In the other organization, a pasted token: nothing to revoke.
      const theirs = (await get('/social/accounts', other.token).expect(200)).body.data;
      const fb = theirs.find((a: { platform: string }) => a.platform === 'FACEBOOK_PAGE');
      const r = await post(`/social/accounts/${fb.id}/disconnect`, other.token).expect(200);
      expect(r.body.steps.find((s: { step: string }) => s.step === 'revoke')).toMatchObject({ error: 'Not needed: a pasted token' });
      // Here: once the Pune Page and its Instagram account are both gone, the grant is revoked.
      const p = await scheduled({ accountIds: [acc.fb, acc.ig] });
      await post(`/social/accounts/${acc.ig}/disconnect`, m.mgr.token).expect(200);
      const last = await post(`/social/accounts/${acc.fb}/disconnect`, m.mgr.token).expect(200);
      expect(last.body.steps.find((s: { step: string }) => s.step === 'revoke')).toEqual({ step: 'revoke', ok: true });
      expect(meta.calls.some((c) => c.method === 'DELETE' && c.path === `${V}/5550001/permissions`)).toBe(true);
      const after = await read(p.id);
      expect(after.targets.map((x: { status: string }) => x.status)).toEqual(['HELD', 'HELD']);
      expect(after.targets[0].lastError).toBe('The account was disconnected');
      // Reconnect for the remaining tests.
      const state = new URL((await post('/social/accounts/facebook/start', m.mgr.token).expect(200)).body.data.url).searchParams.get(
        'state',
      )!;
      const cb = await post('/social/accounts/facebook/callback', m.mgr.token, { code: 'good-code', state }).expect(200);
      const back = await post('/social/accounts/connect', m.mgr.token, {
        selectionId: cb.body.data.selectionId,
        accounts: [
          { platform: 'FACEBOOK_PAGE', externalId: '1110001' },
          { platform: 'INSTAGRAM', externalId: '17841400000001' },
        ],
      }).expect(201);
      // The same rows come back, so history stays with them.
      expect(back.body.data.map((a: { id: string }) => a.id).sort()).toEqual([acc.fb, acc.ig].sort());
    });
  });

  // ─── Festivals ─────────────────────────────────────────────────────────────

  describe('festival calendar', () => {
    const now = new Date('2027-10-15T06:00:00Z');
    it('keeps dates people entered, per year', async () => {
      const r = await put('/festivals', m.mgr.token, {
        year: 2027,
        items: [
          { name: 'Diwali', date: '2027-10-29', reminderDays: 14 },
          { name: 'Dussehra', date: '2027-10-20', reminderDays: 3 },
        ],
      }).expect(200);
      expect(r.body.data.map((f: { name: string; date: string }) => `${f.name} ${f.date}`)).toEqual([
        'Dussehra 2027-10-20',
        'Diwali 2027-10-29',
      ]);
      expect(r.body.data[0].confirmedBy).toEqual({ id: m.mgr.membershipId, fullName: 'mgr' });
      expect(
        (await put('/festivals', m.mgr.token, { year: 2027, items: [{ name: 'Diwali', date: '2028-10-29' }] }).expect(422)).body.code,
      ).toBe('WRONG_YEAR');
      expect(
        (await put('/festivals', m.mgr.token, { year: 2027, items: [{ name: 'Diwali', date: '2027-02-30' }] }).expect(422)).body.code,
      ).toBe('INVALID_DATE');
      await put('/festivals', m.exec.token, { year: 2027, items: [] }).expect(403);
    });

    it('reminds the marketing team once, by task and notice, when a festival is near and has no post', async () => {
      const svc = t.app.get(SocialSettingsService);
      expect(await svc.remindFestivals(now)).toEqual({ reminded: 1 }); // Diwali in 14 days; Dussehra is 5 days away with 3 reminder days
      const tasks = await ownerTx(t, (tx) => tx.task.findMany({ where: { organizationId: org.org.id, title: 'Plan a Diwali post' } }));
      expect(tasks.map((x) => x.assigneeId).sort()).toEqual([m.mgr.membershipId, m.mgr2.membershipId].sort());
      expect((await notices(m.mgr.membershipId, 'social.festival_reminder')).length).toBe(1);
      expect(await svc.remindFestivals(new Date(now.getTime() + 86_400_000))).toEqual({ reminded: 0 });
      expect(await svc.remindFestivals(now)).toEqual({ reminded: 0 });
      expect(await ownerTx(t, (tx) => tx.task.count({ where: { organizationId: org.org.id, title: 'Plan a Diwali post' } }))).toBe(2);
    });

    it('does not remind when a post is scheduled for the festival', async () => {
      const festivals = (await get('/festivals?year=2027', m.mgr.token).expect(200)).body.data;
      const dussehra = festivals.find((f: { name: string }) => f.name === 'Dussehra');
      await scheduled({ festivalId: dussehra.id });
      expect(await t.app.get(SocialSettingsService).remindFestivals(new Date('2027-10-18T06:00:00Z'))).toEqual({ reminded: 0 });
      expect(await ownerTx(t, (tx) => tx.task.count({ where: { organizationId: org.org.id, title: 'Plan a Dussehra post' } }))).toBe(0);
      // A festival with posts stays in the list.
      expect(
        (await put('/festivals', m.mgr.token, { year: 2027, items: [{ name: 'Diwali', date: '2027-10-29' }] }).expect(422)).body.code,
      ).toBe('FESTIVAL_IN_USE');
    });
  });

  // ─── Isolation and the matrix ──────────────────────────────────────────────

  describe('tenant isolation', () => {
    let mine: { id: string; targets: { id: string }[] };
    beforeAll(async () => {
      mine = await draft();
    });

    it('treats another organization’s accounts, media and posts as not found', async () => {
      const tk = other.token;
      await get(`/social/posts/${mine.id}`, tk).expect(404);
      await patch(`/social/posts/${mine.id}`, tk, { caption: 'Hijack' }).expect(404);
      for (const a of ['submit', 'approve', 'cancel']) await post(`/social/posts/${mine.id}/${a}`, tk).expect(404);
      await post(`/social/posts/${mine.id}/send-back`, tk, { reason: 'Hijack attempt' }).expect(404);
      await post(`/social/targets/${mine.targets[0].id}/retry`, tk).expect(404);
      await post(`/social/targets/${mine.targets[0].id}/mark-published`, tk, { permalink: 'https://www.facebook.com/x' }).expect(404);
      await get(`/media/${img.square}`, tk).expect(404);
      await get(`/media/${img.square}/file`, tk).expect(404);
      await patch(`/media/${img.square}`, tk, { category: 'x' }).expect(404);
      await post(`/social/accounts/${acc.fb}/disconnect`, tk).expect(404);
      await post(`/social/accounts/${acc.fb}/check`, tk).expect(404);
      await put(`/social/accounts/${acc.fb}/projects`, tk, { projectIds: [], posterIds: [] }).expect(404);
      const lists = JSON.stringify([
        (await get('/social/posts?limit=200', tk).expect(200)).body,
        (await get('/media?limit=200&archived=yes', tk).expect(200)).body,
        (await get('/social/accounts?includeDisconnected=true', tk).expect(200)).body,
        (await get('/festivals', tk).expect(200)).body,
        (await get('/compliance-rules', tk).expect(200)).body,
      ]);
      expect(lists).not.toContain(mine.id);
      expect(lists).not.toContain(img.square);
      expect(lists).not.toContain(acc.fb);
    });

    it('refuses another organization’s media, accounts and projects in a post', async () => {
      await post('/social/posts', other.token, { caption: 'x', mediaIds: [img.square], accountIds: [], scheduledAt: soon() }).expect(422);
      const theirImg = (await upload(other.token, await jpeg(1080, 1080, '#123456'), 'theirs.jpg').expect(201)).body.data.id;
      await post('/social/posts', other.token, { caption: 'x', mediaIds: [theirImg], accountIds: [acc.fb], scheduledAt: soon() }).expect(
        422,
      );
      await post('/social/posts', other.token, {
        caption: 'x',
        mediaIds: [theirImg],
        accountIds: [],
        scheduledAt: soon(),
        projectId,
      }).expect(422);
      // The same image in both organizations is not a duplicate across them.
      expect((await upload(other.token, await jpeg(1080, 1350), 'same.jpg').expect(201)).body.data.id).not.toBe(img.portrait);
    });

    it('keeps the rows apart in the database', async () => {
      const seen = await db.tenant({ organizationId: other.org.id, userId: '' }, async (tx) => ({
        post: await tx.socialPost.count({ where: { id: mine.id } }),
        target: await tx.socialPostTarget.count({ where: { postId: mine.id } }),
        media: await tx.mediaAsset.count({ where: { id: img.square } }),
        account: await tx.socialAccount.count({ where: { id: acc.fb } }),
        festivals: await tx.festivalDay.count({ where: { organizationId: org.org.id } }),
      }));
      expect(seen).toEqual({ post: 0, target: 0, media: 0, account: 0, festivals: 0 });
      await expect(
        db.tenant({ organizationId: other.org.id, userId: '' }, (tx) =>
          tx.complianceRule.create({ data: { organizationId: org.org.id, kind: 'BANNED_WORDS', value: 'sneaky' } }),
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  describe('authorization matrix', () => {
    type Call = { name: string; allowed: (perms: PermissionKey[], scope: string) => boolean; run: (token: string) => Promise<number> };
    let p: { id: string; targets: { id: string }[] };
    beforeAll(async () => {
      p = await draft({ caption: 'Matrix post' });
    });
    const has =
      (...keys: PermissionKey[]) =>
      (perms: PermissionKey[]) =>
        keys.every((k) => perms.includes(k));
    const configure = (perms: PermissionKey[], scope: string) =>
      perms.includes('social:manage') && (scope === 'ORGANIZATION' || scope === 'COMPANY');
    const calls: Call[] = [
      { name: 'GET /social/accounts', allowed: has('social:read'), run: async (tk) => (await get('/social/accounts', tk)).status },
      {
        name: 'POST /social/accounts/facebook/start',
        allowed: has('social:connect'),
        run: async (tk) => (await post('/social/accounts/facebook/start', tk)).status,
      },
      {
        name: 'POST /social/accounts/facebook/callback',
        allowed: has('social:connect'),
        run: async (tk) => (await post('/social/accounts/facebook/callback', tk, { code: 'x', state: 'y' })).status,
      },
      {
        name: 'POST /social/accounts/connect',
        allowed: has('social:connect'),
        run: async (tk) =>
          (
            await post('/social/accounts/connect', tk, {
              selectionId: uuidv7(),
              accounts: [{ platform: 'FACEBOOK_PAGE', externalId: '1' }],
            })
          ).status,
      },
      {
        name: 'POST /social/accounts/:id/disconnect',
        allowed: has('social:connect'),
        run: async (tk) => (await post(`/social/accounts/${uuidv7()}/disconnect`, tk)).status,
      },
      {
        name: 'POST /social/accounts/:id/check',
        allowed: has('social:connect'),
        run: async (tk) => (await post(`/social/accounts/${uuidv7()}/check`, tk)).status,
      },
      {
        name: 'GET /social/accounts/:id/simulated-feed',
        allowed: has('social:read'),
        run: async (tk) => (await get(`/social/accounts/${uuidv7()}/simulated-feed`, tk)).status,
      },
      {
        name: 'PUT /social/accounts/:id/projects',
        allowed: has('social:connect'),
        run: async (tk) => (await put(`/social/accounts/${uuidv7()}/projects`, tk, { projectIds: [], posterIds: [] })).status,
      },
      { name: 'GET /media', allowed: has('social:read'), run: async (tk) => (await get('/media', tk)).status },
      { name: 'GET /media/:id', allowed: has('social:read'), run: async (tk) => (await get(`/media/${img.square}`, tk)).status },
      { name: 'GET /media/:id/file', allowed: has('social:read'), run: async (tk) => (await get(`/media/${img.square}/file`, tk)).status },
      { name: 'POST /media', allowed: has('media:manage'), run: async (tk) => (await upload(tk, Buffer.from('x'), 'x.jpg')).status },
      {
        name: 'PATCH /media/:id',
        allowed: has('media:manage'),
        run: async (tk) => (await patch(`/media/${uuidv7()}`, tk, { category: 'x' })).status,
      },
      { name: 'GET /social/posts', allowed: has('social:read'), run: async (tk) => (await get('/social/posts', tk)).status },
      { name: 'GET /social/posts/:id', allowed: has('social:read'), run: async (tk) => (await get(`/social/posts/${p.id}`, tk)).status },
      {
        name: 'POST /social/posts',
        allowed: has('social:manage'),
        run: async (tk) =>
          (await post('/social/posts', tk, { caption: 'x', mediaIds: [uuidv7()], accountIds: [], scheduledAt: soon() })).status,
      },
      {
        name: 'PATCH /social/posts/:id',
        allowed: has('social:manage'),
        run: async (tk) => (await patch(`/social/posts/${uuidv7()}`, tk, { caption: 'x' })).status,
      },
      {
        name: 'POST /social/posts/:id/submit',
        allowed: has('social:manage'),
        run: async (tk) => (await post(`/social/posts/${uuidv7()}/submit`, tk)).status,
      },
      {
        name: 'POST /social/posts/:id/approve',
        allowed: has('social:approve'),
        run: async (tk) => (await post(`/social/posts/${uuidv7()}/approve`, tk)).status,
      },
      {
        name: 'POST /social/posts/:id/send-back',
        allowed: has('social:approve'),
        run: async (tk) => (await post(`/social/posts/${uuidv7()}/send-back`, tk, { reason: 'Not now' })).status,
      },
      {
        name: 'POST /social/posts/:id/cancel',
        allowed: has('social:manage'),
        run: async (tk) => (await post(`/social/posts/${uuidv7()}/cancel`, tk)).status,
      },
      {
        name: 'POST /social/targets/:id/retry',
        allowed: has('social:publish'),
        run: async (tk) => (await post(`/social/targets/${uuidv7()}/retry`, tk)).status,
      },
      {
        name: 'POST /social/targets/:id/mark-published',
        allowed: has('social:publish'),
        run: async (tk) =>
          (await post(`/social/targets/${uuidv7()}/mark-published`, tk, { permalink: 'https://www.facebook.com/1' })).status,
      },
      { name: 'GET /social/settings', allowed: has('social:read'), run: async (tk) => (await get('/social/settings', tk)).status },
      {
        name: 'PUT /social/settings',
        allowed: configure,
        run: async (tk) =>
          (await put('/social/settings', tk, { postApproval: 'ALWAYS', latePublishMinutes: 120, publishMaxAttempts: 6 })).status,
      },
      { name: 'GET /festivals', allowed: has('social:read'), run: async (tk) => (await get('/festivals', tk)).status },
      { name: 'PUT /festivals', allowed: configure, run: async (tk) => (await put('/festivals', tk, { year: 2040, items: [] })).status },
      { name: 'GET /compliance-rules', allowed: has('social:read'), run: async (tk) => (await get('/compliance-rules', tk)).status },
      { name: 'PUT /compliance-rules', allowed: configure, run: async (tk) => (await put('/compliance-rules', tk, { items: [] })).status },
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
          roleKey === 'org_owner' ? org.token : (await addMember(t, org.token, 'social', [roleKey], `${roleKey}-mx@social.test`)).token,
        );
      }
      const status = await calls.find((x) => x.name === callName)!.run(tokens.get(roleKey)!);
      if (allowed) expect(status).not.toBe(403);
      else expect(status).toBe(403);
    });

    it('needs no sign-in for signed media links only', async () => {
      await t.http().get(`${api}/media`).expect(401);
      await t.http().get(`${api}/social/posts`).expect(401);
      await t.http().get(`${api}/media/signed/x.y`).expect(404);
    });

    it('gives social access to marketing and admins; approving and connecting stay with managers', () => {
      const holders = (perm: PermissionKey) =>
        SYSTEM_ROLES.filter((r) => r.permissions.includes(perm))
          .map((r) => r.key)
          .sort();
      expect(holders('social:read')).toEqual(['marketing_executive', 'marketing_manager', 'org_admin', 'org_owner']);
      expect(holders('social:approve')).toEqual(['marketing_manager', 'org_admin', 'org_owner']);
      expect(holders('social:connect')).toEqual(['marketing_manager', 'org_admin', 'org_owner']);
      expect(holders('media:manage')).toEqual(['marketing_executive', 'marketing_manager', 'org_admin', 'org_owner']);
    });
  });
});
