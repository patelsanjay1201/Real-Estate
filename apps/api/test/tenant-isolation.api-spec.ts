import { PrismaClient } from '@reos/db';
import { createTestApp, newOrg, resetDatabase, TestApp } from './harness';

/**
 * Two tenants. Every read and write of A against B's records must behave as if
 * the record does not exist (404 or 422), never 403, so existence is not leaked.
 */
describe('Tenant isolation', () => {
  let t: TestApp;
  let a: Awaited<ReturnType<typeof newOrg>>;
  let b: Awaited<ReturnType<typeof newOrg>>;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    a = await newOrg(t, 'tenant-a');
    b = await newOrg(t, 'tenant-b');
    const auth = { type: 'bearer' as const };
    const company = await t.http().post('/api/v1/companies').auth(b.token, auth).send({ name: 'B Homes' }).expect(201);
    ids.company = company.body.data.id;
    const branch = await t.http().post('/api/v1/branches').auth(b.token, auth).send({ companyId: ids.company, name: 'Pune' }).expect(201);
    ids.branch = branch.body.data.id;
    const dept = await t.http().post('/api/v1/departments').auth(b.token, auth).send({ branchId: ids.branch, name: 'Sales' }).expect(201);
    ids.department = dept.body.data.id;
    const team = await t
      .http()
      .post('/api/v1/teams')
      .auth(b.token, auth)
      .send({ departmentId: ids.department, name: 'Team 1' })
      .expect(201);
    ids.team = team.body.data.id;
    const roles = await t.http().get('/api/v1/roles').auth(b.token, auth).expect(200);
    ids.role = roles.body.data[0].id;
    ids.member = b.ownerMembershipId;
  });
  afterAll(() => t.close());

  const asA = () => ({ type: 'bearer' as const });

  it('lists only the caller organization records', async () => {
    for (const path of ['companies', 'branches', 'departments', 'teams', 'roles', 'members', 'audit-logs']) {
      const res = await t.http().get(`/api/v1/${path}`).auth(a.token, asA()).expect(200);
      const json = JSON.stringify(res.body);
      for (const id of Object.values(ids)) expect(json).not.toContain(id);
    }
    const org = await t.http().get('/api/v1/organization').auth(a.token, asA()).expect(200);
    expect(org.body.data.id).toBe(a.org.id);
  });

  it.each([
    ['patch', 'companies', 'company', { name: 'Hijack' }],
    ['patch', 'branches', 'branch', { name: 'Hijack' }],
    ['patch', 'departments', 'department', { name: 'Hijack' }],
    ['patch', 'teams', 'team', { name: 'Hijack' }],
    ['patch', 'roles', 'role', { name: 'Hijack' }],
    ['patch', 'members', 'member', { employeeCode: 'X1' }],
    ['get', 'members', 'member', undefined],
  ] as const)('%s /%s/:id of another tenant returns 404', async (method, path, key, body) => {
    const req = t.http()[method](`/api/v1/${path}/${ids[key]}`).auth(a.token, asA());
    await (body ? req.send(body) : req).expect(404);
  });

  it('deactivating another tenant member returns 404', async () => {
    await t.http().post(`/api/v1/members/${ids.member}/deactivate`).auth(a.token, asA()).expect(404);
  });

  it('cannot attach children to another tenant parent', async () => {
    await t.http().post('/api/v1/branches').auth(a.token, asA()).send({ companyId: ids.company, name: 'Sneaky' }).expect(422);
    await t.http().post('/api/v1/departments').auth(a.token, asA()).send({ branchId: ids.branch, name: 'Sneaky' }).expect(422);
    await t.http().post('/api/v1/teams').auth(a.token, asA()).send({ departmentId: ids.department, name: 'Sneaky' }).expect(422);
    await t
      .http()
      .post('/api/v1/teams')
      .auth(a.token, asA())
      .send({ departmentId: ids.department, name: 'Sneaky', managerId: ids.member })
      .expect(422);
    await t
      .http()
      .post('/api/v1/members')
      .auth(a.token, asA())
      .send({ email: 'x@a.test', fullName: 'X Y', roleKeys: ['sales_executive'], branchId: ids.branch })
      .expect(422);
  });

  it('ignores an organizationId smuggled into the body', async () => {
    await t.http().post('/api/v1/companies').auth(a.token, asA()).send({ name: 'Smuggled', organizationId: b.org.id }).expect(400);
  });

  it('B records are unchanged', async () => {
    const res = await t.http().get('/api/v1/companies').auth(b.token, { type: 'bearer' }).expect(200);
    expect(res.body.data.map((c: { name: string }) => c.name)).toEqual(['B Homes']);
  });

  describe('row-level security in the database', () => {
    let app: PrismaClient;
    beforeAll(() => {
      app = new PrismaClient({ datasourceUrl: process.env.APP_DATABASE_URL });
    });
    afterAll(() => app.$disconnect());

    it('returns no tenant rows when no organization is set', async () => {
      expect(await app.company.count()).toBe(0);
      expect(await app.membership.count()).toBe(0);
      expect(await app.organization.count()).toBe(0);
    });

    it('returns only the set organization rows even without a WHERE clause', async () => {
      const rows = await app.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.org_id', ${b.org.id}, true)`;
        return tx.company.findMany();
      });
      expect(rows.map((r) => r.organizationId)).toEqual([b.org.id]);
    });

    it('refuses to write a row into another organization', async () => {
      await expect(
        app.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.org_id', ${a.org.id}, true)`;
          await tx.company.create({ data: { organizationId: b.org.id, name: 'Cross write' } });
        }),
      ).rejects.toThrow(/row-level security/);
    });

    it('keeps the audit log append-only for the application role', async () => {
      await expect(app.$executeRawUnsafe(`UPDATE audit_logs SET action = 'tampered'`)).rejects.toThrow(/permission denied/);
      await expect(app.$executeRawUnsafe(`DELETE FROM audit_logs`)).rejects.toThrow(/permission denied/);
    });
  });
});
