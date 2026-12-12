import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let n = 0;
const uniq = (p: string) => `${p}-${++n}-${Math.random().toString(36).slice(2, 6)}`;

interface Fixture {
  companyId: string;
  projectId: string;
  towerId: string;
  unitTypeId: string;
}

async function setupProject(t: TestApp, token: string, name = 'Skyline Residency'): Promise<Fixture> {
  const company = await t
    .http()
    .post(`${api}/companies`)
    .auth(token, bearer)
    .send({ name: uniq('Co') })
    .expect(201);
  const project = await t
    .http()
    .post(`${api}/projects`)
    .auth(token, bearer)
    .send({ companyId: company.body.data.id, name, city: 'Pune', status: 'LAUNCHED' })
    .expect(201);
  const pid = project.body.data.id;
  const tower = await t.http().post(`${api}/projects/${pid}/towers`).auth(token, bearer).send({ name: 'A', floors: 20 }).expect(201);
  const ut = await t
    .http()
    .post(`${api}/projects/${pid}/unit-types`)
    .auth(token, bearer)
    .send({ name: '2 BHK', category: 'APARTMENT', bedrooms: 2 })
    .expect(201);
  return { companyId: company.body.data.id, projectId: pid, towerId: tower.body.data.id, unitTypeId: ut.body.data.id };
}

async function newUnit(t: TestApp, token: string, f: Fixture): Promise<string> {
  const res = await t
    .http()
    .post(`${api}/projects/${f.projectId}/units`)
    .auth(token, bearer)
    .send({ unitNumber: uniq('U'), unitTypeId: f.unitTypeId, towerId: f.towerId, floor: 3, carpetAreaSqft: '850.50' })
    .expect(201);
  return res.body.data.id;
}

