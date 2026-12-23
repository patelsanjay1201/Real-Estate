import './social-simulator.env';
import Redis from 'ioredis';
import sharp from 'sharp';
import { uuidv7 } from '../src/common/uuid';
import { SIMULATED_PAGES } from '../src/infrastructure/meta/simulated-social-graph';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { SecretBox } from '../src/infrastructure/secrets/secret-box';
import { accountSecretContext } from '../src/modules/social/social-common';
import { SocialPublisherService } from '../src/modules/social/social-publisher.service';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

/**
 * The Meta simulator (SOCIAL_PROVIDER=simulator, ADR 0038): the whole flow with test accounts and nothing
 * sent to Meta, every simulated result labelled as such, and simulated and real accounts never mixed.
 */
const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const PUBLIC_PORT = 47816;
const HOUR = 3_600_000;
const jpeg = (w: number, h: number, color = '#3366aa') =>
  sharp({ create: { width: w, height: h, channels: 3, background: color } })
    .jpeg()
    .toBuffer();

describe('Social posts with the Meta simulator', () => {
  let t: TestApp;
  let publisher: SocialPublisherService;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let mgr2: string;
  const acc: Record<'fb' | 'ig' | 'fb2', string> = { fb: '', ig: '', fb2: '' };
  const img: string[] = [];
  let seq = 0;

  const get = (path: string, token: string) => t.http().get(`${api}${path}`).auth(token, bearer);
  const post = (path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const soon = () => new Date(Date.now() + 2 * HOUR).toISOString();

  async function connect(token = org.token) {
    const start = await post('/social/accounts/facebook/start', token).expect(200);
    const url = new URL(start.body.data.url as string);
    const cb = await post('/social/accounts/facebook/callback', token, {
      code: url.searchParams.get('code'),
      state: url.searchParams.get('state'),
    }).expect(200);
    return cb.body.data as {
      selectionId: string;
      missingPermissions: string[];
      pages: { id: string; name: string; instagram: { id: string; username: string } | null }[];
    };
  }

  /** Prepared by the owner, approved by a second manager, then published as if `ms` after its time. */
  async function publish(body: Record<string, unknown>) {
    const p = await post('/social/posts', org.token, { caption: `Simulated homes ${++seq}`, scheduledAt: soon(), ...body }).expect(201);
    await post(`/social/posts/${p.body.data.id}/submit`, org.token).expect(200);
    const approved = await post(`/social/posts/${p.body.data.id}/approve`, mgr2).expect(200);
    return approved.body.data as {
      id: string;
      scheduledAt: string;
      targets: { id: string; account: { id: string } }[];
      checks: { code: string }[];
    };
  }
  const runAt = (at: string, ms = 5_000) => publisher.drain(new Date(new Date(at).getTime() + ms));
  const read = async (id: string) => (await get(`/social/posts/${id}`, org.token).expect(200)).body.data;

  beforeAll(async () => {
    t = await createTestApp();
    await t.app.listen(PUBLIC_PORT, '127.0.0.1');
    await resetDatabase(t);
    publisher = t.app.get(SocialPublisherService);
    publisher.pollDelayMs = 0;
    org = await newOrg(t, 'sim');
    other = await newOrg(t, 'sim-other');
    mgr2 = (await addMember(t, org.token, 'sim', ['marketing_manager'], 'mgr2@sim.test')).token;
    for (const [i, color] of ['#336699', '#996633', '#669933'].entries()) {
      const r = await t
        .http()
        .post(`${api}/media`)
        .auth(org.token, bearer)
        .attach('file', await jpeg(1080, 1080, color), `photo-${i}.jpg`)
        .expect(201);
      img.push(r.body.data.id);
    }
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('connecting test accounts', () => {
    it('says the server runs the simulator', async () => {
      const r = await get('/social/accounts', org.token).expect(200);
      expect(r.body.setup).toMatchObject({ provider: 'simulator', simulated: true, connected: true, facebookLogin: true });
    });

    it('signs in without Facebook and offers only simulated test Pages', async () => {
      const start = await post('/social/accounts/facebook/start', org.token).expect(200);
      const url = new URL(start.body.data.url as string);
      expect(url.hostname).not.toMatch(/facebook\.com$/);
      expect(url.pathname).toBe('/social/accounts/facebook');
      expect(url.searchParams.get('code')).toMatch(/^SIMULATED-CODE-/);
      expect(url.searchParams.get('simulated')).toBe('1');

      const sel = await connect();
      expect(sel.missingPermissions).toEqual([]);
      expect(sel.pages.map((p) => p.name)).toEqual(SIMULATED_PAGES.map((p) => p.name));
      for (const p of sel.pages) expect(p.name).toMatch(/\(simulated\)$/);
      expect(JSON.stringify(sel)).not.toMatch(/SIMULATED-PAGE/); // no token leaves the server

      const r = await post('/social/accounts/connect', org.token, {
        selectionId: sel.selectionId,
        accounts: [
          { platform: 'FACEBOOK_PAGE', externalId: SIMULATED_PAGES[0].id },
          { platform: 'INSTAGRAM', externalId: SIMULATED_PAGES[0].instagram.id },
          { platform: 'FACEBOOK_PAGE', externalId: SIMULATED_PAGES[1].id },
        ],
      }).expect(201);
      const accounts = r.body.data as {
        id: string;
        platform: string;
        externalId: string;
        simulated: boolean;
        status: string;
        hasToken: boolean;
      }[];
      expect(accounts).toHaveLength(3);
      for (const a of accounts) expect(a).toMatchObject({ simulated: true, status: 'CONNECTED', hasToken: true });
      expect(JSON.stringify(r.body)).not.toMatch(/SIMULATED-(PAGE|USER)/);
      acc.fb = accounts.find((a) => a.externalId === SIMULATED_PAGES[0].id)!.id;
      acc.ig = accounts.find((a) => a.platform === 'INSTAGRAM')!.id;
      acc.fb2 = accounts.find((a) => a.externalId === SIMULATED_PAGES[1].id)!.id;

      const audit = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { action: 'social_account.connected' } }));
      expect(audit).toHaveLength(3);
      for (const a of audit) expect(a.after).toMatchObject({ simulated: true });
      expect(JSON.stringify(audit)).not.toMatch(/SIMULATED-(PAGE|USER)/);
    });

    it('refuses a pasted token while simulating', async () => {
      const r = await post('/social/accounts/connect', org.token, { pageToken: 'EAAB-a-real-looking-token-0123456789' }).expect(422);
      expect(r.body.code).toBe('SIMULATOR_NO_PASTED_TOKEN');
    });

    it('passes the daily token check', async () => {
      const r = await post(`/social/accounts/${acc.fb}/check`, org.token).expect(200);
      expect(r.body.data).toMatchObject({ status: 'CONNECTED', simulated: true });
    });
  });

  describe('publishing to test accounts', () => {
    it('publishes a Facebook photo, a multi-photo post and an Instagram carousel, all marked simulated', async () => {
      const p = await publish({ mediaIds: img, accountIds: [acc.fb, acc.ig] });
      const warnings = p.checks.filter((c) => c.code === 'SIMULATED_ACCOUNT');
      expect(warnings).toHaveLength(2);
      const one = await publish({ mediaIds: [img[0]], accountIds: [acc.fb2], caption: 'One photo, simulated' });

      await runAt(p.scheduledAt);
      const done = await read(p.id);
      expect(done.status).toBe('PUBLISHED');
      for (const target of done.targets) {
        expect(target).toMatchObject({ status: 'PUBLISHED', permalink: null, account: { simulated: true } });
        expect(target.metaPostId).toBeTruthy();
      }
      expect((await read(one.id)).status).toBe('PUBLISHED');

      // What Meta would have received: the exact text and every image, fetched through the signed links.
      const fbFeed = (await get(`/social/accounts/${acc.fb}/simulated-feed`, org.token).expect(200)).body;
      expect(fbFeed.simulated).toBe(true);
      const fbPost = fbFeed.data.find((x: { postId: string }) => x.postId === p.id);
      expect(fbPost).toMatchObject({ platform: 'FACEBOOK_PAGE', accountExternalId: SIMULATED_PAGES[0].id });
      expect(fbPost.message).toContain(`Simulated homes`);
      expect(fbPost.images).toHaveLength(3);
      for (const i of fbPost.images) expect(i.contentType).toBe('image/jpeg');
      const igFeed = (await get(`/social/accounts/${acc.ig}/simulated-feed`, org.token).expect(200)).body.data;
      expect(igFeed.find((x: { postId: string }) => x.postId === p.id).images).toHaveLength(3);
      const fb2Feed = (await get(`/social/accounts/${acc.fb2}/simulated-feed`, org.token).expect(200)).body.data;
      expect(fb2Feed[0]).toMatchObject({ postId: one.id, message: 'One photo, simulated' });
      expect(fb2Feed[0].images).toHaveLength(1);
    });

    it('says simulated in the notice, the audit and the event', async () => {
      const notices = await ownerTx(t, (tx) => tx.notification.findMany({ where: { kind: 'social.post_published' } }));
      expect(notices.length).toBeGreaterThan(0);
      for (const n of notices) expect(n.title).toMatch(/simulated, not on Facebook or Instagram/);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { action: 'social_post.target_published' } }));
      for (const a of audit) expect(a.after).toMatchObject({ simulated: true });
      const events = await ownerTx(t, (tx) => tx.domainEvent.findMany({ where: { type: 'social_post.published' } }));
      for (const e of events) expect(e.data).toMatchObject({ simulated: true });
    });

    it('can fail once on request, to show a retry', async () => {
      const p = await publish({ mediaIds: [img[1]], accountIds: [acc.fb2], caption: 'Retry me #simulate_failure' });
      expect((await runAt(p.scheduledAt)).retry).toBe(1);
      const first = (await read(p.id)).targets[0];
      expect(first).toMatchObject({ status: 'QUEUED', attempts: 1 });
      expect(first.lastError).toMatch(/Simulated temporary error/);
      await runAt(p.scheduledAt, 5 * 60_000);
      expect((await read(p.id)).targets[0].status).toBe('PUBLISHED');
    });

    it('fails when the images cannot be fetched, as Meta would', async () => {
      // Meta cannot reach the image address: the simulator's fetch of the signed link fails.
      const p = await publish({ mediaIds: [img[2]], accountIds: [acc.fb2] });
      const spy = jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      await runAt(p.scheduledAt);
      spy.mockRestore();
      const target = (await read(p.id)).targets[0];
      expect(target.status).toBe('QUEUED');
      expect(target.lastError).toMatch(/could not fetch the image/);
      await runAt(p.scheduledAt, 5 * 60_000);
      expect((await read(p.id)).targets[0].status).toBe('PUBLISHED');
    });
  });

  describe('real and simulated accounts never mix', () => {
    let realId: string;
    beforeAll(async () => {
      realId = uuidv7();
      await ownerTx(t, (tx) =>
        tx.socialAccount.create({
          data: {
            id: realId,
            organizationId: org.org.id,
            platform: 'FACEBOOK_PAGE',
            externalId: '1110009',
            name: 'A real Page',
            tokenCiphertext: t.app.get(SecretBox).seal('EAAB-real-page-token-0123456789', accountSecretContext(org.org.id, realId)),
            connectMethod: 'PASTED_TOKEN',
          },
        }),
      );
    });

    it('holds posts for a real account instead of pretending to publish them', async () => {
      const p = await publish({ mediaIds: [img[0]], accountIds: [realId] });
      expect(p.checks.some((c) => c.code === 'SIMULATED_ACCOUNT')).toBe(false);
      await runAt(p.scheduledAt);
      const target = (await read(p.id)).targets[0];
      expect(target.status).toBe('HELD');
      expect(target.metaPostId).toBeNull();
      expect(target.lastError).toMatch(/runs the simulator/);
    });

    it('does not check a real token with the simulator', async () => {
      const r = await post(`/social/accounts/${realId}/check`, org.token).expect(200);
      expect(r.body.data.status).toBe('CONNECTED');
    });

    it('shows no simulated feed for a real account', async () => {
      const r = await get(`/social/accounts/${realId}/simulated-feed`, org.token).expect(422);
      expect(r.body.code).toBe('NOT_SIMULATED');
    });

    it('disconnects a real account without sending its token to the simulator', async () => {
      const r = await post(`/social/accounts/${realId}/disconnect`, org.token).expect(200);
      expect(r.body.data.status).toBe('DISCONNECTED');
      expect(r.body.steps).toEqual(
        expect.arrayContaining([expect.objectContaining({ step: 'revoke', error: 'Skipped: the server runs the simulator' })]),
      );
    });

    it('never lets the app turn a simulated account into a real one', async () => {
      const db = t.app.get(PrismaService);
      await expect(
        db.tenant(
          { organizationId: org.org.id, userId: '' },
          (tx) => tx.$executeRaw`UPDATE social_accounts SET simulated = false WHERE id = ${acc.fb}::uuid`,
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('refuses a simulated account with a pasted token in the database', async () => {
      await expect(
        ownerTx(t, (tx) =>
          tx.socialAccount.create({
            data: {
              organizationId: org.org.id,
              platform: 'FACEBOOK_PAGE',
              externalId: '990000000000777',
              name: 'Bad',
              tokenCiphertext: 'x',
              connectMethod: 'PASTED_TOKEN',
              simulated: true,
            },
          }),
        ),
      ).rejects.toThrow(/social_accounts_simulated_method/);
    });
  });

  describe('tenant isolation', () => {
    it('keeps each organization to its own test accounts and simulated posts', async () => {
      const p = await publish({ mediaIds: [img[0]], accountIds: [acc.fb], caption: 'Only for the first organization' });
      await runAt(p.scheduledAt);
      const own = (await get(`/social/accounts/${acc.fb}/simulated-feed`, org.token).expect(200)).body.data;
      expect(own.map((x: { postId: string }) => x.postId)).toContain(p.id);
      await get(`/social/accounts/${acc.fb}/simulated-feed`, other.token).expect(404);

      // The other organization connects the same test Page: it sees none of the first organization's posts.
      const sel = await connect(other.token);
      const r = await post('/social/accounts/connect', other.token, {
        selectionId: sel.selectionId,
        accounts: [{ platform: 'FACEBOOK_PAGE', externalId: SIMULATED_PAGES[0].id }],
      }).expect(201);
      expect(r.body.data[0].simulated).toBe(true);
      const feed = (await get(`/social/accounts/${r.body.data[0].id}/simulated-feed`, other.token).expect(200)).body.data;
      expect(feed).toEqual([]);

      // Simulator data stays under its own Redis keys.
      const redis = new Redis(process.env.REDIS_URL!);
      const keys = await redis.keys('social-sim:*');
      await redis.quit();
      expect(keys.length).toBeGreaterThan(0);
      for (const k of keys) expect(k).toMatch(/^social-sim:(feed|photo|container|used|failed):/);
    });
  });
});
