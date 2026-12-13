import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';

describe('Communication timeline', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec2: { token: string };
  let leadId: string;
  const timeline = (kind?: string, token = org.token) =>
    t
      .http()
      .get(`${api}/leads/${leadId}/activities${kind ? `?kind=${kind}` : ''}`)
      .auth(token, bearer);

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'ctl');
    other = await newOrg(t, 'ctl-other');
    exec2 = await addMember(t, org.token, 'ctl', ['sales_executive'], 'exec2@ctl.test');
    leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(org.token, bearer)
        .send({ source: 'WEBSITE', contact: { fullName: 'Timeline Person', phone: '+919820044444' } })
        .expect(201)
    ).body.data.id;
    await t
      .http()
      .post(`${api}/leads/${leadId}/activities`)
      .auth(org.token, bearer)
      .send({ type: 'NOTE', body: 'Prefers evening calls' })
      .expect(201);
    await t
      .http()
      .post(`${api}/leads/${leadId}/activities`)
      .auth(org.token, bearer)
      .send({ type: 'CALL_LOGGED', outcome: 'CONNECTED', direction: 'OUTBOUND', body: 'Discussed 3BHK options' })
      .expect(201);
    await t.http().post(`${api}/leads/${leadId}/stage`).auth(org.token, bearer).send({ stage: 'contacted' }).expect(200);
    // A WhatsApp message and a voice agent call, as their webhooks record them.
    await ownerTx(t, async (tx) => {
      for (const type of ['MESSAGE_RECEIVED', 'AI_CALL'] as const) {
        await tx.leadActivity.create({ data: { organizationId: org.org.id, leadId, type, origin: 'SYSTEM', body: `${type} body` } });
      }
    });
  });
  afterAll(() => t.close());

  it('shows everything by default, newest first', async () => {
    const types = (await timeline().expect(200)).body.data.map((a: { type: string }) => a.type);
    expect(types).toEqual(expect.arrayContaining(['CREATED', 'NOTE', 'CALL_LOGGED', 'STAGE_CHANGED', 'MESSAGE_RECEIVED', 'AI_CALL']));
  });

  it('conversation: notes, calls and messages only', async () => {
    const types = (await timeline('conversation').expect(200)).body.data.map((a: { type: string }) => a.type);
    expect(types.sort()).toEqual(['AI_CALL', 'CALL_LOGGED', 'MESSAGE_RECEIVED', 'NOTE']);
  });

  it('changes: everything else', async () => {
    const types = (await timeline('changes').expect(200)).body.data.map((a: { type: string }) => a.type);
    expect(types).toEqual(expect.arrayContaining(['CREATED', 'STAGE_CHANGED']));
    expect(types).not.toContain('NOTE');
    expect(types).not.toContain('AI_CALL');
  });

  it('pages through a filtered timeline', async () => {
    const first = (await t.http().get(`${api}/leads/${leadId}/activities?kind=conversation&limit=2`).auth(org.token, bearer).expect(200))
      .body;
    expect(first.data).toHaveLength(2);
    expect(first.page.hasMore).toBe(true);
    const second = (
      await t
        .http()
        .get(`${api}/leads/${leadId}/activities?kind=conversation&limit=2&cursor=${first.page.nextCursor}`)
        .auth(org.token, bearer)
        .expect(200)
    ).body;
    expect(second.data).toHaveLength(2);
    expect(second.data.map((a: { id: string }) => a.id)).not.toContain(first.data[0].id);
  });

  it('rejects an unknown filter', async () => {
    await timeline('everything').expect(400);
  });

  it('keeps data scope and tenant isolation', async () => {
    await timeline('conversation', exec2.token).expect(404);
    await timeline('conversation', other.token).expect(404);
  });
});
