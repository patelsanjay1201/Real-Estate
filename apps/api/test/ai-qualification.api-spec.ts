import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { createServer, type Server } from 'node:http';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9198${String(30_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;

/**
 * A stand-in for Ollama's POST /api/chat (non-streaming), with the documented response shape. It
 * answers with whatever the test queued and records the requests it got.
 */
class FakeOllama {
  server!: Server;
  answers: { status?: number; content?: string; raw?: unknown }[] = [];
  requests: { model: string; format: unknown; messages: { role: string; content: string }[] }[] = [];
  start() {
    this.server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += String(c)));
      req.on('end', () => {
        this.requests.push(JSON.parse(body));
        const a = this.answers.shift() ?? { content: JSON.stringify(GOOD) };
        res.writeHead(a.status ?? 200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            a.raw ?? {
              model: 'test-model',
              created_at: new Date().toISOString(),
              message: { role: 'assistant', content: a.content },
              done: true,
            },
          ),
        );
      });
    });
    return new Promise<void>((ok) => this.server.listen(47813, '127.0.0.1', ok));
  }
  stop() {
    return new Promise<void>((ok) => this.server.close(() => ok()));
  }
}

const GOOD = {
  qualification: 'QUALIFIED',
  score: 78,
  reasons: ['Wants a 3BHK', 'Budget up to 1.5 crore'],
  missingInfo: ['When they plan to buy'],
  nextStep: 'Offer a Sunday site visit',
};

