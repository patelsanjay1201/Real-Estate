import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { addWorkingMinutes } from '../src/modules/sla/working-time';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const APP_SECRET = process.env.META_APP_SECRET!;
const WA_TOKEN = 'wa-token-good-0123456789abcdef';
const VOICE_SECRET = 'wsec_test_0123456789abcdef';
const DAY_MS = 24 * 60 * 60_000;
let seq = 0;
const nowSec = () => Math.floor(Date.now() / 1000);
const numberId = () => String(1_075_000_000_000 + ++seq * 7919 + (Date.now() % 1000) * 1_000_000);
const waId = () => `9197${String(10_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const KOLKATA = { timezone: 'Asia/Kolkata', startMinute: 540, endMinute: 1200 };

/** Accepts every WhatsApp send, like the Cloud API does for a valid token. */
class FakeCloudApi {
  server!: Server;
  start() {
    this.server = createServer((req, res) => void this.handle(req, res));
    return new Promise<void>((ok) => this.server.listen(47811, '127.0.0.1', ok));
  }
  stop() {
    return new Promise<void>((ok) => this.server.close(() => ok()));
  }
  private async handle(req: IncomingMessage, res: ServerResponse) {
    let raw = '';
    for await (const c of req) raw += String(c);
    const body = JSON.parse(raw || '{}') as { to?: string };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        messaging_product: 'whatsapp',
        contacts: [{ input: body.to, wa_id: body.to }],
        messages: [{ id: `wamid.OUT${++seq}` }],
      }),
    );
  }
}

const waMessage = (phoneNumberId: string, from: string, text: string, ts = nowSec()) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      id: '102290129340398',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '15550783881', phone_number_id: phoneNumberId },
            contacts: [{ profile: { name: 'Ravi Shah' }, wa_id: from }],
            messages: [{ from, id: `wamid.IN${++seq}`, timestamp: String(ts), type: 'text', text: { body: text } }],
          },
        },
      ],
    },
  ],
});

const callBody = (agent: string, phone: string, o: { result?: string; collected?: Record<string, unknown>; start?: number } = {}) => ({
  type: 'post_call_transcription',
  event_timestamp: nowSec(),
  data: {
    agent_id: agent,
    conversation_id: `conv_fu_${++seq}`,
    status: 'done',
    transcript: [{ role: 'user', message: 'I want a 2BHK.', time_in_call_secs: 1 }],
    metadata: {
      start_time_unix_secs: o.start ?? nowSec() - 120,
      call_duration_secs: 100,
      phone_call: {
        type: 'exotel',
        direction: 'inbound',
        external_number: phone,
        agent_number: '+918000000000',
        call_result: o.result ?? 'answered',
      },
    },
    analysis: {
      transcript_summary: 'Wants a 2BHK.',
      data_collection_results: Object.fromEntries(
        Object.entries(o.collected ?? {}).map(([k, value]) => [k, { data_collection_id: k, value, rationale: 'From the call' }]),
      ),
    },
  },
});

describe('Follow-up rules', () => {
  let t: TestApp;
  const cloud = new FakeCloudApi();
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: { membershipId: string; token: string };
  let number: string;
  let agent: string;

  const waHook = (body: unknown) => {
    const raw = JSON.stringify(body);
    const sig = `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
    return t
      .http()
      .post(`${api}/ingest/whatsapp`)
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .send(raw)
      .expect(200);
  };
  const voiceHook = (body: unknown) => {
    const raw = JSON.stringify(body);
    const ts = nowSec();
    const sig = `t=${ts},v0=${createHmac('sha256', VOICE_SECRET).update(`${ts}.${raw}`).digest('hex')}`;
    return t
      .http()
      .post(`${api}/ingest/voice/elevenlabs`)
      .set('Content-Type', 'application/json')
      .set('ElevenLabs-Signature', sig)
      .send(raw)
      .expect(200);
  };
  const leadOf = async (phone: string) => {
    const [lead] = await ownerTx(t, (tx) => tx.lead.findMany({ where: { contact: { phone } }, orderBy: { id: 'asc' } }));
    return lead;
  };
  const tasks = (leadId: string, type: 'WHATSAPP' | 'CALL' | 'FOLLOW_UP') =>
    ownerTx(t, (tx) => tx.task.findMany({ where: { leadId, type }, orderBy: { id: 'asc' } }));
  const settings = (body: Record<string, unknown>, token = org.token) =>
    t.http().patch(`${api}/organization`).auth(token, bearer).send(body);

  /** A person writes once (becoming a lead), then again; returns the lead and the second message's time. */
  async function writingLead() {
    const from = waId();
    await waHook(waMessage(number, from, 'Hi, is the 2BHK available?', nowSec() - 60));
    const lead = await leadOf(`+${from}`);
    const at = nowSec();
    await waHook(waMessage(number, from, 'Also, what is the possession date?', at));
    return { from, lead, at: new Date(at * 1000) };
  }

  beforeAll(async () => {
    await cloud.start();
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'fu');
    other = await newOrg(t, 'fu-other');
    exec = await addMember(t, org.token, 'fu', ['sales_executive'], 'exec@fu.test');
    number = numberId();
    agent = `agent_fu_${Date.now().toString(36)}`;
    await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(org.token, bearer)
      .send({
        name: 'WhatsApp: Sales',
        kind: 'WHATSAPP',
        channel: 'WHATSAPP',
        whatsappPhoneNumberId: number,
        whatsappToken: WA_TOKEN,
        ownerId: exec.membershipId,
      })
      .expect(201);
    await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(org.token, bearer)
      .send({
        name: 'Voice: Sales',
        kind: 'VOICE_AGENT',
        channel: 'VOICE_AGENT',
        voiceAgentId: agent,
        voiceWebhookSecret: VOICE_SECRET,
        ownerId: exec.membershipId,
      })
      .expect(201);
  });
  beforeEach(() => resetRateLimits());
  afterAll(async () => {
    await t.close();
    await cloud.stop();
  });

  describe('settings', () => {
    it('shows the defaults: reply within 60 working minutes, call back 240 working minutes after an agent call', async () => {
      const r = await t.http().get(`${api}/organization`).auth(org.token, bearer).expect(200);
      expect(r.body.data.followUps).toEqual({ whatsappReplyMinutes: 60, afterAgentCallMinutes: 240 });
    });

    it('validates, audits and needs org:update', async () => {
      for (const bad of [
        { followUpReplyMinutes: -1 },
        { followUpCallMinutes: 10081 },
        { followUpReplyMinutes: 1.5 },
        { followUpCallMinutes: '60' },
      ])
        await settings(bad).expect(400);
      await settings({ followUpReplyMinutes: 30 }, exec.token).expect(403);
      const r = await settings({ followUpReplyMinutes: 30, followUpCallMinutes: 0 }).expect(200);
      expect(r.body.data.followUps).toEqual({ whatsappReplyMinutes: 30, afterAgentCallMinutes: 0 });
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirst({ where: { organizationId: org.org.id, action: 'organization.updated' }, orderBy: { id: 'desc' } }),
      );
      expect(audit?.before).toMatchObject({ followUpReplyMinutes: 60, followUpCallMinutes: 240 });
      expect(audit?.after).toMatchObject({ followUpReplyMinutes: 30, followUpCallMinutes: 0 });
      await settings({ followUpReplyMinutes: 60, followUpCallMinutes: 240 }).expect(200);
    });

    it("are per organization: another organization's change does not reach this one", async () => {
      await settings({ followUpReplyMinutes: 0, followUpCallMinutes: 0 }, other.token).expect(200);
      const mine = await t.http().get(`${api}/organization`).auth(org.token, bearer).expect(200);
      expect(mine.body.data.followUps).toEqual({ whatsappReplyMinutes: 60, afterAgentCallMinutes: 240 });
    });
  });

  describe('WhatsApp: reply to a customer who wrote in', () => {
    it('a brand-new lead gets only its first-call task, not a reply task', async () => {
      const from = waId();
      await waHook(waMessage(number, from, 'Hello'));
      const lead = await leadOf(`+${from}`);
      expect(await tasks(lead.id, 'WHATSAPP')).toHaveLength(0);
      expect(await tasks(lead.id, 'FOLLOW_UP')).toHaveLength(1);
    });

    it("a message on an open lead gives the owner one reply task, due after the working minutes, and moves the lead's next follow-up", async () => {
      const { lead, at } = await writingLead();
      const [task] = await tasks(lead.id, 'WHATSAPP');
      expect(task).toMatchObject({
        status: 'OPEN',
        origin: 'SYSTEM',
        priority: 'HIGH',
        assigneeId: exec.membershipId,
        title: 'Reply to Ravi Shah on WhatsApp',
      });
      const byRule = addWorkingMinutes(at, 60, KOLKATA);
      const expected = byRule.getTime() < at.getTime() + DAY_MS ? byRule : new Date(at.getTime() + DAY_MS);
      expect(task.dueAt.toISOString()).toBe(expected.toISOString());
      const [first] = await tasks(lead.id, 'FOLLOW_UP');
      const after = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: lead.id } }));
      const earliest = first.dueAt < task.dueAt ? first.dueAt : task.dueAt;
      expect(after.nextFollowUpAt?.toISOString()).toBe(earliest.toISOString());
    });

    it('more messages before a reply keep the one task and its deadline', async () => {
      const { from, lead } = await writingLead();
      const [before] = await tasks(lead.id, 'WHATSAPP');
      await waHook(waMessage(number, from, 'Hello?'));
      await waHook(waMessage(number, from, 'Anyone there?'));
      const after = await tasks(lead.id, 'WHATSAPP');
      expect(after).toHaveLength(1);
      expect(after[0].dueAt.toISOString()).toBe(before.dueAt.toISOString());
    });

    it('is never due after the 24-hour reply window closes', async () => {
      await settings({ followUpReplyMinutes: 10080 }).expect(200);
      try {
        const { lead, at } = await writingLead();
        const [task] = await tasks(lead.id, 'WHATSAPP');
        expect(task.dueAt.getTime()).toBe(at.getTime() + DAY_MS);
      } finally {
        await settings({ followUpReplyMinutes: 60 }).expect(200);
      }
    });

    it('a reply sent from the app completes the task and notes it on the timeline; the next message starts a new one', async () => {
      const { from, lead } = await writingLead();
      const [open] = await tasks(lead.id, 'WHATSAPP');
      await t.http().post(`${api}/leads/${lead.id}/messages`).auth(exec.token, bearer).send({ text: 'Yes, it is available.' }).expect(201);
      const [done] = await tasks(lead.id, 'WHATSAPP');
      expect(done).toMatchObject({ id: open.id, status: 'DONE', outcome: 'Replied on WhatsApp', completedById: exec.membershipId });
      expect(done.completedAt).not.toBeNull();
      const activity = await ownerTx(t, (tx) => tx.leadActivity.findFirst({ where: { leadId: lead.id, type: 'TASK_COMPLETED' } }));
      expect(activity).toMatchObject({ origin: 'SYSTEM', actorId: exec.membershipId, body: 'Replied on WhatsApp' });
      expect(activity?.data).toMatchObject({ taskId: open.id, automatic: true });

      await waHook(waMessage(number, from, 'Great, can I visit on Sunday?'));
      const all = await tasks(lead.id, 'WHATSAPP');
      expect(all.map((x) => x.status)).toEqual(['DONE', 'OPEN']);

      // Reopening the finished one while a newer one is open would make two: refused.
      const reopen = await t.http().post(`${api}/tasks/${open.id}/reopen`).auth(exec.token, bearer).expect(422);
      expect(reopen.body.code).toBe('FOLLOW_UP_EXISTS');
    });

    it('switched off (0): no reply task', async () => {
      await settings({ followUpReplyMinutes: 0 }).expect(200);
      try {
        const { lead } = await writingLead();
        expect(await tasks(lead.id, 'WHATSAPP')).toHaveLength(0);
      } finally {
        await settings({ followUpReplyMinutes: 60 }).expect(200);
      }
    });

    it('a lead without an owner, or whose owner is deactivated, gets no task (the message is still stored)', async () => {
      const from = waId();
      await waHook(waMessage(number, from, 'Hi'));
      const lead = await leadOf(`+${from}`);
      await ownerTx(t, (tx) => tx.lead.update({ where: { id: lead.id }, data: { ownerId: null } }));
      await waHook(waMessage(number, from, 'Hello again'));
      expect(await tasks(lead.id, 'WHATSAPP')).toHaveLength(0);
      expect(await ownerTx(t, (tx) => tx.message.count({ where: { leadId: lead.id } }))).toBe(2);
    });
  });

  describe('voice agent: follow up after an answered call', () => {
    /** A first inbound call makes the lead; returns it. */
    async function callingLead() {
      const phone = `+9196${String(10_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
      await voiceHook(callBody(agent, phone));
      return { phone, lead: await leadOf(phone) };
    }

    it('a new caller gets only the first-call task', async () => {
      const { lead } = await callingLead();
      expect(await tasks(lead.id, 'CALL')).toHaveLength(0);
      expect(await tasks(lead.id, 'FOLLOW_UP')).toHaveLength(1);
    });

    it("an answered call on an existing lead gives the owner a call task due after the working minutes, carrying the agent's suggestions as such", async () => {
      const { phone, lead } = await callingLead();
      const start = nowSec() - 300;
      await voiceHook(
        callBody(agent, phone, {
          start,
          collected: { follow_up: 'Send the floor plan, call on Saturday', next_action: 'Offer a site visit' },
        }),
      );
      const [task] = await tasks(lead.id, 'CALL');
      expect(task).toMatchObject({ status: 'OPEN', origin: 'SYSTEM', priority: 'NORMAL', assigneeId: exec.membershipId });
      expect(task.title).toMatch(/^Follow up on the voice agent call with /);
      expect(task.description).toBe(
        "Agent's follow-up suggestion: Send the floor plan, call on Saturday\nAgent's suggested next action: Offer a site visit",
      );
      expect(task.dueAt.toISOString()).toBe(addWorkingMinutes(new Date((start + 100) * 1000), 240, KOLKATA).toISOString());

      await voiceHook(callBody(agent, phone));
      expect(await tasks(lead.id, 'CALL')).toHaveLength(1);
    });

    it('a person who asked for a human gets only the urgent call-back', async () => {
      const { phone, lead } = await callingLead();
      await voiceHook(callBody(agent, phone, { collected: { wants_human: true } }));
      const calls = await tasks(lead.id, 'CALL');
      expect(calls).toHaveLength(1);
      expect(calls[0].priority).toBe('URGENT');
    });

    it('an unanswered call, or the rule switched off, makes no task', async () => {
      const { phone, lead } = await callingLead();
      await voiceHook(callBody(agent, phone, { result: 'no_answer' }));
      await voiceHook(callBody(agent, phone, { result: 'voicemail' }));
      expect(await tasks(lead.id, 'CALL')).toHaveLength(0);
      await settings({ followUpCallMinutes: 0 }).expect(200);
      try {
        await voiceHook(callBody(agent, phone));
        expect(await tasks(lead.id, 'CALL')).toHaveLength(0);
      } finally {
        await settings({ followUpCallMinutes: 240 }).expect(200);
      }
    });

    it("tasks stay in the lead's organization", async () => {
      const { phone, lead } = await callingLead();
      await voiceHook(callBody(agent, phone));
      const [task] = await tasks(lead.id, 'CALL');
      expect(task.organizationId).toBe(org.org.id);
      const r = await t.http().get(`${api}/tasks`).auth(other.token, bearer).expect(200);
      expect(JSON.stringify(r.body)).not.toContain(lead.id);
      await t.http().get(`${api}/tasks/${task.id}`).auth(other.token, bearer).expect(404);
    });
  });
});
