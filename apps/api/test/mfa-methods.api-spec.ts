import './mfa-methods-env';
import { createServer, Server } from 'node:http';
import { addMember, createTestApp, newOrg, ownerTx, PASSWORD, resetDatabase, resetRateLimits, TestApp } from './harness';

const api = '/api/v1';
const bearer = { type: 'bearer' as const };

/** A stand-in for Twilio's Messages API: records each SMS, or refuses while `fail` is set. */
function fakeTwilio() {
  const sent: { to: string; body: string; auth: string }[] = [];
  const state = { fail: false };
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (state.fail) {
        res.writeHead(500).end('{}');
        return;
      }
      const form = new URLSearchParams(raw);
      sent.push({ to: form.get('To') ?? '', body: form.get('Body') ?? '', auth: req.headers.authorization ?? '' });
      res.writeHead(201, { 'content-type': 'application/json' }).end('{"sid":"SM1"}');
    });
  });
  return { server, sent, state, lastCode: () => sent.at(-1)!.body.match(/^(\d{6})/)![1] };
}

describe('Two-step sign-in methods per organization', () => {
  let t: TestApp;
  const twilio = fakeTwilio();
  beforeAll(async () => {
    await new Promise<void>((r) => twilio.server.listen(47816, '127.0.0.1', r));
    t = await createTestApp();
  });
  beforeEach(async () => {
    await resetDatabase(t);
    twilio.sent.length = 0;
    twilio.state.fail = false;
  });
  afterAll(async () => {
    await t?.close();
    await new Promise((r) => twilio.server.close(r));
  });

  const emailCode = (to: string) => {
    const mail = [...t.mail.sent].reverse().find((m) => m.to === to);
    return mail!.text.match(/code is (\d{6})/)![1];
  };
  /** Lets the next code be sent at once (codes are 30 seconds apart). */
  const skipCooldown = (email: string) =>
    t.owner
      .$executeRaw`UPDATE mfa_codes SET created_at = created_at - interval '1 minute' WHERE user_id = (SELECT id FROM users WHERE email = ${email})`;
  const setPolicy = (token: string, methods: string[], requiredRoleKeys: string[] = []) =>
    t.http().patch(`${api}/organization/security`).auth(token, bearer).send({ methods, requiredRoleKeys });

  async function enableEmail(token: string, email: string) {
    const sent = await t.http().post(`${api}/me/mfa/email/setup`).auth(token, bearer).expect(200);
    expect(sent.body).toMatchObject({ method: 'email', delivered: true, expiresIn: 600 });
    expect(sent.body.sentTo).not.toBe(email);
    return t
      .http()
      .post(`${api}/me/mfa/email/enable`)
      .auth(token, bearer)
      .send({ code: emailCode(email) })
      .expect(200);
  }
  const startLogin = (email: string) => t.http().post(`${api}/auth/login`).send({ email, password: PASSWORD }).expect(200);

  it('shows the defaults, lets an admin choose methods and roles, validates and audits', async () => {
    const { token, org } = await newOrg(t);
    const before = await t.http().get(`${api}/organization/security`).auth(token, bearer).expect(200);
    expect(before.body.data.customized).toBe(false);
    expect(before.body.data.methods).toEqual([
      expect.objectContaining({ method: 'totp', enabled: true, works: true, notConnected: null }),
      expect.objectContaining({ method: 'email', enabled: true, works: true }),
      expect.objectContaining({ method: 'sms', enabled: false, works: true }),
    ]);
    expect(before.body.data.roles.map((r: { key: string }) => r.key)).toContain('finance');

    expect((await setPolicy(token, [], [])).status).toBe(400);
    expect((await setPolicy(token, ['fax'], [])).status).toBe(400);
    expect((await setPolicy(token, ['email'], ['no_such_role'])).body.code).toBe('UNKNOWN_ROLE');

    const saved = await setPolicy(token, ['email', 'sms'], ['finance', 'org_owner']).expect(200);
    expect(saved.body.data).toMatchObject({ customized: true, requiredRoleKeys: ['finance', 'org_owner'] });
    expect(saved.body.data.methods.map((m: { enabled: boolean }) => m.enabled)).toEqual([false, true, true]);

    const audit = await ownerTx(t, (tx) =>
      tx.auditLog.findMany({ where: { action: 'organization.security_updated', organizationId: org.id } }),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toEqual({ methods: ['email', 'sms'], requiredRoleKeys: ['finance', 'org_owner'] });

    // Another organization keeps its own settings.
    const other = await newOrg(t);
    const theirs = await t.http().get(`${api}/organization/security`).auth(other.token, bearer).expect(200);
    expect(theirs.body.data.customized).toBe(false);
  });

  it('refuses settings changes from roles without org:update', async () => {
    const { token, org } = await newOrg(t);
    const exec = await addMember(t, token, org.slug, ['sales_executive'], 'exec@x.test');
    await t.http().get(`${api}/organization/security`).auth(exec.token, bearer).expect(200);
    await setPolicy(exec.token, ['email']).expect(403);
  });

  it('signs in with an email code that expires, works once and allows five tries', async () => {
    const { token, ownerEmail } = await newOrg(t);
    const enabled = await enableEmail(token, ownerEmail);
    expect(enabled.body.recoveryCodes).toHaveLength(10);

    const first = await startLogin(ownerEmail);
    expect(first.body).toMatchObject({ mfaRequired: true, methods: [{ method: 'email' }] });
    expect(first.body.methods[0].to).not.toBe(ownerEmail);
    await skipCooldown(ownerEmail);
    await t.http().post(`${api}/auth/mfa/send`).send({ mfaToken: first.body.mfaToken, method: 'email' }).expect(200);
    const code = emailCode(ownerEmail);
    const ok = await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: first.body.mfaToken, code }).expect(200);
    expect(ok.body.accessToken).toBeTruthy();
    await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: first.body.mfaToken, code }).expect(401);

    // Expired.
    const second = await startLogin(ownerEmail);
    await skipCooldown(ownerEmail);
    await t.http().post(`${api}/auth/mfa/send`).send({ mfaToken: second.body.mfaToken, method: 'email' }).expect(200);
    await t.owner.$executeRaw`UPDATE mfa_codes SET expires_at = now() - interval '1 second' WHERE used_at IS NULL`;
    await t
      .http()
      .post(`${api}/auth/mfa/verify`)
      .send({ mfaToken: second.body.mfaToken, code: emailCode(ownerEmail) })
      .expect(401);

    // Five wrong tries spend the code.
    const third = await startLogin(ownerEmail);
    await skipCooldown(ownerEmail);
    await t.http().post(`${api}/auth/mfa/send`).send({ mfaToken: third.body.mfaToken, method: 'email' }).expect(200);
    const good = emailCode(ownerEmail);
    const wrong = good === '000000' ? '111111' : '000000';
    // Earlier misses count towards the account lockout, which would answer before the code is tried.
    const unlock = () => t.owner.user.update({ where: { email: ownerEmail }, data: { failedLogins: 0, lockedUntil: null } });
    await unlock();
    for (let i = 0; i < 5; i++) {
      await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: third.body.mfaToken, code: wrong }).expect(401);
    }
    await unlock();
    await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: third.body.mfaToken, code: good }).expect(401);
  });

  it('spaces codes 30 seconds apart and caps them at five per 15 minutes', async () => {
    const { token, ownerEmail } = await newOrg(t);
    await enableEmail(token, ownerEmail);
    const login = await startLogin(ownerEmail);
    const send = () => t.http().post(`${api}/auth/mfa/send`).send({ mfaToken: login.body.mfaToken, method: 'email' });
    // The setup code was a moment ago.
    expect((await send()).body.code).toBe('MFA_TOO_MANY_CODES');
    for (let i = 0; i < 4; i++) {
      // The per-minute request limit is separate; this checks the per-account code limit.
      await resetRateLimits();
      await skipCooldown(ownerEmail);
      await t.owner
        .$executeRaw`UPDATE mfa_codes SET created_at = now() - interval '2 minutes' WHERE created_at > now() - interval '1 minute'`;
      await send().expect(200);
    }
    await resetRateLimits();
    await skipCooldown(ownerEmail);
    const capped = await send().expect(429);
    expect(capped.body.code).toBe('MFA_TOO_MANY_CODES');
  });

  it('sends SMS codes through the provider, and says so when it fails', async () => {
    const { token, ownerEmail } = await newOrg(t);
    expect((await t.http().post(`${api}/me/mfa/sms/setup`).auth(token, bearer).send({ phone: '+919812345678' })).body.code).toBe(
      'MFA_METHOD_NOT_ALLOWED',
    );
    await setPolicy(token, ['totp', 'email', 'sms']).expect(200);
    await t.http().post(`${api}/me/mfa/sms/setup`).auth(token, bearer).send({ phone: 'not a phone' }).expect(422);
    const sent = await t.http().post(`${api}/me/mfa/sms/setup`).auth(token, bearer).send({ phone: '98123 45678' }).expect(200);
    expect(sent.body).toMatchObject({ method: 'sms', delivered: true });
    expect(twilio.sent[0].to).toBe('+919812345678');
    expect(twilio.sent[0].auth).toMatch(/^Basic /);
    await t.http().post(`${api}/me/mfa/sms/enable`).auth(token, bearer).send({ code: twilio.lastCode() }).expect(200);

    const login = await startLogin(ownerEmail);
    expect(login.body.methods).toEqual([expect.objectContaining({ method: 'sms' })]);
    await skipCooldown(ownerEmail);
    twilio.state.fail = true;
    const failed = await t.http().post(`${api}/auth/mfa/send`).send({ mfaToken: login.body.mfaToken, method: 'sms' }).expect(502);
    expect(failed.body.code).toBe('MFA_CODE_NOT_SENT');
    twilio.state.fail = false;
    await skipCooldown(ownerEmail);
    await t.http().post(`${api}/auth/mfa/send`).send({ mfaToken: login.body.mfaToken, method: 'sms' }).expect(200);
    await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: login.body.mfaToken, code: twilio.lastCode() }).expect(200);
    // A method the account does not have cannot be asked for.
    await skipCooldown(ownerEmail);
    const other = await startLogin(ownerEmail);
    await t.http().post(`${api}/auth/mfa/send`).send({ mfaToken: other.body.mfaToken, method: 'email' }).expect(422);
  });

  it('does not let a settings change lower an account to password only', async () => {
    const { token, ownerEmail } = await newOrg(t);
    await enableEmail(token, ownerEmail);
    await setPolicy(token, ['totp']).expect(200);
    const login = await startLogin(ownerEmail);
    expect(login.body).toMatchObject({ mfaRequired: true, methods: [{ method: 'email' }] });
  });

  it('makes the chosen roles set up two-step sign-in before anything else', async () => {
    const { token, org, ownerEmail } = await newOrg(t);
    const exec = await addMember(t, token, org.slug, ['sales_executive'], 'exec@x.test');
    await setPolicy(token, ['email'], ['sales_executive']).expect(200);
    const blocked = await t.http().get(`${api}/leads`).auth(exec.token, bearer).expect(403);
    expect(blocked.body.code).toBe('MFA_ENROLLMENT_REQUIRED');
    const me = await t.http().get(`${api}/me`).auth(exec.token, bearer).expect(200);
    expect(me.body.mfa).toEqual({ enabled: false, required: true });
    // The owner's role is not on the list.
    await t.http().get(`${api}/leads`).auth(token, bearer).expect(200);
    await enableEmail(exec.token, 'exec@x.test');
    await t.http().get(`${api}/leads`).auth(exec.token, bearer).expect(200);
    // A required member cannot turn off their only method.
    await skipCooldown('exec@x.test');
    await t.http().post(`${api}/me/mfa/send-code`).auth(exec.token, bearer).send({ method: 'email' }).expect(200);
    const off = await t
      .http()
      .post(`${api}/me/mfa/disable`)
      .auth(exec.token, bearer)
      .send({ method: 'email', password: PASSWORD, code: emailCode('exec@x.test') });
    expect(off.body.code).toBe('MFA_REQUIRED_FOR_ROLE');
    void ownerEmail;
  });
});