describe('AI lead qualification', () => {
  let t: TestApp;
  const ollama = new FakeOllama();
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: { membershipId: string; token: string };
  let exec2: { membershipId: string; token: string };

  async function newLead(token = org.token, extra: Record<string, unknown> = {}) {
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({
        source: 'WEBSITE',
        contact: { fullName: 'Priya Nair', phone: phone(), email: 'priya.private@example.com', city: 'Pune' },
        requirements: 'Looking for a 3BHK, ready to move',
        budgetMaxMinor: '1500000000',
        ...extra,
      })
      .expect(201);
    return r.body.data.id as string;
  }
  const suggest = (leadId: string, token = org.token) =>
    t.http().post(`${api}/leads/${leadId}/ai-suggestions/qualification`).auth(token, bearer);

  beforeAll(async () => {
    await ollama.start();
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'aiq');
    other = await newOrg(t, 'aiq-other');
    exec = await addMember(t, org.token, 'aiq', ['sales_executive'], 'exec@aiq.test');
    exec2 = await addMember(t, org.token, 'aiq', ['sales_executive'], 'exec2@aiq.test');
  });
  afterAll(async () => {
    await t.close();
    await ollama.stop();
  });
  // Asking the model is rate limited per caller; each test starts with a clean count.
  beforeEach(() => resetRateLimits());

  it('reports the model in use', async () => {
    const r = await t.http().get(`${api}/ai/status`).auth(org.token, bearer).expect(200);
    expect(r.body.data).toEqual({ provider: 'ollama', model: 'test-model', connected: true });
  });

  it('stores the model’s answer as a suggestion and leaves the lead unchanged', async () => {
    const leadId = await newLead();
    await t
      .http()
      .post(`${api}/leads/${leadId}/activities`)
      .auth(org.token, bearer)
      .send({ type: 'NOTE', body: 'Asked about schools nearby' })
      .expect(201);
    const r = await suggest(leadId).expect(201);
    expect(r.body.data).toMatchObject({ status: 'PENDING', origin: 'AI_SUGGESTED', suggestion: GOOD, model: 'ollama/test-model' });
    const lead = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId } }));
    expect(lead).toMatchObject({ qualification: 'UNQUALIFIED', score: null });

    // What the model was given: the lead's details as data, with the schema; never the phone or email.
    const req = ollama.requests.at(-1)!;
    expect(req.model).toBe('test-model');
    expect(req.format).toMatchObject({ required: expect.arrayContaining(['qualification', 'score']) });
    const user = req.messages.find((m) => m.role === 'user')!.content;
    expect(user).toContain('<lead>');
    expect(user).toContain('Looking for a 3BHK, ready to move');
    expect(user).toContain('1.5 crore');
    expect(user).toContain('Asked about schools nearby');
    expect(user).not.toContain('priya.private@example.com');
    expect(user).not.toContain('Priya Nair');
    expect(user).not.toMatch(/\+9198\d{8}/);
  });

  it('a person accepts it: qualification and score change, with the timeline and audit', async () => {
    const leadId = await newLead();
    const s = (await suggest(leadId).expect(201)).body.data;
    const r = await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${s.id}/accept`).auth(org.token, bearer).expect(200);
    expect(r.body.data).toMatchObject({ status: 'ACCEPTED', decidedBy: { id: org.ownerMembershipId } });
    const lead = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId } }));
    expect(lead).toMatchObject({ qualification: 'QUALIFIED', score: 78, scoreOrigin: 'AI_SUGGESTED' });
    const tl = await t.http().get(`${api}/leads/${leadId}/activities`).auth(org.token, bearer).expect(200);
    expect(tl.body.data[0]).toMatchObject({ type: 'UPDATED', data: { acceptedAiSuggestion: true, aiSuggestionId: s.id } });
    const audit = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityId: leadId, action: { startsWith: 'lead.ai_' } } }));
    expect(audit.map((a) => a.action)).toEqual(['lead.ai_suggestion_accepted']);
    // Decided once only.
    expect(
      (await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${s.id}/reject`).auth(org.token, bearer).expect(422)).body.code,
    ).toBe('NOT_PENDING');
  });

  it('a person rejects it: nothing changes', async () => {
    const leadId = await newLead();
    const s = (await suggest(leadId).expect(201)).body.data;
    await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${s.id}/reject`).auth(org.token, bearer).expect(200);
    const lead = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId } }));
    expect(lead.score).toBeNull();
  });

  it('a newer suggestion replaces one still waiting', async () => {
    const leadId = await newLead();
    const first = (await suggest(leadId).expect(201)).body.data;
    await suggest(leadId).expect(201);
    const list = (await t.http().get(`${api}/leads/${leadId}/ai-suggestions`).auth(org.token, bearer).expect(200)).body.data;
    expect(list.map((s: { status: string }) => s.status)).toEqual(['PENDING', 'SUPERSEDED']);
    await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${first.id}/accept`).auth(org.token, bearer).expect(422);
  });

  describe('invalid AI output is never applied', () => {
    it.each([
      ['an unknown qualification', { ...GOOD, qualification: 'HOT' }],
      ['a score out of range', { ...GOOD, score: 140 }],
      ['no reasons', { ...GOOD, reasons: [] }],
      ['an invented price', { ...GOOD, nextStep: 'Offer the 3BHK at ₹1,20,00,000 with a 5 lakh discount' }],
    ])('%s is stored as INVALID and cannot be accepted', async (_name, answer) => {
      const leadId = await newLead();
      ollama.answers.push({ content: JSON.stringify(answer) });
      const r = await suggest(leadId).expect(201);
      expect(r.body.data).toMatchObject({ status: 'INVALID', suggestion: null, error: expect.any(String) });
      await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${r.body.data.id}/accept`).auth(org.token, bearer).expect(422);
      const lead = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId } }));
      expect(lead.score).toBeNull();
    });

    it('an answer that is not JSON, or a model that is down, stores nothing and says so', async () => {
      const leadId = await newLead();
      ollama.answers.push({ content: 'I think this lead is great!' });
      expect((await suggest(leadId).expect(422)).body).toMatchObject({ code: 'AI_UNAVAILABLE', detail: 'The model did not return JSON' });
      ollama.answers.push({ status: 404, raw: { error: 'model "test-model" not found, try pulling it first' } });
      expect((await suggest(leadId).expect(422)).body.detail).toContain('not found');
      const rows = await ownerTx(t, (tx) => tx.aiSuggestion.findMany({ where: { leadId } }));
      expect(rows).toHaveLength(0);
    });
  });

  it('refuses closed leads', async () => {
    const leadId = await newLead();
    await t
      .http()
      .post(`${api}/leads/${leadId}/stage`)
      .auth(org.token, bearer)
      .send({ stage: 'closed_lost', lostReason: 'Bought elsewhere' });
    expect((await suggest(leadId).expect(422)).body.code).toBe('LEAD_CLOSED');
  });

  describe('data scope and tenant isolation', () => {
    it('only members who can see the lead can ask, read or decide', async () => {
      const leadId = await newLead(exec.token);
      const s = (await suggest(leadId, exec.token).expect(201)).body.data;
      await suggest(leadId, exec2.token).expect(404);
      await t.http().get(`${api}/leads/${leadId}/ai-suggestions`).auth(exec2.token, bearer).expect(404);
      await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${s.id}/accept`).auth(exec2.token, bearer).expect(404);
      await suggest(leadId, other.token).expect(404);
      await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${s.id}/accept`).auth(other.token, bearer).expect(404);
    });

    it('a suggestion id from another lead is not found', async () => {
      const a = await newLead();
      const b = await newLead();
      const s = (await suggest(a).expect(201)).body.data;
      await t.http().post(`${api}/leads/${b}/ai-suggestions/${s.id}/accept`).auth(org.token, bearer).expect(404);
    });
  });
});

describe('AI suggestions authorization matrix', () => {
  let t: TestApp;
  const ollama = new FakeOllama();
  let leadId: string;
  let suggestionId: string;
  const tokens = new Map<string, string>();
  type C = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const calls: C[] = [
    { name: 'GET /ai/status', perm: 'lead:read', run: async (tk) => (await t.http().get(`${api}/ai/status`).auth(tk, bearer)).status },
    {
      name: 'GET /leads/:id/ai-suggestions',
      perm: 'lead:read',
      run: async (tk) => (await t.http().get(`${api}/leads/${leadId}/ai-suggestions`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /leads/:id/ai-suggestions/qualification',
      perm: 'lead:update',
      run: async (tk) => (await t.http().post(`${api}/leads/${leadId}/ai-suggestions/qualification`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /leads/:id/ai-suggestions/:sid/accept',
      perm: 'lead:update',
      run: async (tk) => (await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${suggestionId}/accept`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /leads/:id/ai-suggestions/:sid/reject',
      perm: 'lead:update',
      run: async (tk) => (await t.http().post(`${api}/leads/${leadId}/ai-suggestions/${suggestionId}/reject`).auth(tk, bearer)).status,
    },
  ];
  beforeAll(async () => {
    await ollama.start();
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'aiq-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'aiq-matrix', [role.key], `${role.key}@aiq-matrix.test`)).token);
    }
    leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(owner.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Lead', phone: '+919820055555' } })
        .expect(201)
    ).body.data.id;
    suggestionId = (await t.http().post(`${api}/leads/${leadId}/ai-suggestions/qualification`).auth(owner.token, bearer).expect(201)).body
      .data.id;
  });
  afterAll(async () => {
    await t.close();
    await ollama.stop();
  });
  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    await resetRateLimits();
    const status = await calls.find((c) => c.name === name)!.run(tokens.get(roleKey)!);
    if (allowed) expect(status).not.toBe(403);
    else expect(status).toBe(403);
  });
});