describe('Projects and inventory', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let f: Fixture;
  const tk: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'inv');
    tk.owner = org.token;
    for (const r of ['org_admin', 'sales_head', 'sales_executive', 'marketing_manager']) {
      tk[r] = (await addMember(t, org.token, 'inv', [r], `${r}@inv.test`)).token;
    }
    tk.exec2 = (await addMember(t, org.token, 'inv', ['sales_executive'], `exec2@inv.test`)).token;
    f = await setupProject(t, org.token);
  });
  afterAll(() => t.close());

  describe('projects', () => {
    it('only moves project status forward', async () => {
      await t.http().patch(`${api}/projects/${f.projectId}`).auth(tk.owner, bearer).send({ status: 'READY_TO_MOVE' }).expect(200);
      const back = await t.http().patch(`${api}/projects/${f.projectId}`).auth(tk.owner, bearer).send({ status: 'PRE_LAUNCH' }).expect(422);
      expect(back.body.code).toBe('INVALID_PROJECT_TRANSITION');
    });

    it('rejects a duplicate project name in the organization', async () => {
      const res = await t
        .http()
        .post(`${api}/projects`)
        .auth(tk.owner, bearer)
        .send({ companyId: f.companyId, name: 'Skyline Residency', city: 'Pune' });
      expect(res.status).toBe(409);
    });

    it('rejects a tower or unit type from another project', async () => {
      const other = await setupProject(t, tk.owner, 'Other Project');
      const res = await t
        .http()
        .post(`${api}/projects/${f.projectId}/units`)
        .auth(tk.owner, bearer)
        .send({ unitNumber: 'X-1', unitTypeId: f.unitTypeId, towerId: other.towerId, carpetAreaSqft: '500' })
        .expect(422);
      expect(res.body.code).toBe('TOWER_NOT_IN_PROJECT');
      const res2 = await t
        .http()
        .post(`${api}/projects/${f.projectId}/units`)
        .auth(tk.owner, bearer)
        .send({ unitNumber: 'X-2', unitTypeId: other.unitTypeId, carpetAreaSqft: '500' })
        .expect(422);
      expect(res2.body.code).toBe('UNIT_TYPE_NOT_IN_PROJECT');
    });

    it('summarises inventory by status and unit type', async () => {
      const res = await t.http().get(`${api}/projects/${f.projectId}/inventory-summary`).auth(tk.owner, bearer).expect(200);
      expect(res.body.data).toHaveProperty('total');
      expect(res.body.data.byUnitType[0].name).toBe('2 BHK');
    });
  });

  describe('holds', () => {
    it('lets exactly one of many simultaneous holds succeed', async () => {
      const unitId = await newUnit(t, tk.owner, f);
      const attempts = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          t
            .http()
            .post(`${api}/units/${unitId}/holds`)
            .auth(i % 2 ? tk.sales_executive : tk.exec2, bearer)
            .send({ hours: 2 }),
        ),
      );
      const codes = attempts.map((r) => r.status).sort();
      expect(codes.filter((c) => c === 201)).toHaveLength(1);
      expect(codes.filter((c) => c === 409)).toHaveLength(9);
      const active = await ownerTx(t, (tx) => tx.unitHold.count({ where: { unitId, status: 'ACTIVE' } }));
      expect(active).toBe(1);
      const unit = await t.http().get(`${api}/units/${unitId}`).auth(tk.owner, bearer).expect(200);
      expect(unit.body.data.status).toBe('HELD');
      expect(unit.body.data.activeHold).not.toBeNull();
    });

    it('caps hold length at HOLD_MAX_HOURS', async () => {
      const unitId = await newUnit(t, tk.owner, f);
      const res = await t.http().post(`${api}/units/${unitId}/holds`).auth(tk.sales_executive, bearer).send({ hours: 200 }).expect(422);
      expect(res.body.code).toBe('HOLD_TOO_LONG');
    });

    it('expires a hold once its time has passed', async () => {
      const unitId = await newUnit(t, tk.owner, f);
      const hold = await t.http().post(`${api}/units/${unitId}/holds`).auth(tk.sales_executive, bearer).send({ hours: 1 }).expect(201);
      await ownerTx(t, (tx) => tx.unitHold.update({ where: { id: hold.body.data.id }, data: { expiresAt: new Date(Date.now() - 1000) } }));
      const unit = await t.http().get(`${api}/units/${unitId}`).auth(tk.sales_executive, bearer).expect(200);
      expect(unit.body.data.status).toBe('AVAILABLE');
      expect(unit.body.data.activeHold).toBeNull();
      const h = await ownerTx(t, (tx) => tx.unitHold.findUniqueOrThrow({ where: { id: hold.body.data.id } }));
      expect(h.status).toBe('EXPIRED');
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'unit.hold_expired', entityId: unitId } }));
      expect(audit?.actorType).toBe('SYSTEM');
      // and someone else can now hold it
      await t.http().post(`${api}/units/${unitId}/holds`).auth(tk.exec2, bearer).send({ hours: 1 }).expect(201);
    });

    it('lets only the holder or an inventory manager release a hold', async () => {
      const unitId = await newUnit(t, tk.owner, f);
      const hold = await t.http().post(`${api}/units/${unitId}/holds`).auth(tk.sales_executive, bearer).send({}).expect(201);
      await t.http().delete(`${api}/units/${unitId}/holds/${hold.body.data.id}`).auth(tk.exec2, bearer).expect(403);
      await t.http().delete(`${api}/units/${unitId}/holds/${hold.body.data.id}`).auth(tk.sales_executive, bearer).expect(200);
      const again = await t.http().delete(`${api}/units/${unitId}/holds/${hold.body.data.id}`).auth(tk.sales_executive, bearer).expect(422);
      expect(again.body.code).toBe('HOLD_NOT_ACTIVE');
      const unit = await t.http().get(`${api}/units/${unitId}`).auth(tk.owner, bearer).expect(200);
      expect(unit.body.data.status).toBe('AVAILABLE');

      const hold2 = await t.http().post(`${api}/units/${unitId}/holds`).auth(tk.exec2, bearer).send({}).expect(201);
      await t.http().delete(`${api}/units/${unitId}/holds/${hold2.body.data.id}`).auth(tk.org_admin, bearer).expect(200);
    });
  });

  describe('unit status and edits', () => {
    it('blocks and unblocks an available unit, with a reason', async () => {
      const unitId = await newUnit(t, tk.owner, f);
      await t.http().post(`${api}/units/${unitId}/block`).auth(tk.owner, bearer).send({}).expect(400);
      const b = await t.http().post(`${api}/units/${unitId}/block`).auth(tk.owner, bearer).send({ reason: 'Owner quota' }).expect(200);
      expect(b.body.data).toMatchObject({ status: 'BLOCKED', blockedReason: 'Owner quota' });
      const hold = await t.http().post(`${api}/units/${unitId}/holds`).auth(tk.sales_executive, bearer).send({}).expect(409);
      expect(hold.body.code).toBe('UNIT_NOT_AVAILABLE');
      const u = await t.http().post(`${api}/units/${unitId}/unblock`).auth(tk.owner, bearer).expect(200);
      expect(u.body.data).toMatchObject({ status: 'AVAILABLE', blockedReason: null });
    });

    it('rejects an edit made against a stale version', async () => {
      const unitId = await newUnit(t, tk.owner, f);
      const ok = await t
        .http()
        .patch(`${api}/units/${unitId}`)
        .auth(tk.owner, bearer)
        .set('If-Match', '"0"')
        .send({ facing: 'East' })
        .expect(200);
      expect(ok.body.data.version).toBe(1);
      const stale = await t
        .http()
        .patch(`${api}/units/${unitId}`)
        .auth(tk.owner, bearer)
        .set('If-Match', '0')
        .send({ facing: 'West' })
        .expect(412);
      expect(stale.body.code).toBe('STALE_VERSION');
    });

    it('locks booked units against edits and repricing', async () => {
      const unitId = await newUnit(t, tk.owner, f);
      await ownerTx(t, (tx) => tx.unit.update({ where: { id: unitId }, data: { status: 'BOOKED' } }));
      const res = await t.http().patch(`${api}/units/${unitId}`).auth(tk.owner, bearer).send({ facing: 'North' }).expect(422);
      expect(res.body.code).toBe('UNIT_LOCKED');
      const pl = await t
        .http()
        .post(`${api}/projects/${f.projectId}/price-lists`)
        .auth(tk.org_admin, bearer)
        .send({ name: 'Q1', items: [{ unitId, priceMinor: '100000000' }] })
        .expect(422);
      expect(pl.body.code).toBe('UNIT_LOCKED');
    });

    it('enforces positive area in the database, not just the API', async () => {
      const unitId = await newUnit(t, tk.owner, f);
      await expect(ownerTx(t, (tx) => tx.$executeRaw`UPDATE units SET carpet_area_sqft = 0 WHERE id = ${unitId}::uuid`)).rejects.toThrow();
    });
  });

  describe('import', () => {
    it('reports every bad row and writes nothing', async () => {
      const before = await ownerTx(t, (tx) => tx.unit.count({ where: { projectId: f.projectId } }));
      const res = await t
        .http()
        .post(`${api}/projects/${f.projectId}/units/import`)
        .auth(tk.owner, bearer)
        .send({
          rows: [
            { unitNumber: 'I-101', unitType: '2 bhk', tower: 'A', floor: '1', carpetAreaSqft: '700' },
            { unitNumber: 'I-101', unitType: '2 BHK', carpetAreaSqft: '700' },
            { unitNumber: 'I-102', unitType: 'Penthouse', carpetAreaSqft: '700' },
            { unitNumber: 'I-103', unitType: '2 BHK', tower: 'Z', carpetAreaSqft: '-5' },
            { unitNumber: 'I-104', unitType: '2 BHK', floor: '1.5', carpetAreaSqft: '700' },
          ],
        })
        .expect(422);
      expect(res.body.code).toBe('IMPORT_INVALID');
      const fields = res.body.errors.map((e: { row: number; field: string }) => `${e.row}:${e.field}`);
      expect(fields).toEqual(expect.arrayContaining(['2:unitNumber', '3:unitType', '4:tower', '4:carpetAreaSqft', '5:floor']));
      expect(fields).not.toContain('1:unitNumber');
      const after = await ownerTx(t, (tx) => tx.unit.count({ where: { projectId: f.projectId } }));
      expect(after).toBe(before);
    });

    it('imports valid rows, matching names without regard to case', async () => {
      const res = await t
        .http()
        .post(`${api}/projects/${f.projectId}/units/import`)
        .auth(tk.owner, bearer)
        .send({
          rows: [
            { unitNumber: 'J-101', unitType: '2 bhk', tower: 'a', floor: '1', carpetAreaSqft: '700.25', facing: 'East' },
            { unitNumber: 'J-102', unitType: '2 BHK', carpetAreaSqft: '710' },
          ],
        })
        .expect(200);
      expect(res.body.data.imported).toBe(2);
      const dup = await t
        .http()
        .post(`${api}/projects/${f.projectId}/units/import`)
        .auth(tk.owner, bearer)
        .send({ rows: [{ unitNumber: 'j-101', unitType: '2 BHK', carpetAreaSqft: '700' }] })
        .expect(422);
      expect(dup.body.errors[0].message).toMatch(/already exists/);
    });
  });

  describe('price lists (maker-checker)', () => {
    it('applies prices only after a different person approves', async () => {
      const u1 = await newUnit(t, tk.owner, f);
      const u2 = await newUnit(t, tk.owner, f);
      const created = await t
        .http()
        .post(`${api}/projects/${f.projectId}/price-lists`)
        .auth(tk.org_admin, bearer)
        .send({
          name: 'Launch prices',
          items: [
            { unitId: u1, priceMinor: '750000000' },
            { unitId: u2, priceMinor: '812345600' },
          ],
        })
        .expect(201);
      const id = created.body.data.id;
      expect(created.body.data.status).toBe('DRAFT');

      const early = await t.http().post(`${api}/price-lists/${id}/approve`).auth(tk.sales_head, bearer).expect(422);
      expect(early.body.code).toBe('INVALID_PRICE_LIST_TRANSITION');
      await t.http().post(`${api}/price-lists/${id}/submit`).auth(tk.org_admin, bearer).expect(200);
      const editPending = await t
        .http()
        .patch(`${api}/price-lists/${id}/items`)
        .auth(tk.org_admin, bearer)
        .send({ items: [{ unitId: u1, priceMinor: '1' }] })
        .expect(422);
      expect(editPending.body.code).toBe('PRICE_LIST_NOT_EDITABLE');

      // The unit still has no price while approval is pending.
      let unit = await t.http().get(`${api}/units/${u1}`).auth(tk.owner, bearer).expect(200);
      expect(unit.body.data.listPriceMinor).toBeNull();

      const approved = await t.http().post(`${api}/price-lists/${id}/approve`).auth(tk.sales_head, bearer).expect(200);
      expect(approved.body.data.status).toBe('APPROVED');
      unit = await t.http().get(`${api}/units/${u2}`).auth(tk.sales_executive, bearer).expect(200);
      expect(unit.body.data.listPriceMinor).toBe('812345600');

      const changes = await ownerTx(t, (tx) =>
        tx.auditLog.findMany({ where: { action: 'unit.price_changed', entityId: { in: [u1, u2] } } }),
      );
      expect(changes).toHaveLength(2);
      expect(changes.find((c) => c.entityId === u2)?.after).toMatchObject({ listPriceMinor: '812345600', priceListId: id });

      const detail = await t.http().get(`${api}/price-lists/${id}`).auth(tk.sales_executive, bearer).expect(200);
      expect(detail.body.data.items).toHaveLength(2);
    });

    it('stops the preparer from approving their own list', async () => {
      const u = await newUnit(t, tk.owner, f);
      const pl = await t
        .http()
        .post(`${api}/projects/${f.projectId}/price-lists`)
        .auth(tk.owner, bearer)
        .send({ name: 'Self', items: [{ unitId: u, priceMinor: '500000000' }] })
        .expect(201);
      await t.http().post(`${api}/price-lists/${pl.body.data.id}/submit`).auth(tk.owner, bearer).expect(200);
      await t.http().post(`${api}/price-lists/${pl.body.data.id}/approve`).auth(tk.owner, bearer).expect(403);
    });

    it('needs a reason to reject, and a rejected list can be revised and resubmitted', async () => {
      const u = await newUnit(t, tk.owner, f);
      const pl = await t
        .http()
        .post(`${api}/projects/${f.projectId}/price-lists`)
        .auth(tk.org_admin, bearer)
        .send({ name: 'Revise', items: [{ unitId: u, priceMinor: '500000000' }] })
        .expect(201);
      const id = pl.body.data.id;
      await t.http().post(`${api}/price-lists/${id}/submit`).auth(tk.org_admin, bearer).expect(200);
      await t.http().post(`${api}/price-lists/${id}/reject`).auth(tk.sales_head, bearer).send({}).expect(400);
      const rej = await t
        .http()
        .post(`${api}/price-lists/${id}/reject`)
        .auth(tk.sales_head, bearer)
        .send({ reason: 'Too low' })
        .expect(200);
      expect(rej.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'Too low' });
      const revised = await t
        .http()
        .patch(`${api}/price-lists/${id}/items`)
        .auth(tk.org_admin, bearer)
        .send({ items: [{ unitId: u, priceMinor: '550000000' }] })
        .expect(200);
      expect(revised.body.data.status).toBe('DRAFT');
      await t.http().post(`${api}/price-lists/${id}/submit`).auth(tk.org_admin, bearer).expect(200);
    });

    it('rejects bad prices and duplicate units', async () => {
      const u = await newUnit(t, tk.owner, f);
      for (const priceMinor of ['0', '-5', '12.50', '1e9']) {
        await t
          .http()
          .post(`${api}/projects/${f.projectId}/price-lists`)
          .auth(tk.org_admin, bearer)
          .send({ name: 'Bad', items: [{ unitId: u, priceMinor }] })
          .expect(400);
      }
      const dup = await t
        .http()
        .post(`${api}/projects/${f.projectId}/price-lists`)
        .auth(tk.org_admin, bearer)
        .send({
          name: 'Dup',
          items: [
            { unitId: u, priceMinor: '1' },
            { unitId: u, priceMinor: '2' },
          ],
        })
        .expect(422);
      expect(dup.body.code).toBe('DUPLICATE_UNIT');
    });

    it('hides list prices from members without price:read', async () => {
      const list = await t.http().get(`${api}/units?projectId=${f.projectId}`).auth(tk.marketing_manager, bearer).expect(200);
      expect(list.body.data.length).toBeGreaterThan(0);
      for (const u of list.body.data) expect(u).not.toHaveProperty('listPriceMinor');
    });
  });

  describe('tenant isolation', () => {
    let other: Awaited<ReturnType<typeof newOrg>>;
    let of: Fixture;
    let otherUnit: string;
    let otherList: string;

    beforeAll(async () => {
      other = await newOrg(t, 'inv-other');
      of = await setupProject(t, other.token, 'Other Org Project');
      otherUnit = await newUnit(t, other.token, of);
      const pl = await t
        .http()
        .post(`${api}/projects/${of.projectId}/price-lists`)
        .auth(other.token, bearer)
        .send({ name: 'Theirs', items: [{ unitId: otherUnit, priceMinor: '100' }] })
        .expect(201);
      otherList = pl.body.data.id;
    });

    it('never lists another organization’s inventory', async () => {
      for (const path of ['projects', 'units']) {
        const res = await t.http().get(`${api}/${path}?limit=200`).auth(tk.owner, bearer).expect(200);
        const json = JSON.stringify(res.body);
        for (const id of [of.projectId, otherUnit]) expect(json).not.toContain(id);
      }
    });

    it.each([
      ['get', () => `projects/${of.projectId}`, undefined],
      ['patch', () => `projects/${of.projectId}`, { name: 'Hijack' }],
      ['get', () => `projects/${of.projectId}/towers`, undefined],
      ['post', () => `projects/${of.projectId}/towers`, { name: 'Z' }],
      ['patch', () => `towers/${of.towerId}`, { name: 'Z' }],
      ['patch', () => `unit-types/${of.unitTypeId}`, { name: 'Z' }],
      ['get', () => `projects/${of.projectId}/inventory-summary`, undefined],
      ['get', () => `units/${otherUnit}`, undefined],
      ['patch', () => `units/${otherUnit}`, { facing: 'X' }],
      ['post', () => `units/${otherUnit}/block`, { reason: 'Hijack' }],
      ['post', () => `units/${otherUnit}/holds`, {}],
      ['post', () => `projects/${of.projectId}/units`, 'NEW_UNIT'],
      ['get', () => `price-lists/${otherList}`, undefined],
      ['post', () => `price-lists/${otherList}/submit`, undefined],
    ] as const)('%s %s of another tenant returns 404', async (method, path, body) => {
      const payload = body === 'NEW_UNIT' ? { unitNumber: 'Z', unitTypeId: of.unitTypeId, carpetAreaSqft: '1' } : body;
      const res = await t.http()[method](`${api}/${path()}`).auth(tk.owner, bearer).send(payload);
      expect(res.status).toBe(404);
    });

    it('cannot attach another tenant’s unit type or unit', async () => {
      const r1 = await t
        .http()
        .post(`${api}/projects/${f.projectId}/units`)
        .auth(tk.owner, bearer)
        .send({ unitNumber: 'Z-1', unitTypeId: of.unitTypeId, carpetAreaSqft: '1' })
        .expect(422);
      expect(r1.body.code).toBe('UNIT_TYPE_NOT_IN_PROJECT');
      const r2 = await t
        .http()
        .post(`${api}/projects/${f.projectId}/price-lists`)
        .auth(tk.owner, bearer)
        .send({ name: 'Cross tenant', items: [{ unitId: otherUnit, priceMinor: '1' }] })
        .expect(422);
      expect(r2.body.code).toBe('UNIT_NOT_IN_PROJECT');
    });
  });
});

