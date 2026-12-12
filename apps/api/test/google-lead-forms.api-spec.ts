import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9196${String(10_000_000 + ++seq * 7919).slice(-8)}`;

/** A lead as Google Ads posts it (https://developers.google.com/google-ads/webhook/docs/implementation). */
function googleLead(key: string, cols: Record<string, string>, extra: Record<string, unknown> = {}) {
  return {
    lead_id: `TeSter-${++seq}-${Date.now()}`,
    api_version: '1.0',
    form_id: 40000000001,
    campaign_id: 20000000001,
    adgroup_id: 30000000001,
    creative_id: 50000000001,
    gcl_id: 'EAIaIQobChMI-test',
    google_key: key,
    is_test: false,
    user_column_data: Object.entries(cols).map(([column_id, string_value]) => ({ column_id, string_value })),
    ...extra,
  };
}

describe('Google Ads lead forms', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: { membershipId: string; token: string };
  let src: { id: string; key: string };

  const post = (body: unknown) =>
    t
      .http()
      .post(`${api}/ingest/google-lead-forms`)
      .send(body as object);
  const leadsNamed = async (q: string, token = org.token) =>
    (
      await t
        .http()
        .get(`${api}/leads?q=${encodeURIComponent(q)}`)
        .auth(token, bearer)
        .expect(200)
    ).body.data;
  const intakes = async (sourceId: string, token = org.token) =>
    (await t.http().get(`${api}/intake-sources/${sourceId}/intakes`).auth(token, bearer).expect(200)).body.data;
  const intakeCount = () => ownerTx(t, (tx) => tx.leadIntake.count());

  async function newSource(token: string, body: Record<string, unknown> = {}) {
    const res = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(token, bearer)
      .send({ name: `Google form ${++seq}`, kind: 'GOOGLE_LEAD_FORM', channel: 'GOOGLE_ADS', ...body })
      .expect(201);
    return { id: res.body.data.id as string, key: res.body.key as string };
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'gads');
    other = await newOrg(t, 'gads-other');
    exec = await addMember(t, org.token, 'gads', ['sales_executive'], 'exec@gads.test');
    src = await newSource(org.token, { name: 'Diwali search ads', ownerId: exec.membershipId, campaign: 'Diwali 2026' });
  });
  afterAll(() => t.close());

  it('turns a lead into a CRM lead with the form’s answers, ad ids and call-back consent only', async () => {
    const ph = phone();
    const body = googleLead(src.key, {
      FIRST_NAME: 'Sneha',
      LAST_NAME: 'Patil',
      PHONE_NUMBER: ph,
      EMAIL: 'Sneha.P@Example.com',
      CITY: 'Nashik',
      BUDGET_RANGE: '60 to 80 lakh',
      'what_is_your_preferred_configuration?': '2 BHK',
    });
    const res = await post(body).expect(200);
    expect(res.body).toEqual({});

    const [lead] = await leadsNamed('Sneha Patil', exec.token);
    expect(lead).toMatchObject({
      source: 'GOOGLE_ADS',
      sourceDetail: 'Diwali search ads',
      campaign: 'Diwali 2026',
      owner: { id: exec.membershipId },
      requirements: 'Budget range: 60 to 80 lakh\nWhat is your preferred configuration?: 2 BHK',
      contact: {
        phone: ph,
        email: 'sneha.p@example.com',
        city: 'Nashik',
        consent: { call: true, whatsapp: false, sms: false, email: false },
      },
    });
    const [log] = await intakes(src.id);
    expect(log).toMatchObject({
      status: 'CREATED',
      leadId: lead.id,
      externalRef: `google:${body.lead_id}`,
      origin: 'google-ads',
      ad: { platform: 'google', formId: '40000000001', campaignId: '20000000001' },
    });
    const tl = await t.http().get(`${api}/leads/${lead.id}/activities`).auth(exec.token, bearer).expect(200);
    expect(tl.body.data.at(-1).data).toMatchObject({ google_campaign_id: '20000000001', gclid: 'EAIaIQobChMI-test' });
  });

  it('skips column entries of an unexpected shape', async () => {
    const body = googleLead(src.key, { FULL_NAME: 'Odd Columns', PHONE_NUMBER: phone() });
    body.user_column_data.push({ column_id: 'NOTE\u0007', string_value: 'x' }, { nope: 1 } as never, 'text' as never, {
      column_id: 'EMPTY',
      string_value: '',
    });
    await post(body).expect(200);
    const [lead] = await leadsNamed('Odd Columns');
    expect(lead.requirements).toBeNull();
  });

  it('handles a lead delivered twice once', async () => {
    const body = googleLead(src.key, { FULL_NAME: 'Twice Delivered', PHONE_NUMBER: phone() });
    await post(body).expect(200);
    const n = await intakeCount();
    await post(body).expect(200);
    expect(await intakeCount()).toBe(n);
    expect(await leadsNamed('Twice Delivered')).toHaveLength(1);
  });

  it('logs Google’s test data as a test and makes no lead', async () => {
    const body = googleLead(src.key, { FULL_NAME: 'Test Lead Person', PHONE_NUMBER: phone() }, { is_test: true });
    await post(body).expect(200);
    await post(body).expect(200);
    expect(await leadsNamed('Test Lead Person')).toHaveLength(0);
    const tests = await t.http().get(`${api}/intake-sources/${src.id}/intakes?status=TEST`).auth(org.token, bearer).expect(200);
    expect(tests.body.data).toHaveLength(1);
    expect(tests.body.data[0]).toMatchObject({ status: 'TEST', reason: 'Test data sent from Google Ads', leadId: null });
    const list = await t.http().get(`${api}/intake-sources`).auth(org.token, bearer).expect(200);
    expect(list.body.data.find((s: { id: string }) => s.id === src.id).last30Days.TEST).toBe(1);
  });

  it('refuses leads without a name, phone or lead id with a 4xx (not retried) and logs them', async () => {
    const noPhone = googleLead(src.key, { FULL_NAME: 'No Phone', EMAIL: 'np@example.com' });
    const r1 = await post(noPhone).expect(422);
    expect(r1.body.detail ?? r1.body.message).toContain('PHONE_NUMBER');
    await post(googleLead(src.key, { PHONE_NUMBER: phone() })).expect(422);
    await post(googleLead(src.key, { FULL_NAME: 'Bad Phone', PHONE_NUMBER: '000' })).expect(422);
    await post({ ...googleLead(src.key, { FULL_NAME: 'No Id', PHONE_NUMBER: phone() }), lead_id: undefined }).expect(422);
    const rejected = await t.http().get(`${api}/intake-sources/${src.id}/intakes?status=REJECTED`).auth(org.token, bearer).expect(200);
    expect(rejected.body.data.map((r: { reason: string }) => r.reason)).toEqual(
      expect.arrayContaining([
        'the form has no phone number column (PHONE_NUMBER)',
        'the form has no name column (FULL_NAME, or FIRST_NAME and LAST_NAME)',
        'phone: not a valid phone number',
        'lead_id is missing',
      ]),
    );
    expect(await leadsNamed('No Phone')).toHaveLength(0);
  });

  it('refuses a missing or wrong key, another kind of source and a switched-off source, storing nothing', async () => {
    const before = await intakeCount();
    expect(
      (await post({ ...googleLead('', { FULL_NAME: 'A', PHONE_NUMBER: phone() }), google_key: undefined }).expect(401)).body.code,
    ).toBe('KEY_REQUIRED');
    expect(
      (await post(googleLead('rk_not-a-real-key-at-all-000000000', { FULL_NAME: 'A', PHONE_NUMBER: phone() })).expect(401)).body.code,
    ).toBe('INVALID_KEY');
    const form = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(org.token, bearer)
      .send({ name: `Form ${++seq}`, kind: 'WEB_FORM', channel: 'WEBSITE' })
      .expect(201);
    expect((await post(googleLead(form.body.key, { FULL_NAME: 'A', PHONE_NUMBER: phone() })).expect(403)).body.code).toBe(
      'WRONG_SOURCE_KIND',
    );
    const off = await newSource(org.token);
    await t.http().patch(`${api}/intake-sources/${off.id}`).auth(org.token, bearer).send({ active: false }).expect(200);
    await post(googleLead(off.key, { FULL_NAME: 'A', PHONE_NUMBER: phone() })).expect(403);
    expect(await intakeCount()).toBe(before);
  });

  it('the website endpoint refuses a Google lead form key', async () => {
    const res = await t.http().post(`${api}/ingest/leads`).set('X-Api-Key', src.key).send({ name: 'X', phone: phone() }).expect(403);
    expect(res.body.code).toBe('WRONG_SOURCE_KIND');
  });

  it('a lead lands only in the organization whose key it carries', async () => {
    const theirs = await newSource(other.token);
    await post(googleLead(theirs.key, { FULL_NAME: 'Other Org Google', PHONE_NUMBER: phone() })).expect(200);
    expect(await leadsNamed('Other Org Google', other.token)).toHaveLength(1);
    expect(await leadsNamed('Other Org Google', org.token)).toHaveLength(0);
    await t.http().get(`${api}/intake-sources/${theirs.id}/intakes`).auth(org.token, bearer).expect(404);
  });
});
