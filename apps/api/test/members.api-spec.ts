import { addMember, createTestApp, login, newOrg, PASSWORD, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };

describe('Members and roles business rules', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(() => resetDatabase(t));
  afterAll(() => t.close());

  it('invites, accepts and signs in a new member, with an audit trail', async () => {
    const o = await newOrg(t, 'rules');
    const m = await addMember(t, o.token, 'rules', ['sales_manager'], 'manager@rules.test');
    const me = await t.http().get('/api/v1/me').auth(m.token, bearer).expect(200);
    expect(me.body.scope).toBe('TEAM');
    const audit = await t.http().get('/api/v1/audit-logs').auth(o.token, bearer).expect(200);
    const actions = audit.body.data.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['member.invited', 'member.invitation_accepted', 'organization.provisioned']));
  });

  it('an invitation works once and rejects weak passwords', async () => {
    const o = await newOrg(t);
    await t
      .http()
      .post('/api/v1/members')
      .auth(o.token, bearer)
      .send({ email: 'once@x.test', fullName: 'Once Only', roleKeys: ['presales'] })
      .expect(201);
    const token = t.mail.tokenFor('once@x.test');
    await t.http().post('/api/v1/invitations/accept').send({ token, password: 'short' }).expect(400);
    await t.http().post('/api/v1/invitations/accept').send({ token, password: PASSWORD }).expect(204);
    const again = await t.http().post('/api/v1/invitations/accept').send({ token, password: PASSWORD }).expect(422);
    expect(again.body.code).toBe('INVITATION_INVALID');
  });

  it('refuses a duplicate membership', async () => {
    const o = await newOrg(t);
    const body = { email: 'dup@x.test', fullName: 'Dup Person', roleKeys: ['presales'] };
    await t.http().post('/api/v1/members').auth(o.token, bearer).send(body).expect(201);
    const res = await t.http().post('/api/v1/members').auth(o.token, bearer).send(body).expect(409);
    expect(res.body.code).toBe('ALREADY_MEMBER');
  });

  it('rejects unknown roles', async () => {
    const o = await newOrg(t);
    const res = await t
      .http()
      .post('/api/v1/members')
      .auth(o.token, bearer)
      .send({ email: 'u@x.test', fullName: 'U U', roleKeys: ['emperor'] })
      .expect(422);
    expect(res.body.code).toBe('UNKNOWN_ROLE');
  });

  it('nobody can grant permissions they do not hold', async () => {
    const o = await newOrg(t, 'esc');
    // A custom role that may manage members (and holds what a sales executive holds) but not roles or audit.
    await t
      .http()
      .post('/api/v1/roles')
      .auth(o.token, bearer)
      .send({
        key: 'hr_staff',
        name: 'HR',
        scope: 'ORGANIZATION',
        permissions: [
          'member:read',
          'member:manage',
          'org:read',
          'project:read',
          'unit:read',
          'unit:hold',
          'price:read',
          'lead:read',
          'lead:create',
          'lead:update',
          'message:send',
          'visit:read',
          'visit:manage',
          'booking:read',
          'booking:create',
          'onboarding:read',
          'onboarding:manage',
          'task:read',
          'task:create',
          'task:update',
        ],
      })
      .expect(201);
    const hr = await addMember(t, o.token, 'esc', ['hr_staff'], 'hr@esc.test');
    await t
      .http()
      .post('/api/v1/members')
      .auth(hr.token, bearer)
      .send({ email: 'boss@esc.test', fullName: 'Boss', roleKeys: ['org_admin'] })
      .expect(403);
    await t
      .http()
      .post('/api/v1/members')
      .auth(hr.token, bearer)
      .send({ email: 'ok@esc.test', fullName: 'Fine', roleKeys: ['sales_executive'] })
      .expect(201);
    // HR cannot change or deactivate the owner, who holds more permissions.
    await t.http().patch(`/api/v1/members/${o.ownerMembershipId}`).auth(hr.token, bearer).send({ employeeCode: 'E1' }).expect(403);
    await t.http().post(`/api/v1/members/${o.ownerMembershipId}/deactivate`).auth(hr.token, bearer).expect(403);
  });

  it('system role permissions are locked; custom roles are editable', async () => {
    const o = await newOrg(t);
    const roles = await t.http().get('/api/v1/roles').auth(o.token, bearer).expect(200);
    const sales = roles.body.data.find((r: { key: string }) => r.key === 'sales_executive');
    const res = await t
      .http()
      .patch(`/api/v1/roles/${sales.id}`)
      .auth(o.token, bearer)
      .send({ permissions: ['audit:read'] })
      .expect(422);
    expect(res.body.code).toBe('SYSTEM_ROLE_LOCKED');
    const custom = await t
      .http()
      .post('/api/v1/roles')
      .auth(o.token, bearer)
      .send({ key: 'auditor', name: 'Auditor', scope: 'ORGANIZATION', permissions: ['audit:read'] })
      .expect(201);
    const upd = await t
      .http()
      .patch(`/api/v1/roles/${custom.body.data.id}`)
      .auth(o.token, bearer)
      .send({ permissions: ['audit:read', 'org:read'] })
      .expect(200);
    expect(upd.body.data.permissions).toEqual(['audit:read', 'org:read']);
  });

  it('keeps at least one active owner and forbids self-deactivation', async () => {
    const o = await newOrg(t, 'owners');
    const self = await t.http().post(`/api/v1/members/${o.ownerMembershipId}/deactivate`).auth(o.token, bearer).expect(422);
    expect(self.body.code).toBe('CANNOT_DEACTIVATE_SELF');
    const second = await addMember(t, o.token, 'owners', ['org_owner'], 'owner2@owners.test');
    // Second owner demotes the first: allowed because one owner remains.
    await t
      .http()
      .patch(`/api/v1/members/${o.ownerMembershipId}`)
      .auth(second.token, bearer)
      .send({ roleKeys: ['org_admin'] })
      .expect(200);
    // Now the first (admin) cannot touch the remaining owner, and the last owner cannot demote themself.
    const last = await t
      .http()
      .patch(`/api/v1/members/${second.membershipId}`)
      .auth(second.token, bearer)
      .send({ roleKeys: ['org_admin'] })
      .expect(422);
    expect(last.body.code).toBe('LAST_OWNER');
  });

  it('validates input and paginates', async () => {
    const o = await newOrg(t);
    await t.http().post('/api/v1/members').auth(o.token, bearer).send({ email: 'not-an-email', fullName: 'X', roleKeys: [] }).expect(400);
    for (let i = 0; i < 3; i++) {
      await t
        .http()
        .post('/api/v1/members')
        .auth(o.token, bearer)
        .send({ email: `p${i}@x.test`, fullName: `Person ${i}`, roleKeys: ['presales'] })
        .expect(201);
    }
    const p1 = await t.http().get('/api/v1/members?limit=2').auth(o.token, bearer).expect(200);
    expect(p1.body.data).toHaveLength(2);
    expect(p1.body.page.hasMore).toBe(true);
    const p2 = await t.http().get(`/api/v1/members?limit=2&cursor=${p1.body.page.nextCursor}`).auth(o.token, bearer).expect(200);
    expect(p2.body.data).toHaveLength(2);
    expect(p2.body.page.hasMore).toBe(false);
    const search = await t.http().get('/api/v1/members?q=person%201').auth(o.token, bearer).expect(200);
    expect(search.body.data).toHaveLength(1);
    expect(search.body.data[0].user).not.toHaveProperty('passwordHash');
  });

  it('the org owner can still sign in after all of this', async () => {
    const o = await newOrg(t);
    await login(t, o.ownerEmail);
  });
});
