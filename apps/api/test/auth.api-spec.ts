import { addMember, createTestApp, login, newOrg, PASSWORD, resetDatabase, TestApp } from './harness';

const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const set = res.headers['set-cookie'] as string[] | undefined;
  const c = set?.find((s) => s.startsWith('reos_rt='));
  if (!c) throw new Error('no refresh cookie');
  return c.split(';')[0];
};

describe('Authentication', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(() => resetDatabase(t));
  afterAll(() => t.close());

  it('signs in, sets an HttpOnly refresh cookie and returns the session', async () => {
    const { ownerEmail, org } = await newOrg(t, 'acme');
    const res = await t.http().post('/api/v1/auth/login').send({ email: ownerEmail.toUpperCase(), password: PASSWORD }).expect(200);
    expect(res.body.organization.slug).toBe('acme');
    expect(res.body.user).not.toHaveProperty('passwordHash');
    const raw = (res.headers['set-cookie'] as unknown as string[]).join(';');
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/Path=\/api\/v1\/auth/);
    const me = await t.http().get('/api/v1/me').auth(res.body.accessToken, { type: 'bearer' }).expect(200);
    expect(me.body.activeOrganizationId).toBe(org.id);
    expect(me.body.permissions).toContain('member:manage');
  });

  it('rejects a wrong password and an unknown email with the same error', async () => {
    const { ownerEmail } = await newOrg(t);
    const a = await t.http().post('/api/v1/auth/login').send({ email: ownerEmail, password: 'wrong-password' }).expect(401);
    const b = await t.http().post('/api/v1/auth/login').send({ email: 'nobody@nowhere.test', password: 'wrong-password' }).expect(401);
    expect(a.body.code).toBe('INVALID_CREDENTIALS');
    expect(b.body.code).toBe('INVALID_CREDENTIALS');
    expect(a.headers['content-type']).toMatch(/application\/problem\+json/);
  });

  it('locks the account after the configured number of failures, even for the right password', async () => {
    const { ownerEmail } = await newOrg(t);
    for (let i = 0; i < 5; i++) await t.http().post('/api/v1/auth/login').send({ email: ownerEmail, password: 'nope-nope' }).expect(401);
    await t.http().post('/api/v1/auth/login').send({ email: ownerEmail, password: PASSWORD }).expect(401);
    const user = await t.owner.user.findUnique({ where: { email: ownerEmail } });
    expect(user?.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
  });

  it('requires a token on protected routes', async () => {
    await t.http().get('/api/v1/me').expect(401);
    await t.http().get('/api/v1/me').auth('not-a-jwt', { type: 'bearer' }).expect(401);
  });

  it('rotates refresh tokens and revokes the whole session when an old one is reused', async () => {
    const { ownerEmail } = await newOrg(t);
    const first = await t.http().post('/api/v1/auth/login').send({ email: ownerEmail, password: PASSWORD }).expect(200);
    const c1 = cookieOf(first);
    const second = await t.http().post('/api/v1/auth/refresh').set('Cookie', c1).expect(200);
    const c2 = cookieOf(second);
    expect(c2).not.toBe(c1);

    // Reusing the rotated token is treated as theft: the family is revoked.
    const reuse = await t.http().post('/api/v1/auth/refresh').set('Cookie', c1).expect(401);
    expect(reuse.body.code).toBe('REFRESH_REUSED');
    await t.http().post('/api/v1/auth/refresh').set('Cookie', c2).expect(401);
    await t.http().get('/api/v1/me').auth(second.body.accessToken, { type: 'bearer' }).expect(401);
  });

  it('logout ends the session immediately, including the current access token', async () => {
    const { ownerEmail } = await newOrg(t);
    const res = await t.http().post('/api/v1/auth/login').send({ email: ownerEmail, password: PASSWORD }).expect(200);
    await t.http().post('/api/v1/auth/logout').set('Cookie', cookieOf(res)).expect(204);
    await t.http().get('/api/v1/me').auth(res.body.accessToken, { type: 'bearer' }).expect(401);
  });

  it('a deactivated member loses access on the next request', async () => {
    const { token, org } = await newOrg(t);
    const exec = await addMember(t, token, org.slug, ['sales_executive'], 'exec@acme.test');
    await t.http().get('/api/v1/me').auth(exec.token, { type: 'bearer' }).expect(200);
    await t.http().post(`/api/v1/members/${exec.membershipId}/deactivate`).auth(token, { type: 'bearer' }).expect(200);
    await t.http().get('/api/v1/me').auth(exec.token, { type: 'bearer' }).expect(401);
    await t.http().post('/api/v1/auth/login').send({ email: 'exec@acme.test', password: PASSWORD }).expect(403);
  });

  it('switches organization only into organizations the user belongs to', async () => {
    const a = await newOrg(t, 'org-a');
    const b = await newOrg(t, 'org-b');
    // Invite A's owner into B.
    await t
      .http()
      .post('/api/v1/members')
      .auth(b.token, { type: 'bearer' })
      .send({ email: a.ownerEmail, fullName: 'Shared', roleKeys: ['sales_executive'] })
      .expect(201);
    // An existing user accepts with their existing password.
    await t
      .http()
      .post('/api/v1/invitations/accept')
      .send({ token: t.mail.tokenFor(a.ownerEmail), password: 'some-other-password' })
      .expect(401);
    await t
      .http()
      .post('/api/v1/invitations/accept')
      .send({ token: t.mail.tokenFor(a.ownerEmail), password: PASSWORD })
      .expect(204);

    const tokenA = await login(t, a.ownerEmail, PASSWORD, 'org-a');
    const switched = await t
      .http()
      .post('/api/v1/me/switch-organization')
      .auth(tokenA, { type: 'bearer' })
      .send({ organizationId: b.org.id })
      .expect(200);
    expect(switched.body.organization.slug).toBe('org-b');
    const me = await t.http().get('/api/v1/me').auth(switched.body.accessToken, { type: 'bearer' }).expect(200);
    expect(me.body.permissions).not.toContain('member:manage');
    expect(me.body.organizations.map((o: { slug: string }) => o.slug).sort()).toEqual(['org-a', 'org-b']);
    // The old session ended with the switch.
    await t.http().get('/api/v1/me').auth(tokenA, { type: 'bearer' }).expect(401);

    const c = await newOrg(t, 'org-c');
    await t
      .http()
      .post('/api/v1/me/switch-organization')
      .auth(switched.body.accessToken, { type: 'bearer' })
      .send({ organizationId: c.org.id })
      .expect(403);
  });
});
