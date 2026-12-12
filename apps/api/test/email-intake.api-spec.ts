import { CheckResult, InboundMailbox, MailDecision } from '../src/infrastructure/inbound-mail/inbound-mailbox';
import { EmailInboxService, MAX_ATTEMPTS } from '../src/modules/intake/email/email-inbox.service';
import { EmailIntakeService, MAX_EMAIL_BYTES } from '../src/modules/intake/email/email-intake.service';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `97${String(10_000_000 + ++seq * 7919).slice(-8)}`;
const mid = () => `<alert-${++seq}-${Date.now()}@mailer.portal.example>`;

/** A raw RFC 822 email, as a mailbox would hand it over. */
function email(o: {
  to: string;
  from?: string;
  subject?: string;
  text?: string;
  html?: string;
  messageId?: string | null;
  headers?: Record<string, string>;
}) {
  const head = [
    `From: ${o.from ?? '99acres <alerts@99acres.com>'}`,
    `To: ${o.to}`,
    `Subject: ${o.subject ?? 'You have received a response on your property'}`,
    'Date: Sat, 12 Dec 2026 10:15:00 +0530',
    'MIME-Version: 1.0',
    ...(o.messageId === null ? [] : [`Message-ID: ${o.messageId ?? mid()}`]),
    ...Object.entries(o.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
  ];
  const body = o.html ?? o.text ?? '';
  head.push(`Content-Type: ${o.html ? 'text/html' : 'text/plain'}; charset=utf-8`);
  return `${head.join('\r\n')}\r\n\r\n${body.replace(/\n/g, '\r\n')}\r\n`;
}

const alert = (name: string, ph: string, extra = '') =>
  [
    'Dear Advertiser,',
    'A buyer has shown interest in your project.',
    `Name: ${name}`,
    `Mobile: +91 ${ph}`,
    'Email: buyer@example.com',
    'Message: 2 BHK, loan approved',
    extra,
    'Helpline: 1800 41 99099',
  ].join('\n');

describe('Lead-alert emails', () => {
  let t: TestApp;
  let intake: EmailIntakeService;
  let inbox: EmailInboxService;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: { membershipId: string; token: string };
  let projectId: string;
  let src: { id: string; key: string; address: string };

  const intakes = async (sourceId: string, token = org.token) =>
    (await t.http().get(`${api}/intake-sources/${sourceId}/intakes`).auth(token, bearer).expect(200)).body.data;
  const leadsNamed = async (q: string, token = org.token) =>
    (
      await t
        .http()
        .get(`${api}/leads?q=${encodeURIComponent(q)}`)
        .auth(token, bearer)
        .expect(200)
    ).body.data;
  const intakeCount = () => ownerTx(t, (tx) => tx.leadIntake.count());

  async function newEmailSource(token: string, body: Record<string, unknown> = {}) {
    const res = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(token, bearer)
      .send({ name: `Alerts ${++seq}`, kind: 'EMAIL', channel: 'PORTAL_99ACRES', ...body })
      .expect(201);
    return { id: res.body.data.id as string, key: res.body.key as string, address: res.body.emailAddress as string, body: res.body };
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    intake = t.app.get(EmailIntakeService);
    inbox = t.app.get(EmailInboxService);
    org = await newOrg(t, 'mailin');
    other = await newOrg(t, 'mailin-other');
    exec = await addMember(t, org.token, 'mailin', ['sales_executive'], 'exec@mailin.test');
    const co = await t.http().post(`${api}/companies`).auth(org.token, bearer).send({ name: 'Mailin Co' }).expect(201);
    projectId = (
      await t
        .http()
        .post(`${api}/projects`)
        .auth(org.token, bearer)
        .send({ companyId: co.body.data.id, name: 'Lakeview', city: 'Pune' })
        .expect(201)
    ).body.data.id;
    src = await newEmailSource(org.token, { name: '99acres alerts', projectId, ownerId: exec.membershipId, campaign: 'Portal Q4' });
  });
  afterAll(() => t.close());

  describe('setting up a source', () => {
    it('gives an email source a lowercase key and its own address, shown once', async () => {
      const s = await newEmailSource(org.token, { allowedSenders: ['@99Acres.com', ' Alerts@MagicBricks.com '] });
      expect(s.key).toMatch(/^rk_[0-9a-f]{40}$/);
      expect(s.address).toBe(`leads+${s.key}@inbound.test`);
      expect(s.body.data).toMatchObject({ kind: 'EMAIL', allowedSenders: ['@99acres.com', 'alerts@magicbricks.com'] });
      const again = await t.http().get(`${api}/intake-sources/${s.id}`).auth(org.token, bearer).expect(200);
      expect(again.body.key).toBeUndefined();
      expect(again.body.emailAddress).toBeUndefined();
    });

    it('rejects an allowed sender that is not an address or @domain', async () => {
      const res = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: 'Bad senders', kind: 'EMAIL', channel: 'PORTAL_99ACRES', allowedSenders: ['99acres'] })
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('allowed sender');
    });

    it('website and partner sources have no email address', async () => {
      const res = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: `Form ${++seq}`, kind: 'WEB_FORM', channel: 'WEBSITE' })
        .expect(201);
      expect(res.body.emailAddress).toBeNull();
    });

    it('the website endpoint refuses an email source key', async () => {
      const res = await t.http().post(`${api}/ingest/leads`).set('X-Api-Key', src.key).send({ name: 'X', phone: phone() }).expect(403);
      expect(res.body.code).toBe('WRONG_SOURCE_KIND');
    });

    it('reports the mailbox as not connected while no mailbox is set up', async () => {
      const res = await t.http().get(`${api}/intake-sources/email-inbox`).auth(org.token, bearer).expect(200);
      expect(res.body.data).toMatchObject({ provider: 'none', connected: false, address: null });
    });
  });

  describe('turning an alert into a lead', () => {
    it('makes a lead with the source’s channel, project, owner and campaign, and logs the email', async () => {
      const ph = phone();
      const r = await intake.receive(email({ to: src.address, text: alert('Meera Kulkarni', ph, 'City: Pune') }));
      expect(r.status).toBe('CREATED');

      const [lead] = await leadsNamed('Meera Kulkarni', exec.token);
      expect(lead).toMatchObject({
        source: 'PORTAL_99ACRES',
        sourceDetail: '99acres alerts',
        campaign: 'Portal Q4',
        project: { id: projectId },
        owner: { id: exec.membershipId },
        requirements: '2 BHK, loan approved',
        contact: {
          phone: `+91${ph}`,
          email: 'buyer@example.com',
          city: 'Pune',
          // Asking about a listing allows a call back, not marketing messages.
          consent: { call: true, whatsapp: false, sms: false, email: false },
        },
      });
      const tasks = await t.http().get(`${api}/tasks?leadId=${lead.id}`).auth(exec.token, bearer).expect(200);
      expect(tasks.body.data[0]).toMatchObject({ type: 'FOLLOW_UP', title: 'Call Meera Kulkarni (new 99acres alerts lead)' });

      const [log] = await intakes(src.id);
      expect(log).toMatchObject({
        status: 'CREATED',
        leadId: lead.id,
        phoneLast4: ph.slice(-4),
        origin: 'email:alerts@99acres.com',
        email: { from: 'alerts@99acres.com', subject: 'You have received a response on your property', text: null },
      });
      expect(log.fields).toEqual(expect.arrayContaining(['name', 'phone', 'email', 'city', 'message']));
    });

    it('reads HTML alerts laid out as a table', async () => {
      const ph = phone();
      const html = `<table><tr><td>Buyer Name</td><td>Arjun&nbsp;Nair</td></tr><tr><td>Contact Number</td><td>${ph}</td></tr></table>`;
      expect((await intake.receive(email({ to: src.address, html }))).status).toBe('CREATED');
      expect(await leadsNamed('Arjun Nair')).toHaveLength(1);
    });

    it('handles the same email once, however often it is read', async () => {
      const id = mid();
      const raw = email({ to: src.address, messageId: id, text: alert('Once Only', phone()) });
      const first = await intake.receive(raw);
      const before = await intakeCount();
      const again = await intake.receive(raw);
      expect(again).toEqual({ status: 'SEEN', intakeId: (first as { intakeId: string }).intakeId });
      expect(await intakeCount()).toBe(before);
      expect(await leadsNamed('Once Only')).toHaveLength(1);
    });

    it('identifies an email without a Message-ID by its content', async () => {
      const raw = email({ to: src.address, messageId: null, text: alert('No Message Id', phone()) });
      expect((await intake.receive(raw)).status).toBe('CREATED');
      expect((await intake.receive(raw)).status).toBe('SEEN');
    });

    it('adds a second alert for the same person to their open lead', async () => {
      const ph = phone();
      await intake.receive(email({ to: src.address, text: alert('Repeat Buyer', ph) }));
      const r = await intake.receive(email({ to: src.address, text: alert('Repeat Buyer', ph) }));
      expect(r.status).toBe('REPEAT');
      expect(await leadsNamed('Repeat Buyer')).toHaveLength(1);
    });

    it('finds the key in the delivery headers of a forwarded email, in any letter case', async () => {
      const r = await intake.receive(
        email({
          to: 'sales@builder.example',
          headers: { 'Delivered-To': src.address.replace('rk_', 'RK_').toUpperCase() },
          text: alert('Forwarded Buyer', phone()),
        }),
      );
      expect(r.status).toBe('CREATED');
    });
  });

  describe('what is refused', () => {
    it('logs an alert from a sender not on the list, with its text, and makes no lead', async () => {
      const s = await newEmailSource(org.token, { allowedSenders: ['@magicbricks.com'] });
      const r = await intake.receive(email({ to: s.address, text: alert('Wrong Sender', phone()) }));
      expect(r).toMatchObject({ status: 'REJECTED', reason: expect.stringContaining('alerts@99acres.com') });
      expect(await leadsNamed('Wrong Sender')).toHaveLength(0);
      const [log] = await intakes(s.id);
      expect(log.status).toBe('REJECTED');
      expect(log.email.text).toContain('Name: Wrong Sender');

      const ok = await intake.receive(
        email({ to: s.address, from: 'MagicBricks <Leads@MagicBricks.com>', text: alert('Right Sender', phone()) }),
      );
      expect(ok.status).toBe('CREATED');
    });

    it('logs an alert without a labelled phone number, once, and says what was missing', async () => {
      const raw = email({ to: src.address, text: 'Name: No Number\nCall the buyer at 9876543210 soon.' });
      const r = await intake.receive(raw);
      expect(r).toMatchObject({ status: 'REJECTED', reason: expect.stringContaining('phone') });
      const n = await intakeCount();
      expect((await intake.receive(raw)).status).toBe('SEEN');
      expect(await intakeCount()).toBe(n);
      expect(await leadsNamed('No Number')).toHaveLength(0);
    });

    it('logs an alert without a name, and one with a number that is not a phone number', async () => {
      expect(await intake.receive(email({ to: src.address, text: `Mobile: ${phone()}` }))).toMatchObject({
        status: 'REJECTED',
        reason: expect.stringContaining('name'),
      });
      expect(await intake.receive(email({ to: src.address, text: 'Name: Bad Number\nMobile: 00000 000' }))).toMatchObject({
        status: 'REJECTED',
        reason: 'phone: not a valid phone number',
      });
    });

    it('ignores emails with no key, an unknown key, a web form key or a switched-off source, and stores nothing', async () => {
      const form = await t
        .http()
        .post(`${api}/intake-sources`)
        .auth(org.token, bearer)
        .send({ name: `Form ${++seq}`, kind: 'API', channel: 'WEBSITE' })
        .expect(201);
      const off = await newEmailSource(org.token);
      await t.http().patch(`${api}/intake-sources/${off.id}`).auth(org.token, bearer).send({ active: false }).expect(200);
      const before = await intakeCount();
      for (const to of [
        'leads@inbound.test',
        `leads+rk_${'0'.repeat(40)}@inbound.test`,
        `leads+${form.body.key}@inbound.test`,
        off.address,
      ]) {
        expect((await intake.receive(email({ to, text: alert('Ignored Buyer', phone()) }))).status).toBe('IGNORED');
      }
      expect(await intakeCount()).toBe(before);
      expect(await leadsNamed('Ignored Buyer')).toHaveLength(0);
    });

    it('ignores an email far larger than an alert', async () => {
      const r = await intake.receive(email({ to: src.address, text: alert('Huge', phone(), 'x'.repeat(MAX_EMAIL_BYTES)) }));
      expect(r.status).toBe('IGNORED');
    });

    it('stops taking the old address once the key is rotated', async () => {
      const s = await newEmailSource(org.token);
      const rotated = await t.http().post(`${api}/intake-sources/${s.id}/rotate-key`).auth(org.token, bearer).expect(200);
      expect(rotated.body.key).toMatch(/^rk_[0-9a-f]{40}$/);
      expect(rotated.body.emailAddress).toBe(`leads+${rotated.body.key}@inbound.test`);
      expect((await intake.receive(email({ to: s.address, text: alert('Old Address', phone()) }))).status).toBe('IGNORED');
      expect((await intake.receive(email({ to: rotated.body.emailAddress, text: alert('New Address', phone()) }))).status).toBe('CREATED');
    });
  });

  describe('checking the mailbox', () => {
    class FakeMailbox extends InboundMailbox {
      readonly provider = 'imap';
      readonly configured = true;
      fail: Error | null = null;
      constructor(public messages: string[]) {
        super();
      }
      async check(handler: (raw: Buffer) => Promise<MailDecision>): Promise<CheckResult> {
        if (this.fail) throw this.fail;
        const r: CheckResult = { fetched: 0, done: 0, retry: 0 };
        const keep: string[] = [];
        for (const m of this.messages) {
          r.fetched++;
          if ((await handler(Buffer.from(m))) === 'done') r.done++;
          else {
            r.retry++;
            keep.push(m);
          }
        }
        this.messages = keep;
        return r;
      }
    }
    let real: InboundMailbox;
    const swap = (m: InboundMailbox) => ((inbox as unknown as { mailbox: InboundMailbox }).mailbox = m);
    beforeAll(() => (real = inbox.mailbox));
    afterAll(() => swap(real));

    it('handles every unread email, marks them read and records the check', async () => {
      const box = new FakeMailbox([
        email({ to: src.address, text: alert('Inbox One', phone()) }),
        email({ to: 'leads@inbound.test', text: 'not for anyone' }),
        email({ to: src.address, text: 'Name: Inbox Two' }),
      ]);
      swap(box);
      expect(await inbox.checkNow()).toEqual({ fetched: 3, done: 3, retry: 0 });
      expect(box.messages).toHaveLength(0);
      expect(await leadsNamed('Inbox One')).toHaveLength(1);
      const st = (await t.http().get(`${api}/intake-sources/email-inbox`).auth(org.token, bearer).expect(200)).body.data;
      expect(st).toMatchObject({
        provider: 'imap',
        connected: true,
        address: 'leads@inbound.test',
        lastError: null,
        lastResult: { fetched: 3, done: 3 },
      });
    });

    it('leaves an email that fails unread, and sets it aside after repeated failures', async () => {
      const box = new FakeMailbox([email({ to: src.address, text: alert('Flaky', phone()) })]);
      swap(box);
      const receive = jest.spyOn(intake, 'receive').mockRejectedValue(new Error('database unavailable'));
      try {
        for (let i = 1; i < MAX_ATTEMPTS; i++) expect(await inbox.checkNow()).toMatchObject({ retry: 1, done: 0 });
        expect(box.messages).toHaveLength(1);
        expect(await inbox.checkNow()).toMatchObject({ retry: 0, done: 1 });
        expect(box.messages).toHaveLength(0);
      } finally {
        receive.mockRestore();
      }
    });

    it('records a mailbox that cannot be reached as not connected, without the password', async () => {
      const box = new FakeMailbox([]);
      box.fail = new Error('Invalid credentials (Failure)');
      swap(box);
      await expect(inbox.checkNow()).rejects.toThrow('Invalid credentials');
      const st = (await t.http().get(`${api}/intake-sources/email-inbox`).auth(org.token, bearer).expect(200)).body.data;
      expect(st).toMatchObject({ connected: false, lastError: 'Invalid credentials (Failure)' });
    });
  });

  describe('tenant isolation', () => {
    it('an alert lands only in the organization whose address it was sent to', async () => {
      const theirs = await newEmailSource(other.token);
      await intake.receive(email({ to: theirs.address, text: alert('Other Org Buyer', phone()) }));
      expect(await leadsNamed('Other Org Buyer', other.token)).toHaveLength(1);
      expect(await leadsNamed('Other Org Buyer', org.token)).toHaveLength(0);
      await t.http().get(`${api}/intake-sources/${theirs.id}/intakes`).auth(org.token, bearer).expect(404);
      await t.http().get(`${api}/intake-sources/${src.id}/intakes`).auth(other.token, bearer).expect(404);
    });

    it('an email carrying two organizations’ addresses goes to the first one only', async () => {
      const theirs = await newEmailSource(other.token);
      const r = await intake.receive(email({ to: `${src.address}, ${theirs.address}`, text: alert('Two Address Buyer', phone()) }));
      expect(r.status).toBe('CREATED');
      expect(await leadsNamed('Two Address Buyer', org.token)).toHaveLength(1);
      expect(await leadsNamed('Two Address Buyer', other.token)).toHaveLength(0);
    });
  });
});