/** Every seeded role against every inventory endpoint, generated from the permission catalog. */
describe('Inventory authorization matrix', () => {
  let t: TestApp;
  let f: Fixture;
  let ownerToken: string;
  let adminToken: string;
  const tokens = new Map<string, string>();

  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const calls: Call[] = [
    { name: 'GET /projects', perm: 'project:read', run: async (tk) => (await t.http().get(`${api}/projects`).auth(tk, bearer)).status },
    {
      name: 'POST /projects',
      perm: 'project:manage',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/projects`)
            .auth(tk, bearer)
            .send({ companyId: f.companyId, name: uniq('P'), city: 'Pune' })
        ).status,
    },
    {
      name: 'PATCH /projects/:id',
      perm: 'project:manage',
      run: async (tk) => (await t.http().patch(`${api}/projects/${f.projectId}`).auth(tk, bearer).send({ description: 'x' })).status,
    },
    {
      name: 'GET /projects/:id/towers',
      perm: 'project:read',
      run: async (tk) => (await t.http().get(`${api}/projects/${f.projectId}/towers`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /projects/:id/towers',
      perm: 'project:manage',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/projects/${f.projectId}/towers`)
            .auth(tk, bearer)
            .send({ name: uniq('T') })
        ).status,
    },
    {
      name: 'POST /projects/:id/unit-types',
      perm: 'project:manage',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/projects/${f.projectId}/unit-types`)
            .auth(tk, bearer)
            .send({ name: uniq('UT'), category: 'APARTMENT' })
        ).status,
    },
    {
      name: 'GET /projects/:id/inventory-summary',
      perm: 'unit:read',
      run: async (tk) => (await t.http().get(`${api}/projects/${f.projectId}/inventory-summary`).auth(tk, bearer)).status,
    },
    { name: 'GET /units', perm: 'unit:read', run: async (tk) => (await t.http().get(`${api}/units`).auth(tk, bearer)).status },
    {
      name: 'POST /projects/:id/units',
      perm: 'unit:manage',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/projects/${f.projectId}/units`)
            .auth(tk, bearer)
            .send({ unitNumber: uniq('M'), unitTypeId: f.unitTypeId, carpetAreaSqft: '600' })
        ).status,
    },
    {
      name: 'POST /units/:id/block',
      perm: 'unit:manage',
      run: async (tk) => {
        const id = await newUnit(t, ownerToken, f);
        return (await t.http().post(`${api}/units/${id}/block`).auth(tk, bearer).send({ reason: 'Matrix' })).status;
      },
    },
    {
      name: 'POST /units/:id/holds',
      perm: 'unit:hold',
      run: async (tk) => {
        const id = await newUnit(t, ownerToken, f);
        return (await t.http().post(`${api}/units/${id}/holds`).auth(tk, bearer).send({ hours: 1 })).status;
      },
    },
    {
      name: 'GET /projects/:id/price-lists',
      perm: 'price:read',
      run: async (tk) => (await t.http().get(`${api}/projects/${f.projectId}/price-lists`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /projects/:id/price-lists',
      perm: 'price:manage',
      run: async (tk) => {
        const id = await newUnit(t, ownerToken, f);
        return (
          await t
            .http()
            .post(`${api}/projects/${f.projectId}/price-lists`)
            .auth(tk, bearer)
            .send({ name: 'Matrix list', items: [{ unitId: id, priceMinor: '100' }] })
        ).status;
      },
    },
    {
      name: 'POST /price-lists/:id/approve',
      perm: 'price:approve',
      run: async (tk) => {
        // Prepared and submitted by the admin, so the owner and sales head can approve it.
        const id = await newUnit(t, ownerToken, f);
        const pl = await t
          .http()
          .post(`${api}/projects/${f.projectId}/price-lists`)
          .auth(adminToken, bearer)
          .send({ name: 'Matrix list', items: [{ unitId: id, priceMinor: '100' }] })
          .expect(201);
        await t.http().post(`${api}/price-lists/${pl.body.data.id}/submit`).auth(adminToken, bearer).expect(200);
        return (await t.http().post(`${api}/price-lists/${pl.body.data.id}/approve`).auth(tk, bearer)).status;
      },
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'inv-matrix');
    ownerToken = owner.token;
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'inv-matrix', [role.key], `${role.key}@inv-matrix.test`)).token);
    }
    adminToken = tokens.get('org_admin')!;
    f = await setupProject(t, owner.token);
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, role.permissions.includes(call.perm)] as const));

  it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
    const status = await calls.find((c) => c.name === callName)!.run(tokens.get(roleKey)!);
    if (allowed) expect(status).toBeLessThan(400);
    else expect(status).toBe(403);
  });
});
