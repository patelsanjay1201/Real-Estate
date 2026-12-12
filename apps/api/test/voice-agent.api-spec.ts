import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { createHmac } from 'node:crypto';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const SECRET = 'wsec_test_0123456789abcdef';
let seq = 0;
const agentId = () => `agent_${Date.now().toString(36)}${++seq}`;
const mobile = () => `+9198${String(20_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const nowSec = () => Math.floor(Date.now() / 1000);

/** Signs like ElevenLabs: t=<seconds>,v0=hex(HMAC-SHA256(secret, "<t>.<body>")). */
function signed(body: unknown, secret = SECRET, t = nowSec()) {
  const raw = JSON.stringify(body);
  return { raw, sig: `t=${t},v0=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}` };
}

interface CallOpts {
  agent: string;
  phone: string;
  id?: string;
  direction?: 'inbound' | 'outbound';
  result?: string;
  collected?: Record<string, unknown>;
  summary?: string;
}
/** A post_call_transcription body in the documented shape. */
const callBody = (o: CallOpts) => ({
  type: 'post_call_transcription',
  event_timestamp: nowSec(),
  data: {
    agent_id: o.agent,
    conversation_id: o.id ?? `conv_${++seq}`,
    status: 'done',
    transcript: [
      { role: 'agent', message: 'Namaste, Riverside Heights sales. How can I help?', time_in_call_secs: 0 },
      { role: 'user', message: 'I am looking for a 3BHK under 1.5 crore.', time_in_call_secs: 5 },
    ],
    metadata: {
      start_time_unix_secs: nowSec() - 120,
      call_duration_secs: 118,
      cost: 0,
      phone_call: {
        type: 'exotel',
        direction: o.direction ?? 'inbound',
        phone_number_id: 'pn_1',
        agent_number: '+918000000000',
        external_number: o.phone,
        stream_sid: 's',
        call_sid: 'c',
        ...(o.result === undefined ? { call_result: 'answered' } : o.result ? { call_result: o.result } : {}),
      },
    },
    analysis: {
      call_successful: 'success',
      transcript_summary: o.summary ?? 'Caller wants a 3BHK under 1.5 crore and asked about possession dates.',
      evaluation_criteria_results: {},
      data_collection_results: Object.fromEntries(
        Object.entries(o.collected ?? {}).map(([k, value]) => [k, { data_collection_id: k, value, rationale: 'From the call' }]),
      ),
    },
    conversation_initiation_client_data: { dynamic_variables: {} },
  },
});

describe('AI voice agent calls', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: { membershipId: string; token: string };
  let exec2: { membershipId: string; token: string };
  let agent: string;
  let src: string;

  const hook = (body: unknown, secret?: string, ts?: number) => {
    const { raw, sig } = signed(body, secret, ts);
    return t
      .http()
      .post(`${api}/ingest/voice/elevenlabs`)
      .set('Content-Type', 'application/json')
      .set('ElevenLabs-Signature', sig)
      .send(raw);
  };
  const leadsFor = (phone: string) =>
    ownerTx(t, (tx) => tx.lead.findMany({ where: { contact: { phone } }, include: { contact: true }, orderBy: { id: 'asc' } }));
  const calls = (leadId: string, token = org.token) => t.http().get(`${api}/leads/${leadId}/calls`).auth(token, bearer);
  async function newSource(token: string, body: Record<string, unknown>) {
    const res = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(token, bearer)
      .send({ name: `Voice ${++seq}`, kind: 'VOICE_AGENT', channel: 'VOICE_AGENT', ...body })
      .expect(201);
    return res.body as { data: { id: string; voiceAgentId: string; hasPageToken: boolean }; key: string };
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'voice');
    other = await newOrg(t, 'voice-other');
    exec = await addMember(t, org.token, 'voice', ['sales_executive'], 'exec@voice.test');
    exec2 = await addMember(t, org.token, 'voice', ['sales_executive'], 'exec2@voice.test');
    agent = agentId();
    src = (
      await newSource(org.token, { name: 'Voice: Riverside', voiceAgentId: agent, voiceWebhookSecret: SECRET, ownerId: exec.membershipId })
    ).data.id;
  });
  afterAll(() => t.close());

  describe('connecting an agent', () => {
    it('stores the webhook secret encrypted, never returned or audited', async () => {
      const s = await t.http().get(`${api}/intake-sources/${src}`).auth(org.token, bearer).expect(200);
      expect(s.body.data).toMatchObject({ kind: 'VOICE_AGENT', voiceAgentId: agent, hasPageToken: true });
      expect(JSON.stringify(s.body)).not.toContain(SECRET);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityId: src } }));
      expect(JSON.stringify(audit)).not.toContain(SECRET);
    });

    it('needs the agent id; one agent belongs to one organization; fields only on voice sources', async () => {
      const r = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: 'No agent', kind: 'VOICE_AGENT', channel: 'VOICE_AGENT' })
        .expect(422);
      expect(r.body.code).toBe('VOICE_AGENT_REQUIRED');
      const dup = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(other.token, bearer)
        .send({ name: 'Same agent', kind: 'VOICE_AGENT', channel: 'VOICE_AGENT', voiceAgentId: agent })
        .expect(409);
      expect(dup.body.code).toBe('AGENT_TAKEN');
      const web = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: `W ${++seq}`, kind: 'WEB_FORM', channel: 'WEBSITE' })
        .expect(201);
      const p = await t
        .http()
        .patch(`${api}/intake-sources/${web.body.data.id}`)
        .auth(org.token, bearer)
        .send({ voiceAgentId: 'agent_x' })
        .expect(422);
      expect(p.body.code).toBe('NOT_A_VOICE_SOURCE');
    });

    it('reports the server set-up', async () => {
      const r = await t.http().get(`${api}/voice/status`).auth(org.token, bearer).expect(200);
      expect(r.body.data).toMatchObject({ provider: 'elevenlabs', callbackPath: '/api/v1/ingest/voice/elevenlabs' });
    });
  });

  describe('recording calls', () => {
    it('a new caller becomes a lead with a structured call record marked as AI-written', async () => {
      const phone = mobile();
      const r = await hook(
        callBody({
          agent,
          phone,
          collected: {
            customer_name: 'Rohan Gupta',
            requirements: '3BHK under 1.5 crore, ready to move',
            intent: 'Buying within 3 months',
            follow_up: 'Send the price list and offer a Sunday site visit',
            next_action: 'Schedule site visit',
          },
        }),
      ).expect(200);
      expect(r.body).toMatchObject({ received: true, recorded: true });
      const [lead, ...more] = await leadsFor(phone);
      expect(more).toHaveLength(0);
      expect(lead).toMatchObject({
        source: 'VOICE_AGENT',
        ownerId: exec.membershipId,
        requirements: '3BHK under 1.5 crore, ready to move',
      });
      expect(lead.contact).toMatchObject({ fullName: 'Rohan Gupta', callOptIn: true, whatsappOptIn: false });
      const list = await calls(lead.id).expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({
        direction: 'INBOUND',
        outcome: 'ANSWERED',
        customerNumber: phone,
        durationSeconds: 118,
        escalationRequested: false,
        agent: { sourceId: src },
        ai: {
          origin: 'AI_SUGGESTED',
          summary: 'Caller wants a 3BHK under 1.5 crore and asked about possession dates.',
          requirements: '3BHK under 1.5 crore, ready to move',
          intent: 'Buying within 3 months',
          followUpRecommendation: 'Send the price list and offer a Sunday site visit',
          nextAction: 'Schedule site visit',
        },
      });
      expect(list.body.data[0].transcript).toHaveLength(2);
      const tl = await t.http().get(`${api}/leads/${lead.id}/activities`).auth(org.token, bearer).expect(200);
      expect(tl.body.data.find((a: { type: string }) => a.type === 'AI_CALL')).toMatchObject({ origin: 'AI_SUGGESTED' });
      // An AI call is not a person responding: the first-call deadline keeps running.
      const row = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: lead.id } }));
      expect(row.respondedAt).toBeNull();
    });

    it('a caller without a name gets a labelled placeholder; nothing is guessed', async () => {
      const phone = mobile();
      await hook(callBody({ agent, phone, result: '' })).expect(200);
      const [lead] = await leadsFor(phone);
      expect(lead.contact.fullName).toBe(`Caller ${phone}`);
      expect(lead.requirements).toBeNull();
      const [c] = (await calls(lead.id).expect(200)).body.data;
      expect(c).toMatchObject({ outcome: 'UNKNOWN', ai: { requirements: null, intent: null, nextAction: null } });
    });

    it('a resent webhook is recorded once, and later calls join the open lead', async () => {
      const phone = mobile();
      const body = callBody({ agent, phone, id: 'conv_resent' });
      await hook(body).expect(200);
      const again = await hook(body).expect(200);
      expect(again.body).toMatchObject({ recorded: false, reason: 'already recorded' });
      await hook(callBody({ agent, phone })).expect(200);
      const leads = await leadsFor(phone);
      expect(leads).toHaveLength(1);
      expect((await calls(leads[0].id).expect(200)).body.data).toHaveLength(2);
    });

    it('a caller asking for a person gets an urgent call-back task for the owner', async () => {
      const phone = mobile();
      await hook(callBody({ agent, phone, collected: { customer_name: 'Meera Shah', wants_human: true } })).expect(200);
      const [lead] = await leadsFor(phone);
      const tasks = await ownerTx(t, (tx) => tx.task.findMany({ where: { leadId: lead.id, type: 'CALL' } }));
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ priority: 'URGENT', assigneeId: exec.membershipId, origin: 'SYSTEM' });
      expect(tasks[0].title).toContain('asked the voice agent for a person');
    });

    it('an outbound call to a known person goes on their lead; one to an unknown number is not recorded', async () => {
      const phone = mobile();
      const manual = await t
        .http()
        .post(`${api}/leads`)
        .auth(org.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Known Person', phone } })
        .expect(201);
      await hook(callBody({ agent, phone, direction: 'outbound' })).expect(200);
      expect((await calls(manual.body.data.id).expect(200)).body.data[0]).toMatchObject({ direction: 'OUTBOUND' });

      const stranger = mobile();
      const r = await hook(callBody({ agent, phone: stranger, direction: 'outbound' })).expect(200);
      expect(r.body).toMatchObject({ recorded: false, reason: 'outbound call to a number not in the CRM' });
      expect(await leadsFor(stranger)).toHaveLength(0);
    });

    it('records an outbound call that was not answered', async () => {
      const phone = mobile();
      const manual = await t
        .http()
        .post(`${api}/leads`)
        .auth(org.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Not Answering', phone } })
        .expect(201);
      await hook({
        type: 'call_initiation_failure',
        event_timestamp: nowSec(),
        data: {
          agent_id: agent,
          conversation_id: `conv_f${++seq}`,
          failure_reason: 'no-answer',
          metadata: { type: 'sip', body: { to_number: phone, from_number: '+918000000000' } },
        },
      }).expect(200);
      expect((await calls(manual.body.data.id).expect(200)).body.data[0]).toMatchObject({
        direction: 'OUTBOUND',
        outcome: 'NO_ANSWER',
        durationSeconds: 0,
      });
    });

    it('refuses wrong, old or missing signatures and unknown agents, storing nothing', async () => {
      const phone = mobile();
      await hook(callBody({ agent, phone }), 'not-the-secret-0000000').expect(401);
      await hook(callBody({ agent, phone }), SECRET, nowSec() - 31 * 60).expect(401);
      await t.http().post(`${api}/ingest/voice/elevenlabs`).send(callBody({ agent, phone })).expect(401);
      await hook(callBody({ agent: 'agent_unknown_1', phone })).expect(401);
      expect(await leadsFor(phone)).toHaveLength(0);
    });

    it('skips test calls without a phone number, and calls to a switched-off agent', async () => {
      const body = callBody({ agent, phone: mobile() });
      delete (body.data.metadata as Record<string, unknown>).phone_call;
      expect((await hook(body).expect(200)).body).toMatchObject({ recorded: false, reason: 'not a phone call' });
      const off = await newSource(org.token, { voiceAgentId: agentId(), voiceWebhookSecret: SECRET });
      await t.http().patch(`${api}/intake-sources/${off.data.id}`).auth(org.token, bearer).send({ active: false }).expect(200);
      const phone = mobile();
      expect((await hook(callBody({ agent: off.data.voiceAgentId, phone })).expect(200)).body).toMatchObject({ recorded: false });
      expect(await leadsFor(phone)).toHaveLength(0);
    });
  });

  describe('data scope and tenant isolation', () => {
    it('only members who can see the lead see its calls; other organizations get 404', async () => {
      const phone = mobile();
      await hook(callBody({ agent, phone })).expect(200);
      const [lead] = await leadsFor(phone);
      await calls(lead.id, exec.token).expect(200);
      await calls(lead.id, exec2.token).expect(404);
      await calls(lead.id, other.token).expect(404);
    });

    it("another organization's agent and secret only reach that organization", async () => {
      const otherAgent = agentId();
      await newSource(other.token, { voiceAgentId: otherAgent, voiceWebhookSecret: 'other-org-secret-0123456' });
      const phone = mobile();
      // Our secret does not work for their agent.
      await hook(callBody({ agent: otherAgent, phone })).expect(401);
      await hook(callBody({ agent: otherAgent, phone }), 'other-org-secret-0123456').expect(200);
      const leads = await leadsFor(phone);
      expect(leads).toHaveLength(1);
      expect(leads[0].organizationId).toBe(other.org.id);
    });
  });
});

describe('Voice agent authorization matrix', () => {
  let t: TestApp;
  let leadId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const cases_: Call[] = [
    {
      name: 'GET /voice/status',
      perm: 'intake:read',
      run: async (tk) => (await t.http().get(`${api}/voice/status`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /leads/:id/calls',
      perm: 'lead:read',
      run: async (tk) => (await t.http().get(`${api}/leads/${leadId}/calls`).auth(tk, bearer)).status,
    },
  ];
  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'voice-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'voice-matrix', [role.key], `${role.key}@voice-matrix.test`)).token);
    }
    const lead = await t
      .http()
      .post(`${api}/leads`)
      .auth(owner.token, bearer)
      .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Caller', phone: '+919820066666' } })
      .expect(201);
    leadId = lead.body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const status = await cases_.find((c) => c.name === name)!.run(tokens.get(roleKey)!);
    if (allowed) expect(status).not.toBe(403);
    else expect(status).toBe(403);
  });
});
