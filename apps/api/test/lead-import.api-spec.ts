import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `95${String(10_000_000 + ++seq * 7919).slice(-8)}`;

type Org = Awaited<ReturnType<typeof newOrg>>;

async function project(t: TestApp, token: string, name: string) {
  const co = await t
    .http()
    .post(`${api}/companies`)
    .auth(token, bearer)
    .send({ name: `${name} Co` })
    .expect(201);
  const p = await t.http().post(`${api}/projects`).auth(token, bearer).send({ companyId: co.body.data.id, name, city: 'Pune' }).expect(201);
  return p.body.data.id as string;
}

describe('CSV lead import', () => {
  let t: TestApp;
  let org: Org;
  let riverside: string;
  let greenValley: string;
  const tk: Record<string, string> = {};
  const mid: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'imp');
    tk.owner = org.token;
    for (const [name, role] of [
      ['marketing', 'marketing_manager'],
      ['exec', 'sales_executive'],
      ['finance', 'finance'],
    ]) {
      const m = await addMember(t, org.token, 'imp', [role], `${name}@imp.test`);
      tk[name] = m.token;
      mid[name] = m.membershipId;
    }
    riverside = await project(t, org.token, 'Riverside Heights');
    greenValley = await project(t, org.token, 'Green Valley Villas');
  });
  afterAll(() => t.close());

  const run = (token: string, rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    t
      .http()
      .post(`${api}/leads/import`)
      .auth(token, bearer)
      // The import endpoint allows 10 calls a minute per address; each test call uses its own.
      .set('X-Forwarded-For', `198.51.100.${(++seq % 250) + 1}`)
      .send({
        fileName: 'export.csv',
        defaults: { source: 'PORTAL_99ACRES', projectId: riverside, campaign: 'Dec export' },
        rows,
        ...extra,
      });

  it('imports rows with per-row results, mapping sources, projects and owners by name', async () => {
    const [a, b] = [phone(), phone()];
    const res = await run(tk.marketing, [
      { name: 'Anil Rao', phone: a, email: 'anil@example.com', message: '2 BHK' },
      {
        name: 'Bina Shah',
        phone: b,
        source: 'Magic Bricks',
        project: 'green valley villas',
        ownerEmail: 'EXEC@imp.test',
        consent: 'Yes',
        campaign: 'Villa push',
      },
    ]).expect(200);
    expect(res.body.data).toMatchObject({ dryRun: false, total: 2, created: 2, repeated: 0, rejected: 0 });
    const [ra, rb] = res.body.data.results;
    expect(ra).toMatchObject({ row: 1, status: 'CREATED' });

    const leadA = (await t.http().get(`${api}/leads/${ra.leadId}`).auth(tk.owner, bearer).expect(200)).body.data;
    expect(leadA).toMatchObject({
      source: 'PORTAL_99ACRES',
      sourceDetail: 'Import: export.csv',
      campaign: 'Dec export',
      project: { id: riverside },
      owner: null,
      requirements: '2 BHK',
      contact: { consent: { call: true, whatsapp: false } },
    });
    const leadB = (await t.http().get(`${api}/leads/${rb.leadId}`).auth(tk.exec, bearer).expect(200)).body.data;
    expect(leadB).toMatchObject({
      source: 'PORTAL_MAGICBRICKS',
      campaign: 'Villa push',
      project: { id: greenValley },
      owner: { id: mid.exec },
      contact: { consent: { whatsapp: true, sms: true, email: true } },
    });
    expect(leadB.nextFollowUpAt).toBeNull();

    const tl = await t.http().get(`${api}/leads/${ra.leadId}/activities`).auth(tk.owner, bearer).expect(200);
    expect(tl.body.data.at(-1)).toMatchObject({
      type: 'CREATED',
      origin: 'HUMAN',
      actor: { id: mid.marketing },
      data: { importId: res.body.data.id, importRow: '1' },
    });

    const report = await t.http().get(`${api}/lead-imports/${res.body.data.id}`).auth(tk.marketing, bearer).expect(200);
    expect(report.body.data).toMatchObject({ fileName: 'export.csv', total: 2, created: 2, results: res.body.data.results });
    const audit = await t.http().get(`${api}/audit-logs?entityId=${res.body.data.id}`).auth(tk.owner, bearer).expect(200);
    expect(audit.body.data[0]).toMatchObject({ action: 'lead.imported' });
  });

  it('reads budget and unit type columns, keeping what it cannot read in the requirement (F-07)', async () => {
    const ut = (
      await t
        .http()
        .post(`${api}/projects/${riverside}/unit-types`)
        .auth(tk.owner, bearer)
        .send({ name: '3 BHK', category: 'APARTMENT' })
        .expect(201)
    ).body.data.id;
    const rows = [
      { name: 'Chetan Iyer', phone: phone(), budget: '1.1 - 1.25 Cr', unitType: '3 bhk' },
      { name: 'Divya Menon', phone: phone(), budget: '85 L', unitType: '2 BHK', project: 'Green Valley Villas' },
      { name: 'Esha Kapoor', phone: phone(), budget: 'flexible', unitType: 'Penthouse', message: 'Sea view' },
    ];
    const res = await run(tk.marketing, rows, { fileName: 'budget-export.csv' }).expect(200);
    expect(res.body.data).toMatchObject({ created: 3, rejected: 0 });
    const get = async (i: number) =>
      (await t.http().get(`${api}/leads/${res.body.data.results[i].leadId}`).auth(tk.owner, bearer).expect(200)).body.data;
    expect(await get(0)).toMatchObject({ budgetMinMinor: '1100000000', budgetMaxMinor: '1250000000', preferredUnitType: { id: ut } });
    // No "2 BHK" unit type in Green Valley: read as bedrooms.
    expect(await get(1)).toMatchObject({ budgetMinMinor: null, budgetMaxMinor: '850000000', preferredUnitType: null, bedrooms: 2 });
    expect(await get(2)).toMatchObject({
      budgetMaxMinor: null,
      bedrooms: null,
      requirements: 'Sea view\nBudget: flexible\nUnit type: Penthouse',
    });
  });

  it('reports bad rows and still imports the good ones', async () => {
    const good = phone();
    const res = await run(tk.marketing, [
      { name: 'Good Row', phone: good },
      { name: '', phone: '' },
      { name: 'Bad Phone', phone: '12345' },
      {
        name: 'Bad Bits',
        phone: phone(),
        email: 'not-an-email',
        source: 'Hoarding',
        project: 'Nowhere',
        ownerEmail: 'finance@imp.test',
        consent: 'maybe',
      },
    ]).expect(200);
    expect(res.body.data).toMatchObject({ total: 4, created: 1, rejected: 3 });
    const [, empty, badPhone, bits] = res.body.data.results;
    expect(empty).toMatchObject({ row: 2, status: 'REJECTED', reason: 'name is empty; phone is empty' });
    expect(badPhone.reason).toBe('phone "12345" is not a valid number');
    expect(bits.reason.split('; ')).toEqual([
      'email "not-an-email" is not valid',
      'source "Hoarding" is not recognised',
      'project "Nowhere" does not exist',
      'owner "finance@imp.test" is not an active member who can work leads',
      'consent "maybe" should be yes or no',
    ]);
  });

  it('turns known people and repeats within the file into repeat inquiries, keeping the first source', async () => {
    const p = phone();
    await t
      .http()
      .post(`${api}/leads`)
      .auth(tk.exec, bearer)
      .send({ source: 'WALK_IN', projectId: riverside, contact: { fullName: 'Known', phone: p } })
      .expect(201);
    const q = phone();
    const res = await run(tk.marketing, [
      { name: 'Known Again', phone: `+91 ${p}` },
      { name: 'New Twice', phone: q },
      { name: 'New Twice', phone: q },
      { name: 'Other Project', phone: q, project: 'Green Valley Villas' },
    ]).expect(200);
    expect(res.body.data.results.map((r: { status: string }) => r.status)).toEqual(['REPEAT', 'CREATED', 'REPEAT', 'CREATED']);
    const known = (await t.http().get(`${api}/leads/${res.body.data.results[0].leadId}`).auth(tk.exec, bearer).expect(200)).body.data;
    expect(known.source).toBe('WALK_IN');
  });

  it('previews a file without saving anything', async () => {
    const p = phone();
    const before = await ownerTx(t, (tx) => tx.lead.count());
    const res = await run(
      tk.marketing,
      [
        { name: 'Preview', phone: p },
        { name: 'Preview', phone: p },
        { name: 'X', phone: '1' },
      ],
      { dryRun: true },
    ).expect(200);
    expect(res.body.data).toMatchObject({ id: null, dryRun: true, created: 1, repeated: 1, rejected: 1 });
    expect(res.body.data.results[1].reason).toBe('same person as row 1');
    expect(await ownerTx(t, (tx) => tx.lead.count())).toBe(before);
    expect(await ownerTx(t, (tx) => tx.leadImport.count({ where: { fileName: 'export.csv', total: 3 } }))).toBe(0);
  });

  it('checks the defaults and the file size', async () => {
    expect(
      (await run(tk.marketing, [{ name: 'A', phone: phone() }], { defaults: { source: 'WEBSITE', ownerId: mid.finance } }).expect(422)).body
        .code,
    ).toBe('INVALID_OWNER');
    expect(
      (
        await run(tk.marketing, [{ name: 'A', phone: phone() }], {
          defaults: { source: 'WEBSITE', projectId: '01a00000-0000-7000-8000-000000000000' },
        }).expect(422)
      ).body.code,
    ).toBe('UNKNOWN_PROJECT');
    await run(tk.marketing, [{ name: 'A', phone: phone() }], { defaults: { source: 'NOT_A_SOURCE' } }).expect(400);
    await run(tk.marketing, []).expect(400);
    await run(
      tk.marketing,
      Array.from({ length: 2001 }, () => ({ name: 'A', phone: '1' })),
    ).expect(400);
  });

  it('lists who imported leads can go to', async () => {
    const res = await t.http().get(`${api}/lead-imports/owners`).auth(tk.marketing, bearer).expect(200);
    const ids = res.body.data.map((m: { id: string }) => m.id);
    expect(ids).toContain(mid.exec);
    expect(ids).not.toContain(mid.finance);
    expect(res.body.data[0]).toEqual({ id: expect.any(String), fullName: expect.any(String), email: expect.any(String) });
  });

  it('lists imports newest first', async () => {
    const list = await t.http().get(`${api}/lead-imports`).auth(tk.marketing, bearer).expect(200);
    expect(list.body.data.length).toBeGreaterThanOrEqual(3);
    expect(list.body.data[0]).not.toHaveProperty('results');
  });

  describe('tenant isolation', () => {
    let other: Org;
    let theirImport: string;
    beforeAll(async () => {
      other = await newOrg(t, 'imp-other');
      theirImport = (
        await t
          .http()
          .post(`${api}/leads/import`)
          .auth(other.token, bearer)
          .send({ fileName: 'theirs.csv', defaults: { source: 'WEBSITE' }, rows: [{ name: 'Theirs', phone: phone() }] })
          .expect(200)
      ).body.data.id;
    });

    it('hides another organization’s imports', async () => {
      await t.http().get(`${api}/lead-imports/${theirImport}`).auth(tk.owner, bearer).expect(404);
      const list = await t.http().get(`${api}/lead-imports?limit=200`).auth(tk.owner, bearer).expect(200);
      expect(JSON.stringify(list.body)).not.toContain(theirImport);
    });

    it('never matches another organization’s projects, members or contacts', async () => {
      const theirProject = await project(t, other.token, 'Their Towers');
      const p = phone();
      await t
        .http()
        .post(`${api}/leads`)
        .auth(other.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Shared', phone: p } })
        .expect(201);
      const res = await run(
        tk.marketing,
        [
          { name: 'Shared', phone: p, project: '' },
          { name: 'X', phone: phone(), project: 'Their Towers' },
          { name: 'Y', phone: phone(), ownerEmail: other.ownerEmail },
        ],
        { defaults: { source: 'WEBSITE' } },
      ).expect(200);
      expect(res.body.data.results.map((r: { status: string }) => r.status)).toEqual(['CREATED', 'REJECTED', 'REJECTED']);
      expect(
        (await run(tk.marketing, [{ name: 'Z', phone: phone() }], { defaults: { source: 'WEBSITE', projectId: theirProject } }).expect(422))
          .body.code,
      ).toBe('UNKNOWN_PROJECT');
    });
  });
});

