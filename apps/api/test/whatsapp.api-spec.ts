import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
const APP_SECRET = process.env.META_APP_SECRET!;
const VERIFY = process.env.META_VERIFY_TOKEN!;
const GOOD = 'wa-token-good-0123456789abcdef';
let seq = 0;
const numberId = () => String(1_065_000_000_000 + ++seq * 7919 + (Date.now() % 1000) * 1_000_000);
/** A WhatsApp id: an Indian mobile number without the plus. */
const waId = () => `9198${String(10_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * A stand-in for the Cloud API send endpoint (POST /v25.0/{phone-number-id}/messages), with the
 * request and response shapes from Meta's documentation. It records what it was asked to send.
 */
class FakeCloudApi {
  server!: Server;
  sent: { phoneNumberId: string; auth: string | undefined; body: Record<string, unknown> }[] = [];
  /** Answer the next send with this instead. */
  failures: { status: number; body: unknown }[] = [];
  /** The message ids to return, in order; otherwise generated. */
  nextIds: string[] = [];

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
    const send = (status: number, b: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(b));
    };
    const m = /^\/v25\.0\/(\d+)\/messages$/.exec(req.url ?? '');
    if (!m || req.method !== 'POST') return send(404, { error: { message: 'Unknown path', code: 803 } });
    const body = JSON.parse(raw) as Record<string, unknown>;
    this.sent.push({ phoneNumberId: m[1], auth: req.headers.authorization, body });
    const f = this.failures.shift();
    if (f) return send(f.status, f.body);
    if (req.headers.authorization !== `Bearer ${GOOD}`)
      return send(401, { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190 } });
    const id = this.nextIds.shift() ?? `wamid.OUT${++seq}`;
    send(200, { messaging_product: 'whatsapp', contacts: [{ input: body.to, wa_id: body.to }], messages: [{ id }] });
  }
}

function signed(body: unknown, secret = APP_SECRET) {
  const raw = JSON.stringify(body);
  return { raw, sig: `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` };
}
const envelope = (phoneNumberId: string, value: Record<string, unknown>) => ({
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
            ...value,
          },
        },
      ],
    },
  ],
});
const textMessage = (phoneNumberId: string, from: string, text: string, o: { name?: string | null; id?: string; ts?: number } = {}) =>
  envelope(phoneNumberId, {
    ...(o.name === null ? {} : { contacts: [{ profile: { name: o.name ?? 'Asha Mehta' }, wa_id: from }] }),
    messages: [{ from, id: o.id ?? `wamid.IN${++seq}`, timestamp: String(o.ts ?? nowSec()), type: 'text', text: { body: text } }],
  });
const statusUpdate = (phoneNumberId: string, wamid: string, status: string, extra: Record<string, unknown> = {}) =>
  envelope(phoneNumberId, {
    statuses: [{ id: wamid, status, timestamp: String(nowSec()), recipient_id: '919800000000', ...extra }],
  });

describe('WhatsApp conversations', () => {
  let t: TestApp;
  const cloud = new FakeCloudApi();
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: { membershipId: string; token: string };
  let exec2: { membershipId: string; token: string };
  let number: string;
  let src: string;

  const hook = (body: unknown, secret?: string) => {
    const { raw, sig } = signed(body, secret);
    return t.http().post(`${api}/ingest/whatsapp`).set('Content-Type', 'application/json').set('X-Hub-Signature-256', sig).send(raw);
  };
  const contactLeads = (phone: string) =>
    ownerTx(t, (tx) => tx.lead.findMany({ where: { contact: { phone } }, include: { contact: true }, orderBy: { id: 'asc' } }));
  const messages = (leadId: string, token = org.token) => t.http().get(`${api}/leads/${leadId}/messages`).auth(token, bearer);
  const reply = (leadId: string, text: string, token = org.token) =>
    t.http().post(`${api}/leads/${leadId}/messages`).auth(token, bearer).send({ text });
  async function newSource(token: string, body: Record<string, unknown>) {
    const res = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(token, bearer)
      .send({ name: `WhatsApp ${++seq}`, kind: 'WHATSAPP', channel: 'WHATSAPP', ...body })
      .expect(201);
    return res.body as { data: { id: string; hasPageToken: boolean; whatsappPhoneNumberId: string }; key: string };
  }
  /** A person writes in and becomes a lead; returns the lead id. */
  async function conversationWith(from: string, text = 'Hi, is the 2BHK still available?') {
    await hook(textMessage(number, from, text)).expect(200);
    const [lead] = await contactLeads(`+${from}`);
    return lead.id;
  }

  beforeAll(async () => {
    await cloud.start();
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'wa');
    other = await newOrg(t, 'wa-other');
    exec = await addMember(t, org.token, 'wa', ['sales_executive'], 'exec@wa.test');
    exec2 = await addMember(t, org.token, 'wa', ['sales_executive'], 'exec2@wa.test');
    number = numberId();
    src = (
      await newSource(org.token, {
        name: 'WhatsApp: Sales',
        whatsappPhoneNumberId: number,
        whatsappDisplayPhone: '+91 98200 00000',
        whatsappToken: GOOD,
        ownerId: exec.membershipId,
        campaign: 'Click to WhatsApp',
      })
    ).data.id;
  });
  afterAll(async () => {
    await t.close();
    await cloud.stop();
  });

  describe('connecting a number', () => {
    it('saves the token encrypted and never returns or audits it', async () => {
      const s = await t.http().get(`${api}/intake-sources/${src}`).auth(org.token, bearer).expect(200);
      expect(s.body.data).toMatchObject({
        kind: 'WHATSAPP',
        whatsappPhoneNumberId: number,
        whatsappDisplayPhone: '+91 98200 00000',
        hasPageToken: true,
      });
      expect(JSON.stringify(s.body)).not.toContain(GOOD);
      const row = await ownerTx(t, (tx) => tx.intakeSource.findUniqueOrThrow({ where: { id: src } }));
      expect(row.secretCiphertext).toMatch(/^v1:/);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityId: src } }));
      expect(JSON.stringify(audit)).not.toContain(GOOD);
    });

    it('needs the phone number id, and one number belongs to one source in the whole platform', async () => {
      const r = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: 'No number', kind: 'WHATSAPP', channel: 'WHATSAPP' })
        .expect(422);
      expect(r.body.code).toBe('WHATSAPP_NUMBER_REQUIRED');
      const dup = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(other.token, bearer)
        .send({ name: 'Same number', kind: 'WHATSAPP', channel: 'WHATSAPP', whatsappPhoneNumberId: number })
        .expect(409);
      expect(dup.body.code).toBe('NUMBER_TAKEN');
      const bad = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: 'Bad number', kind: 'WHATSAPP', channel: 'WHATSAPP', whatsappPhoneNumberId: '+91 98200' })
        .expect(400);
      expect(JSON.stringify(bad.body)).toContain('whatsappPhoneNumberId');
    });

    it('rejects WhatsApp fields on other kinds of source, and its key on the form endpoint', async () => {
      const web = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: `Web ${++seq}`, kind: 'WEB_FORM', channel: 'WEBSITE' })
        .expect(201);
      const r = await t
        .http()
        .patch(`${api}/intake-sources/${web.body.data.id}`)
        .auth(org.token, bearer)
        .send({ whatsappToken: GOOD })
        .expect(422);
      expect(r.body.code).toBe('NOT_A_WHATSAPP_SOURCE');
      const wa = await newSource(org.token, { whatsappPhoneNumberId: numberId() });
      const c = await t.http().post(`${api}/ingest/leads`).set('X-Api-Key', wa.key).send({ name: 'X', phone: '+919820011111' }).expect(403);
      expect(c.body.code).toBe('WRONG_SOURCE_KIND');
    });

    it('answers Meta’s verification only with the right verify token', async () => {
      const ok = await t.http().get(`${api}/ingest/whatsapp?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=4242`).expect(200);
      expect(ok.text).toBe('4242');
      await t.http().get(`${api}/ingest/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=4242`).expect(403);
    });

    it('reports the server set-up', async () => {
      const r = await t.http().get(`${api}/whatsapp/status`).auth(org.token, bearer).expect(200);
      expect(r.body.data).toMatchObject({ provider: 'cloud', secretsConfigured: true, callbackPath: '/api/v1/ingest/whatsapp' });
    });
  });

  describe('incoming messages', () => {
    it('a message from someone new becomes a lead with call-back consent only, and the message is kept', async () => {
      const from = waId();
      const r = await hook(textMessage(number, from, 'Hi, is the 2BHK at Lakeview still available?', { name: 'Asha Mehta' })).expect(200);
      expect(r.body).toMatchObject({ received: true, messages: 1 });
      const [lead, ...more] = await contactLeads(`+${from}`);
      expect(more).toHaveLength(0);
      expect(lead).toMatchObject({
        source: 'WHATSAPP',
        sourceDetail: 'WhatsApp: Sales',
        campaign: 'Click to WhatsApp',
        ownerId: exec.membershipId,
        requirements: 'Hi, is the 2BHK at Lakeview still available?',
      });
      expect(lead.contact).toMatchObject({ fullName: 'Asha Mehta', callOptIn: true, whatsappOptIn: false, smsOptIn: false });
      const list = await messages(lead.id).expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({
        direction: 'IN',
        status: 'RECEIVED',
        type: 'text',
        body: 'Hi, is the 2BHK at Lakeview still available?',
        number: { sourceId: src, displayPhone: '+91 98200 00000' },
      });
      expect(list.body.conversation).toMatchObject({ windowOpen: true, canReply: true, blockedReason: null });
      const tl = await t.http().get(`${api}/leads/${lead.id}/activities`).auth(org.token, bearer).expect(200);
      expect(tl.body.data.map((a: { type: string }) => a.type)).toEqual(expect.arrayContaining(['CREATED', 'MESSAGE_RECEIVED']));
      const log = await t.http().get(`${api}/intake-sources/${src}/intakes`).auth(org.token, bearer).expect(200);
      expect(log.body.data.find((i: { leadId: string }) => i.leadId === lead.id)).toMatchObject({ status: 'CREATED' });
    });

    it('stores a resent webhook once, and later messages join the same lead', async () => {
      const from = waId();
      const first = textMessage(number, from, 'Hello', { id: 'wamid.RESENT1' });
      await hook(first).expect(200);
      const again = await hook(first).expect(200);
      expect(again.body.messages).toBe(0);
      await hook(textMessage(number, from, 'What is the price?')).expect(200);
      const leads = await contactLeads(`+${from}`);
      expect(leads).toHaveLength(1);
      const list = await messages(leads[0].id).expect(200);
      expect(list.body.data.map((m: { body: string }) => m.body)).toEqual(['What is the price?', 'Hello']);
    });

    it('a person without a WhatsApp profile name gets a clearly labelled placeholder name', async () => {
      const from = waId();
      await hook(textMessage(number, from, 'Hi', { name: null })).expect(200);
      const [lead] = await contactLeads(`+${from}`);
      expect(lead.contact.fullName).toBe(`WhatsApp +${from}`);
    });

    it('a message from someone with an open lead goes to that lead, without a new one', async () => {
      const from = waId();
      const manual = await t
        .http()
        .post(`${api}/leads`)
        .auth(org.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Walk In Person', phone: `+${from}` } })
        .expect(201);
      await hook(textMessage(number, from, 'Following up on my visit', { name: 'Someone Else' })).expect(200);
      const leads = await contactLeads(`+${from}`);
      expect(leads.map((l) => l.id)).toEqual([manual.body.data.id]);
      expect(leads[0].contact.fullName).toBe('Walk In Person');
      expect((await messages(manual.body.data.id).expect(200)).body.data[0].body).toBe('Following up on my visit');
    });

    it('refuses a webhook with a missing or wrong signature and stores nothing', async () => {
      const from = waId();
      await hook(textMessage(number, from, 'x'), 'not-the-app-secret-000000').expect(401);
      await t
        .http()
        .post(`${api}/ingest/whatsapp`)
        .send(textMessage(number, from, 'x'))
        .expect(401);
      expect(await contactLeads(`+${from}`)).toHaveLength(0);
    });

    it('ignores unknown numbers, switched-off numbers and other webhook fields', async () => {
      const a = waId();
      await hook(textMessage(numberId(), a, 'to nobody')).expect(200);
      const off = await newSource(org.token, { whatsappPhoneNumberId: numberId(), whatsappToken: GOOD });
      await t.http().patch(`${api}/intake-sources/${off.data.id}`).auth(org.token, bearer).send({ active: false }).expect(200);
      const b = waId();
      await hook(textMessage(off.data.whatsappPhoneNumberId, b, 'to a switched-off number')).expect(200);
      const c = waId();
      const wrongField = textMessage(number, c, 'x');
      wrongField.entry[0].changes[0].field = 'account_update';
      await hook(wrongField).expect(200);
      for (const p of [a, b, c]) expect(await contactLeads(`+${p}`)).toHaveLength(0);
    });
  });

  describe('replying', () => {
    it('sends from the number they wrote to, with its token, and records the reply', async () => {
      const from = waId();
      const leadId = await conversationWith(from);
      cloud.nextIds.push('wamid.REPLY1');
      const r = await reply(leadId, 'Yes, it is available. When would you like to visit?', exec.token).expect(201);
      expect(r.body.data).toMatchObject({
        direction: 'OUT',
        status: 'SENT',
        body: 'Yes, it is available. When would you like to visit?',
        sentBy: { id: exec.membershipId },
      });
      const call = cloud.sent.at(-1)!;
      expect(call).toMatchObject({
        phoneNumberId: number,
        auth: `Bearer ${GOOD}`,
        body: {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: from,
          type: 'text',
          text: { body: 'Yes, it is available. When would you like to visit?', preview_url: false },
        },
      });
      const lead = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId } }));
      expect(lead.respondedAt).not.toBeNull();
      const tl = await t.http().get(`${api}/leads/${leadId}/activities`).auth(org.token, bearer).expect(200);
      expect(tl.body.data[0]).toMatchObject({ type: 'MESSAGE_SENT' });
      const audit = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityId: leadId, action: { startsWith: 'message.' } } }));
      expect(audit.map((a) => a.action).sort()).toEqual(['message.send_requested', 'message.sent']);
      expect(JSON.stringify(audit)).not.toContain(GOOD);
    });

    it('delivery updates move forward only, including one that arrives before the send finished', async () => {
      const leadId = await conversationWith(waId());
      await hook(statusUpdate(number, 'wamid.EARLY', 'delivered')).expect(200);
      cloud.nextIds.push('wamid.EARLY');
      await reply(leadId, 'Early bird').expect(201);
      const [m1] = (await messages(leadId).expect(200)).body.data;
      expect(m1).toMatchObject({ body: 'Early bird', status: 'DELIVERED' });

      await hook(statusUpdate(number, 'wamid.EARLY', 'read')).expect(200);
      await hook(statusUpdate(number, 'wamid.EARLY', 'delivered')).expect(200);
      await hook(statusUpdate(number, 'wamid.EARLY', 'failed', { errors: [{ code: 131026, title: 'Message undeliverable' }] })).expect(200);
      expect((await messages(leadId).expect(200)).body.data[0]).toMatchObject({ status: 'READ', error: null });

      cloud.nextIds.push('wamid.LATEFAIL');
      await reply(leadId, 'Will fail later').expect(201);
      await hook(statusUpdate(number, 'wamid.LATEFAIL', 'failed', { errors: [{ code: 131026, title: 'Message undeliverable' }] })).expect(
        200,
      );
      expect((await messages(leadId).expect(200)).body.data[0]).toMatchObject({ status: 'FAILED', error: '131026 Message undeliverable' });
    });

    it('shows a provider refusal as a failed message, not a sent one', async () => {
      const leadId = await conversationWith(waId());
      cloud.failures.push({ status: 400, body: { error: { message: 'Re-engagement message', code: 131047 } } });
      const r = await reply(leadId, 'Hello again').expect(201);
      expect(r.body.data).toMatchObject({ status: 'FAILED', error: 'Meta error 131047: Re-engagement message' });
      const tl = await t.http().get(`${api}/leads/${leadId}/activities`).auth(org.token, bearer).expect(200);
      expect(tl.body.data.map((a: { type: string }) => a.type)).not.toContain('MESSAGE_SENT');
      const lead = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId } }));
      expect(lead.respondedAt).toBeNull();
    });

    it('only replies within 24 hours of their last message', async () => {
      const from = waId();
      await hook(textMessage(number, from, 'Old message', { ts: nowSec() - 25 * 3600 })).expect(200);
      const [lead] = await contactLeads(`+${from}`);
      const list = await messages(lead.id).expect(200);
      expect(list.body.conversation).toMatchObject({ windowOpen: false, canReply: false, blockedReason: 'WINDOW_CLOSED' });
      expect((await reply(lead.id, 'Too late').expect(422)).body.code).toBe('WINDOW_CLOSED');
      await hook(textMessage(number, from, 'Back again')).expect(200);
      await reply(lead.id, 'Welcome back').expect(201);
    });

    it('cannot start a conversation, write to someone on Do not disturb, or use a number without a token', async () => {
      const manual = await t
        .http()
        .post(`${api}/leads`)
        .auth(org.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Never Wrote', phone: `+${waId()}` } })
        .expect(201);
      expect((await reply(manual.body.data.id, 'Hi').expect(422)).body.code).toBe('NO_CONVERSATION');

      const dndLead = await conversationWith(waId());
      await ownerTx(t, async (tx) => {
        const l = await tx.lead.findUniqueOrThrow({ where: { id: dndLead } });
        await tx.contact.update({ where: { id: l.contactId }, data: { dnd: true } });
      });
      expect((await reply(dndLead, 'Hi').expect(422)).body.code).toBe('DO_NOT_DISTURB');

      const noToken = await newSource(org.token, { whatsappPhoneNumberId: numberId() });
      const from = waId();
      await hook(textMessage(noToken.data.whatsappPhoneNumberId, from, 'Hi')).expect(200);
      const [lead] = await contactLeads(`+${from}`);
      expect((await reply(lead.id, 'Hi').expect(422)).body.code).toBe('WHATSAPP_TOKEN_MISSING');
    });

    it('validates the text', async () => {
      const leadId = await conversationWith(waId());
      await reply(leadId, '').expect(400);
      await reply(leadId, 'x'.repeat(4097)).expect(400);
      expect((await reply(leadId, '   ').expect(422)).body.code).toBe('EMPTY_MESSAGE');
    });
  });

  describe('data scope and tenant isolation', () => {
    it('a salesperson sees and replies only on leads in their scope', async () => {
      const leadId = await conversationWith(waId());
      await messages(leadId, exec.token).expect(200);
      await messages(leadId, exec2.token).expect(404);
      await reply(leadId, 'Not mine', exec2.token).expect(404);
    });

    it('another organization cannot read or reply, and its own number’s messages stay in it', async () => {
      const leadId = await conversationWith(waId());
      await messages(leadId, other.token).expect(404);
      await reply(leadId, 'Hijack', other.token).expect(404);

      const otherNumber = numberId();
      await newSource(other.token, { whatsappPhoneNumberId: otherNumber, whatsappToken: GOOD });
      const from = waId();
      await hook(textMessage(otherNumber, from, 'Hello other company')).expect(200);
      const leads = await contactLeads(`+${from}`);
      expect(leads).toHaveLength(1);
      expect(leads[0].organizationId).toBe(other.org.id);
      const own = await t
        .http()
        .get(`${api}/leads?q=${from.slice(-6)}`)
        .auth(org.token, bearer)
        .expect(200);
      expect(own.body.data).toHaveLength(0);
    });

    it('a status update for another organization’s number cannot touch this organization’s messages', async () => {
      const leadId = await conversationWith(waId());
      cloud.nextIds.push('wamid.SHARED');
      await reply(leadId, 'Mine').expect(201);
      const otherNumber = numberId();
      await newSource(other.token, { whatsappPhoneNumberId: otherNumber, whatsappToken: GOOD });
      await hook(statusUpdate(otherNumber, 'wamid.SHARED', 'read')).expect(200);
      expect((await messages(leadId).expect(200)).body.data[0]).toMatchObject({ body: 'Mine', status: 'SENT' });
    });
  });
});

describe('WhatsApp authorization matrix', () => {
  let t: TestApp;
  let leadId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const calls: Call[] = [
    {
      name: 'GET /whatsapp/status',
      perm: 'intake:read',
      run: async (tk) => (await t.http().get(`${api}/whatsapp/status`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /leads/:id/messages',
      perm: 'lead:read',
      run: async (tk) => (await t.http().get(`${api}/leads/${leadId}/messages`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /leads/:id/messages',
      perm: 'message:send',
      run: async (tk) => (await t.http().post(`${api}/leads/${leadId}/messages`).auth(tk, bearer).send({ text: 'Hi' })).status,
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'wa-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'wa-matrix', [role.key], `${role.key}@wa-matrix.test`)).token);
    }
    const lead = await t
      .http()
      .post(`${api}/leads`)
      .auth(owner.token, bearer)
      .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Person', phone: '+919820077777' } })
      .expect(201);
    leadId = lead.body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => calls.map((call) => [role.key, call.name, role.permissions.includes(call.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
    const status = await calls.find((c) => c.name === callName)!.run(tokens.get(roleKey)!);
    // Allowed callers get past authorization; then data scope (404) or a business rule (422, no conversation) may apply.
    if (allowed) expect(status).not.toBe(403);
    else expect(status).toBe(403);
  });
});
