import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, resetDatabase, TestApp } from './harness';

/**
 * Generated from the permission catalog: every seeded role against every
 * Milestone 1.1 endpoint. Allowed calls must not return 403; denied calls must.
 */
type Call = { name: string; perm: PermissionKey; run: (t: TestApp, token: string, ctx: Ctx) => Promise<number> };
interface Ctx {
  companyId: string;
  memberId: string;
  roleId: string;
}

const bearer = { type: 'bearer' as const };
const calls: Call[] = [
  {
    name: 'GET /organization',
    perm: 'org:read',
    run: async (t, tk) => (await t.http().get('/api/v1/organization').auth(tk, bearer)).status,
  },
  {
    name: 'POST /sla/test-escalation',
    perm: 'org:update',
    run: async (t, tk) => (await t.http().post('/api/v1/sla/test-escalation').auth(tk, bearer)).status,
  },
  {
    name: 'PATCH /organization',
    perm: 'org:update',
    run: async (t, tk) => (await t.http().patch('/api/v1/organization').auth(tk, bearer).send({ timezone: 'Asia/Kolkata' })).status,
  },
  {
    name: 'GET /organization/security',
    perm: 'org:read',
    run: async (t, tk) => (await t.http().get('/api/v1/organization/security').auth(tk, bearer)).status,
  },
  {
    name: 'PATCH /organization/security',
    perm: 'org:update',
    run: async (t, tk) =>
      (
        await t
          .http()
          .patch('/api/v1/organization/security')
          .auth(tk, bearer)
          .send({ methods: ['totp', 'email'], requiredRoleKeys: [] })
      ).status,
  },
  { name: 'GET /companies', perm: 'org:read', run: async (t, tk) => (await t.http().get('/api/v1/companies').auth(tk, bearer)).status },
  {
    name: 'POST /companies',
    perm: 'org:update',
    run: async (t, tk) =>
      (
        await t
          .http()
          .post('/api/v1/companies')
          .auth(tk, bearer)
          .send({ name: `C ${Math.random()}` })
      ).status,
  },
  {
    name: 'PATCH /companies/:id',
    perm: 'org:update',
    run: async (t, tk, c) => (await t.http().patch(`/api/v1/companies/${c.companyId}`).auth(tk, bearer).send({ reraNumber: 'P1' })).status,
  },
  { name: 'GET /members', perm: 'member:read', run: async (t, tk) => (await t.http().get('/api/v1/members').auth(tk, bearer)).status },
  {
    name: 'GET /members/:id',
    perm: 'member:read',
    run: async (t, tk, c) => (await t.http().get(`/api/v1/members/${c.memberId}`).auth(tk, bearer)).status,
  },
  {
    name: 'POST /members',
    perm: 'member:manage',
    run: async (t, tk) =>
      (
        await t
          .http()
          .post('/api/v1/members')
          .auth(tk, bearer)
          .send({ email: `m${Math.random()}@x.test`, fullName: 'New Person', roleKeys: ['presales'] })
      ).status,
  },
  { name: 'GET /roles', perm: 'role:read', run: async (t, tk) => (await t.http().get('/api/v1/roles').auth(tk, bearer)).status },
  {
    name: 'GET /permissions',
    perm: 'role:read',
    run: async (t, tk) => (await t.http().get('/api/v1/permissions').auth(tk, bearer)).status,
  },
  {
    name: 'PATCH /roles/:id',
    perm: 'role:manage',
    run: async (t, tk, c) => (await t.http().patch(`/api/v1/roles/${c.roleId}`).auth(tk, bearer).send({ name: 'Renamed' })).status,
  },
  { name: 'GET /audit-logs', perm: 'audit:read', run: async (t, tk) => (await t.http().get('/api/v1/audit-logs').auth(tk, bearer)).status },
];

describe('Authorization matrix', () => {
  let t: TestApp;
  let ctx: Ctx;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'matrix');
    tokens.set('org_owner', owner.token);
    const company = await t.http().post('/api/v1/companies').auth(owner.token, bearer).send({ name: 'Matrix Co' }).expect(201);
    const roles = await t.http().get('/api/v1/roles').auth(owner.token, bearer).expect(200);
    const custom = await t
      .http()
      .post('/api/v1/roles')
      .auth(owner.token, bearer)
      .send({ key: 'custom_viewer', name: 'Viewer', scope: 'OWN', permissions: ['org:read'] })
      .expect(201);
    ctx = { companyId: company.body.data.id, memberId: owner.ownerMembershipId, roleId: custom.body.data.id };
    expect(roles.body.data.length).toBe(SYSTEM_ROLES.length);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      const m = await addMember(t, owner.token, 'matrix', [role.key], `${role.key}@matrix.test`);
      tokens.set(role.key, m.token);
    }
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, role.permissions.includes(call.perm)] as const));

  it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
    const call = calls.find((c) => c.name === callName)!;
    const status = await call.run(t, tokens.get(roleKey)!, ctx);
    if (allowed) {
      expect(status).toBeLessThan(400);
    } else {
      expect(status).toBe(403);
    }
  });
});
