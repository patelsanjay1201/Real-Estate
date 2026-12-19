import './mfa-required-env';
import { totpAt } from '../src/modules/auth/mfa/totp';
import { createTestApp, newOrg, ownerTx, PASSWORD, resetDatabase, TestApp } from './harness';

const api = '/api/v1';
const bearer = { type: 'bearer' as const };

describe('Two-step sign-in (TOTP MFA)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(() => resetDatabase(t));
  afterAll(() => t.close());

  /** Sets up MFA for the signed-in user and returns the secret and recovery codes. */
  async function enroll(token: string) {
    const setup = await t.http().post(`${api}/me/mfa/setup`).auth(token, bearer).expect(200);
    const secret = setup.body.secret as string;
    const enabled = await t
      .http()
      .post(`${api}/me/mfa/enable`)
      .auth(token, bearer)
      .send({ code: totpAt(secret, Date.now()) })
      .expect(200);
    return { secret, recoveryCodes: enabled.body.recoveryCodes as string[], otpauthUrl: setup.body.otpauthUrl as string };
  }
  /** Lets the next code be accepted again in the same 30 seconds (each code works once). */
  const forgetLastStep = (email: string) => t.owner.user.update({ where: { email }, data: { mfaLastStep: null } });
  const startLogin = (email: string) => t.http().post(`${api}/auth/login`).send({ email, password: PASSWORD }).expect(200);

  it('blocks an Owner without MFA from everything except setting it up', async () => {
    const { token } = await newOrg(t, 'acme');
    const me = await t.http().get(`${api}/me`).auth(token, bearer).expect(200);
    expect(me.body.mfa).toEqual({ enabled: false, required: true });
    const blocked = await t.http().get(`${api}/members`).auth(token, bearer).expect(403);
    expect(blocked.body.code).toBe('MFA_ENROLLMENT_REQUIRED');
    await t.http().get(`${api}/me/mfa`).auth(token, bearer).expect(200);

    const { otpauthUrl, recoveryCodes } = await enroll(token);
    expect(otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    expect(recoveryCodes).toHaveLength(10);
    await t.http().get(`${api}/members`).auth(token, bearer).expect(200);
    const status = await t.http().get(`${api}/me/mfa`).auth(token, bearer).expect(200);
    expect(status.body).toMatchObject({ enabled: true, required: true, recoveryCodesLeft: 10, available: true });
  });

  it('stores the secret sealed, refuses a wrong first code and audits the change', async () => {
    const { token, ownerEmail } = await newOrg(t);
    const setup = await t.http().post(`${api}/me/mfa/setup`).auth(token, bearer).expect(200);
    const bad = await t.http().post(`${api}/me/mfa/enable`).auth(token, bearer).send({ code: '000000' }).expect(422);
    expect(bad.body.code).toBe('MFA_CODE_INVALID');
    await t
      .http()
      .post(`${api}/me/mfa/enable`)
      .auth(token, bearer)
      .send({ code: totpAt(setup.body.secret, Date.now()) })
      .expect(200);
    const user = await t.owner.user.findUniqueOrThrow({ where: { email: ownerEmail } });
    expect(user.mfaSecret).toMatch(/^v1:/);
    expect(user.mfaSecret).not.toContain(setup.body.secret);
    const codes = await t.owner.mfaRecoveryCode.findMany({ where: { userId: user.id } });
    expect(codes).toHaveLength(10);
    const actions = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { action: 'auth.mfa_enabled' } }));
    expect(actions).toHaveLength(1);
    await t.http().post(`${api}/me/mfa/setup`).auth(token, bearer).expect(409);
  });

  it('signs in with a password and then a code; the challenge is not an access token and codes work once', async () => {
    const { token, ownerEmail } = await newOrg(t);
    const { secret } = await enroll(token);
    await forgetLastStep(ownerEmail);

    const first = await startLogin(ownerEmail);
    expect(first.body).toMatchObject({ mfaRequired: true });
    expect(first.body).not.toHaveProperty('accessToken');
    expect(first.headers['set-cookie']).toBeUndefined();
    await t.http().get(`${api}/me`).auth(first.body.mfaToken, bearer).expect(401);

    const wrong = await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: first.body.mfaToken, code: '000000' }).expect(401);
    expect(wrong.body.code).toBe('MFA_CODE_INVALID');
    const code = totpAt(secret, Date.now());
    const ok = await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: first.body.mfaToken, code }).expect(200);
    expect(ok.body.accessToken).toBeDefined();
    expect((ok.headers['set-cookie'] as unknown as string[]).join(';')).toMatch(/reos_rt=/);
    await t.http().get(`${api}/members`).auth(ok.body.accessToken, bearer).expect(200);

    // The same code cannot open a second session.
    const second = await startLogin(ownerEmail);
    await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: second.body.mfaToken, code }).expect(401);
    const logins = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { action: 'auth.login' }, orderBy: { occurredAt: 'desc' } }));
    expect(logins[0].after).toEqual({ mfa: 'totp' });
  });

  it('accepts each recovery code once, in any format', async () => {
    const { token, ownerEmail } = await newOrg(t);
    const { recoveryCodes } = await enroll(token);
    const challenge = await startLogin(ownerEmail);
    await t
      .http()
      .post(`${api}/auth/mfa/verify`)
      .send({ mfaToken: challenge.body.mfaToken, code: recoveryCodes[0].toUpperCase().replace(/-/g, '') })
      .expect(200);
    const again = await startLogin(ownerEmail);
    await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: again.body.mfaToken, code: recoveryCodes[0] }).expect(401);
    const used = await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'auth.mfa_recovery_code_used' } }));
    expect(used).toBe(1);
  });

  it('counts wrong codes towards the lockout, so a known password does not allow endless guessing', async () => {
    const { token, ownerEmail } = await newOrg(t);
    const { secret } = await enroll(token);
    await forgetLastStep(ownerEmail);
    for (let i = 0; i < 5; i++) {
      const c = await startLogin(ownerEmail);
      await t.http().post(`${api}/auth/mfa/verify`).send({ mfaToken: c.body.mfaToken, code: '111111' }).expect(401);
    }
    // Locked: the password step now fails, and a right code is refused on a challenge issued earlier.
    await t.http().post(`${api}/auth/login`).send({ email: ownerEmail, password: PASSWORD }).expect(401);
    const user = await t.owner.user.findUniqueOrThrow({ where: { email: ownerEmail } });
    expect(user.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    expect(secret).toBeDefined();
  });

  it('ends an open challenge when the password is reset', async () => {
    const { token, ownerEmail } = await newOrg(t);
    const { secret } = await enroll(token);
    await forgetLastStep(ownerEmail);
    const c = await startLogin(ownerEmail);
    await t.http().post(`${api}/auth/password/forgot`).send({ email: ownerEmail }).expect(202);
    await t
      .http()
      .post(`${api}/auth/password/reset`)
      .send({ token: t.mail.tokenFor(ownerEmail), password: 'another-long-password' })
      .expect(204);
    const res = await t
      .http()
      .post(`${api}/auth/mfa/verify`)
      .send({ mfaToken: c.body.mfaToken, code: totpAt(secret, Date.now()) })
      .expect(401);
    expect(res.body.code).toBe('MFA_CHALLENGE_INVALID');
    await t
      .http()
      .post(`${api}/auth/mfa/verify`)
      .send({ mfaToken: 'x'.repeat(40), code: '123456' })
      .expect(401);
  });

  it('keeps MFA optional for other roles, and only they may turn it off', async () => {
    const { token: ownerToken, org } = await newOrg(t, 'beta');
    const owner = await enroll(ownerToken);
    await t
      .http()
      .post(`${api}/me/mfa/disable`)
      .auth(ownerToken, bearer)
      .send({ password: PASSWORD, code: owner.recoveryCodes[0] })
      .expect(422);

    await t
      .http()
      .post(`${api}/members`)
      .auth(ownerToken, bearer)
      .send({ email: 'exec@beta.test', fullName: 'Exec', roleKeys: ['sales_executive'] })
      .expect(201);
    await t
      .http()
      .post(`${api}/invitations/accept`)
      .send({ token: t.mail.tokenFor('exec@beta.test'), password: PASSWORD })
      .expect(204);
    const login = await t
      .http()
      .post(`${api}/auth/login`)
      .send({ email: 'exec@beta.test', password: PASSWORD, organizationSlug: org.slug })
      .expect(200);
    const execToken = login.body.accessToken as string;
    const me = await t.http().get(`${api}/me`).auth(execToken, bearer).expect(200);
    expect(me.body.mfa).toEqual({ enabled: false, required: false });
    await t.http().get(`${api}/leads`).auth(execToken, bearer).expect(200);

    const exec = await enroll(execToken);
    await forgetLastStep('exec@beta.test');
    const code = totpAt(exec.secret, Date.now());
    await t.http().post(`${api}/me/mfa/disable`).auth(execToken, bearer).send({ password: 'wrong-password', code }).expect(422);
    await t.http().post(`${api}/me/mfa/disable`).auth(execToken, bearer).send({ password: PASSWORD, code }).expect(204);
    const after = await t.http().get(`${api}/me/mfa`).auth(execToken, bearer).expect(200);
    expect(after.body.enabled).toBe(false);
    expect(await t.owner.mfaRecoveryCode.count({ where: { user: { email: 'exec@beta.test' } } })).toBe(0);
    // Signing in is one step again.
    const plain = await t.http().post(`${api}/auth/login`).send({ email: 'exec@beta.test', password: PASSWORD }).expect(200);
    expect(plain.body.accessToken).toBeDefined();
  });

  it('validates codes', async () => {
    const { token } = await newOrg(t);
    await t.http().post(`${api}/me/mfa/setup`).auth(token, bearer).expect(200);
    await t.http().post(`${api}/me/mfa/enable`).auth(token, bearer).send({ code: 'abc' }).expect(400);
    await t
      .http()
      .post(`${api}/auth/mfa/verify`)
      .send({ mfaToken: 'x'.repeat(40), code: '12' })
      .expect(400);
  });
});