describe('Lead import authorization matrix', () => {
  let t: TestApp;
  let importId: string;
  const tokens = new Map<string, string>();
  const calls: { name: string; perm: PermissionKey; run: (tk: string) => Promise<number> }[] = [
    {
      name: 'POST /leads/import',
      perm: 'lead:import',
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/leads/import`)
            .set('X-Forwarded-For', `192.0.2.${(++seq % 250) + 1}`)
            .auth(tk, bearer)
            .send({ fileName: 'm.csv', dryRun: true, defaults: { source: 'WEBSITE' }, rows: [{ name: 'A', phone: phone() }] })
        ).status,
    },
    {
      name: 'GET /lead-imports',
      perm: 'lead:import',
      run: async (tk) => (await t.http().get(`${api}/lead-imports`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /lead-imports/owners',
      perm: 'lead:import',
      run: async (tk) => (await t.http().get(`${api}/lead-imports/owners`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /lead-imports/:id',
      perm: 'lead:import',
      run: async (tk) => (await t.http().get(`${api}/lead-imports/${importId}`).auth(tk, bearer)).status,
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'imp-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'imp-matrix', [role.key], `${role.key}@imp-matrix.test`)).token);
    }
    importId = (
      await t
        .http()
        .post(`${api}/leads/import`)
        .set('X-Forwarded-For', `192.0.2.${(++seq % 250) + 1}`)
        .auth(owner.token, bearer)
        .send({ fileName: 'o.csv', defaults: { source: 'WEBSITE' }, rows: [{ name: 'A', phone: phone() }] })
        .expect(200)
    ).body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, role.permissions.includes(call.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
    const status = await calls.find((c) => c.name === callName)!.run(tokens.get(roleKey)!);
    if (allowed) expect(status).toBeLessThan(400);
    else expect(status).toBe(403);
  });
});
