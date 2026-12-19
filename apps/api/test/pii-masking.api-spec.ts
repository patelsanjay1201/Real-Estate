import { addMember, createTestApp, newOrg, resetDatabase, TestApp } from './harness';

const api = '/api/v1';
const bearer = { type: 'bearer' as const };
const PHONE = '+919812345678';
const EMAIL = 'rahul.sharma@gmail.com';

/** Design section 4: phone and email are masked unless the member holds customer:pii:read; Marketing Manager sees them masked. */
describe('Customer phone and email masking', () => {
  let t: TestApp;
  const tk: Record<string, string> = {};
  const mid: Record<string, string> = {};
  let leadId: string;

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const org = await newOrg(t, 'pii');
    tk.owner = org.token;
    for (const [name, role] of [
      ['marketing', 'marketing_manager'],
      ['head', 'sales_head'],
      ['exec', 'sales_executive'],
    ]) {
      const m = await addMember(t, org.token, 'pii', [role], `${name}@pii.test`);
      tk[name] = m.token;
      mid[name] = m.membershipId;
    }
    // Company-scoped roles need a branch to see colleagues' leads.
    const company = await t.http().post(`${api}/companies`).auth(tk.owner, bearer).send({ name: 'PII Homes' }).expect(201);
    const branch = await t
      .http()
      .post(`${api}/branches`)
      .auth(tk.owner, bearer)
      .send({ companyId: company.body.data.id, name: 'Pune' })
      .expect(201);
    for (const who of ['marketing', 'head', 'exec']) {
      await t.http().patch(`${api}/members/${mid[who]}`).auth(tk.owner, bearer).send({ branchId: branch.body.data.id }).expect(200);
    }
    const lead = await t
      .http()
      .post(`${api}/leads`)
      .auth(tk.exec, bearer)
      .send({ source: 'WEBSITE', contact: { fullName: 'Rahul Sharma', phone: PHONE, email: EMAIL, altPhone: '+919811112222' } })
      .expect(201);
    leadId = lead.body.data.id;
  });
  afterAll(() => t.close());

  it('gives every system role the permission except Marketing Manager', async () => {
    const roles = await t.http().get(`${api}/roles`).auth(tk.owner, bearer).expect(200);
    const holders = (roles.body.data as { key: string; isSystem?: boolean; permissions: string[] }[])
      .filter((r) => r.permissions.includes('customer:pii:read'))
      .map((r) => r.key);
    expect(holders).not.toContain('marketing_manager');
    expect(holders).toEqual(
      expect.arrayContaining(['org_owner', 'org_admin', 'sales_head', 'sales_executive', 'presales', 'finance', 'crm_executive']),
    );
  });

  it('masks phone, alternate phone and email for the Marketing Manager on the lead, the list and the board', async () => {
    const one = await t.http().get(`${api}/leads/${leadId}`).auth(tk.marketing, bearer).expect(200);
    expect(one.body.data.contact).toMatchObject({
      phone: '+91*******678',
      email: 'r***@gmail.com',
      altPhone: '+91*******222',
      masked: true,
    });
    const list = await t.http().get(`${api}/leads`).auth(tk.marketing, bearer).expect(200);
    const row = list.body.data.find((l: { id: string }) => l.id === leadId);
    expect(row.contact.phone).toBe('+91*******678');
    const board = await t.http().get(`${api}/leads/board`).auth(tk.marketing, bearer).expect(200);
    const onBoard = board.body.data
      .flatMap((c: { leads: { id: string; contact: { email: string } }[] }) => c.leads)
      .find((l: { id: string }) => l.id === leadId);
    expect(onBoard.contact.email).toBe('r***@gmail.com');
    expect(JSON.stringify(list.body)).not.toContain('9812345678');
  });

  it('shows full details to sales roles', async () => {
    for (const who of ['head', 'exec', 'owner']) {
      const res = await t.http().get(`${api}/leads/${leadId}`).auth(tk[who], bearer).expect(200);
      expect(res.body.data.contact).toMatchObject({ phone: PHONE, email: EMAIL, masked: false });
    }
  });

  it('masks the phone on tasks too', async () => {
    const task = await t
      .http()
      .post(`${api}/tasks`)
      .auth(tk.marketing, bearer)
      .send({ title: 'Check campaign of this lead', leadId, dueAt: new Date(Date.now() + 86_400_000).toISOString() })
      .expect(201);
    expect(task.body.data.lead.phone).toBe('+91*******678');
    const list = await t.http().get(`${api}/tasks`).auth(tk.marketing, bearer).expect(200);
    expect(JSON.stringify(list.body)).not.toContain('9812345678');
  });

  it('follows the permission on custom roles, and a masked member cannot overwrite contact details', async () => {
    const make = (key: string, permissions: string[]) =>
      t.http().post(`${api}/roles`).auth(tk.owner, bearer).send({ key, name: key, scope: 'ORGANIZATION', permissions }).expect(201);
    await make('caller_masked', ['lead:read', 'lead:update']);
    await make('caller_full', ['lead:read', 'lead:update', 'customer:pii:read']);
    const masked = await addMember(t, tk.owner, 'pii', ['caller_masked'], 'masked@pii.test');
    const full = await addMember(t, tk.owner, 'pii', ['caller_full'], 'full@pii.test');

    const a = await t.http().get(`${api}/leads/${leadId}`).auth(masked.token, bearer).expect(200);
    expect(a.body.data.contact.phone).toBe('+91*******678');
    const b = await t.http().get(`${api}/leads/${leadId}`).auth(full.token, bearer).expect(200);
    expect(b.body.data.contact.phone).toBe(PHONE);

    await t.http().patch(`${api}/leads/${leadId}/contact`).auth(masked.token, bearer).send({ phone: '+91*******678' }).expect(403);
    // Other contact fields can still be changed.
    const ok = await t.http().patch(`${api}/leads/${leadId}/contact`).auth(masked.token, bearer).send({ city: 'Pune' }).expect(200);
    expect(ok.body.data).toMatchObject({ city: 'Pune', phone: '+91*******678' });
    const real = await t.http().get(`${api}/leads/${leadId}`).auth(tk.exec, bearer).expect(200);
    expect(real.body.data.contact.phone).toBe(PHONE);
  });

  it('still finds a lead by its real phone number for a masked member', async () => {
    const res = await t.http().get(`${api}/leads`).query({ q: '9812345678' }).auth(tk.marketing, bearer).expect(200);
    expect(res.body.data.map((l: { id: string }) => l.id)).toContain(leadId);
  });
});
