import { createTestApp, login, newOrg, ownerTx, PASSWORD, resetDatabase, TestApp } from './harness';

const NEW_PASSWORD = 'a-brand-new-password-42';

describe('Password reset', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await resetDatabase(t);
    t.mail.sent = [];
  });
  afterAll(() => t.close());

  const forgot = (email: string) => t.http().post('/api/v1/auth/password/forgot').send({ email }).expect(202);
  const reset = (token: string, password = NEW_PASSWORD) => t.http().post('/api/v1/auth/password/reset').send({ token, password });

  it('emails a one-time link; the new password works, the old one stops working and sessions end', async () => {
    const { ownerEmail, org } = await newOrg(t, 'acme');
    const cookieRes = await t.http().post('/api/v1/auth/login').send({ email: ownerEmail, password: PASSWORD }).expect(200);
    const cookie = (cookieRes.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('reos_rt='))!.split(';')[0];

    await forgot(ownerEmail.toUpperCase());
    const mail = t.mail.sent.find((m) => m.to === ownerEmail && /reset-password\?token=/.test(m.text));
    expect(mail).toBeDefined();
    const token = t.mail.tokenFor(ownerEmail);
    await reset(token).expect(204);

    await t.http().post('/api/v1/auth/login').send({ email: ownerEmail, password: PASSWORD }).expect(401);
    await login(t, ownerEmail, NEW_PASSWORD);
    // The session started with the old password is over.
    await t.http().post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
    // The link works only once.
    const again = await reset(token, 'yet-another-password-1').expect(422);
    expect(again.body.code).toBe('RESET_TOKEN_INVALID');

    const actions = (await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityType: 'user' }, orderBy: { occurredAt: 'asc' } }))).map(
      (a) => a.action,
    );
    expect(actions).toEqual(expect.arrayContaining(['auth.password_reset_requested', 'auth.password_reset']));
    // A confirmation email tells the owner the password changed.
    expect(t.mail.sent.some((m) => m.to === ownerEmail && /password was changed/i.test(m.subject))).toBe(true);
    expect(org.id).toBeDefined();
  });

  it('answers the same way for unknown emails and sends nothing', async () => {
    const res = await t.http().post('/api/v1/auth/password/forgot').send({ email: 'nobody@nowhere.test' }).expect(202);
    expect(res.body).toEqual({});
    expect(t.mail.sent).toHaveLength(0);
  });

  it('rejects expired and made-up tokens, and short passwords', async () => {
    const { ownerEmail } = await newOrg(t);
    await forgot(ownerEmail);
    const token = t.mail.tokenFor(ownerEmail);
    await reset(token, 'short').expect(400);
    await reset('x'.repeat(43)).expect(422);
    await t.owner.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    await reset(token).expect(422);
    await login(t, ownerEmail, PASSWORD);
  });

  it('only the newest link works, and requests are capped per hour', async () => {
    const { ownerEmail } = await newOrg(t);
    await forgot(ownerEmail);
    const first = t.mail.tokenFor(ownerEmail);
    await forgot(ownerEmail);
    const second = t.mail.tokenFor(ownerEmail);
    expect(second).not.toBe(first);
    await reset(first).expect(422);

    await forgot(ownerEmail);
    const sentBefore = t.mail.sent.length;
    await forgot(ownerEmail); // fourth request within the hour
    expect(t.mail.sent.length).toBe(sentBefore);
    expect(await t.owner.passwordResetToken.count()).toBe(3);
  });

  it('clears a lockout', async () => {
    const { ownerEmail } = await newOrg(t);
    for (let i = 0; i < 5; i++) await t.http().post('/api/v1/auth/login').send({ email: ownerEmail, password: 'nope-nope' }).expect(401);
    await forgot(ownerEmail);
    await reset(t.mail.tokenFor(ownerEmail)).expect(204);
    await login(t, ownerEmail, NEW_PASSWORD);
  });

  it('does not send a link to someone who never accepted an invitation', async () => {
    const { token } = await newOrg(t, 'beta');
    await t
      .http()
      .post('/api/v1/members')
      .auth(token, { type: 'bearer' })
      .send({ email: 'invitee@beta.test', fullName: 'Invitee', roleKeys: ['sales_executive'] })
      .expect(201);
    t.mail.sent = [];
    await forgot('invitee@beta.test');
    expect(t.mail.sent).toHaveLength(0);
  });

  it('validates the request body', async () => {
    await t.http().post('/api/v1/auth/password/forgot').send({ email: 'not-an-email' }).expect(400);
    await t.http().post('/api/v1/auth/password/forgot').send({ email: 'a@b.test', extra: 1 }).expect(400);
  });
});
