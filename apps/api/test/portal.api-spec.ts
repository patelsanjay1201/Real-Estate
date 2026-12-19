import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';
import { inventory, PRICE } from './booking-fixture';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9196${String(40_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const PDF = Buffer.from('%PDF-1.4\nportal test file\n%%EOF');

type Member = { membershipId: string; token: string };

describe('Customer portal', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: Member;
  let exec2: Member;
  let inv: Awaited<ReturnType<typeof inventory>>;

  const lead = async (email: string | undefined, token = exec.token, name = `Buyer ${++seq}`) =>
    (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: name, phone: phone(), ...(email ? { email } : {}) } })
        .expect(201)
    ).body.data.id as string;
  const book = async (leadId: string, approve = true) => {
    const [unit] = await inv.units(1);
    const b = (
      await t
        .http()
        .post(`${api}/leads/${leadId}/bookings`)
        .auth(exec.token, bearer)
        .send({ unitId: unit, agreedPriceMinor: PRICE })
        .expect(201)
    ).body.data;
    if (approve) await t.http().post(`${api}/bookings/${b.id}/approve`).auth(org.token, bearer).expect(200);
    return b.id as string;
  };
  const grant = (leadId: string, token = org.token, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}/leads/${leadId}/portal-access`).auth(token, bearer).send(body);
  const requestCode = (email: string, organization = 'portal') =>
    t.http().post(`${api}/portal/auth/request-code`).send({ organization, email });
  const verify = (email: string, code: string, organization = 'portal') =>
    t.http().post(`${api}/portal/auth/verify`).send({ organization, email, code });
  const lastCode = (email: string) => {
    const mail = [...t.mail.sent].reverse().find((m) => m.to === email && /sign-in code/.test(m.subject));
    const m = mail?.text.match(/code is (\d{6})/);
    if (!m) throw new Error(`No code email for ${email}`);
    return m[1];
  };
  const codesSent = (email: string) => t.mail.sent.filter((m) => m.to === email && /sign-in code/.test(m.subject)).length;
  async function signIn(email: string, organization = 'portal') {
    await requestCode(email, organization).expect(202);
    return (await verify(email, lastCode(email), organization).expect(200)).body.data.accessToken as string;
  }
  /** A customer with a confirmed booking, an approved plan, one confirmed and one unconfirmed payment, and two documents. */
  async function customer() {
    const email = `buyer${++seq}@example.com`;
    const leadId = await lead(email);
    const bookingId = await book(leadId);
    await t
      .http()
      .put(`${api}/bookings/${bookingId}/payment-plan`)
      .auth(exec.token, bearer)
      .send({
        installments: [
          { name: 'On booking', dueDate: day(-10), amountMinor: '85000000' },
          { name: 'On possession', dueDate: day(90), amountMinor: '765000000' },
        ],
      })
      .expect(200);
    await t.http().post(`${api}/bookings/${bookingId}/payment-plan/submit`).auth(exec.token, bearer).expect(200);
    await t.http().post(`${api}/bookings/${bookingId}/payment-plan/approve`).auth(org.token, bearer).expect(200);
    const pay = async (amountMinor: string) =>
      (
        await t
          .http()
          .post(`${api}/bookings/${bookingId}/payments`)
          .auth(exec.token, bearer)
          .send({ amountMinor, receivedOn: day(0), method: 'BANK_TRANSFER', reference: `UTR${++seq}` })
          .expect(201)
      ).body.data.id as string;
    const confirmed = await pay('50000000');
    await t.http().post(`${api}/payments/${confirmed}/confirm`).auth(org.token, bearer).expect(200);
    await pay('1000'); // recorded, not confirmed: never shown to the customer
    const upload = async (name: string) =>
      (
        await t
          .http()
          .post(`${api}/leads/${leadId}/documents`)
          .auth(exec.token, bearer)
          .field('category', 'PAN')
          .attach('file', PDF, name)
          .expect(201)
      ).body.data.id as string;
    const docId = await upload('pan.pdf');
    const archivedId = await upload('old.pdf');
    await t.http().post(`${api}/documents/${archivedId}/archive`).auth(org.token, bearer).send({ reason: 'Wrong file' }).expect(200);
    await grant(leadId).expect(201);
    return { email, leadId, bookingId, docId, archivedId };
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'portal');
    other = await newOrg(t, 'portal-x');
    exec = await addMember(t, org.token, 'portal', ['sales_executive'], 'exec@portal.test');
    exec2 = await addMember(t, org.token, 'portal', ['sales_executive'], 'exec2@portal.test');
    const head = await addMember(t, org.token, 'portal', ['sales_head'], 'head@portal.test');
    inv = await inventory(t, org.token, head.token);
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('giving access', () => {
    it('gives access to a customer with a confirmed booking, emails the sign-in link, and records it', async () => {
      const email = `Grant${++seq}@Example.com`;
      const leadId = await lead(email);
      const pending = await book(leadId, false);
      expect((await grant(leadId).expect(422)).body.code).toBe('NO_CONFIRMED_BOOKING');
      await t.http().post(`${api}/bookings/${pending}/approve`).auth(org.token, bearer).expect(200);
      await grant(leadId, exec.token).expect(403);
      const res = (await grant(leadId).expect(201)).body.data;
      expect(res).toMatchObject({ email: email.toLowerCase(), status: 'ACTIVE', emailDelivered: true });
      const mail = t.mail.sent.at(-1)!;
      expect(mail.to).toBe(email.toLowerCase());
      expect(mail.text).toContain('/portal/login?org=portal');
      const view = (await t.http().get(`${api}/leads/${leadId}/portal-access`).auth(exec.token, bearer).expect(200)).body.data;
      expect(view).toMatchObject({ eligible: true, account: { status: 'ACTIVE', email: email.toLowerCase() } });
      expect((await grant(leadId).expect(409)).body.code).toBe('PORTAL_ALREADY_ACTIVE');
      const act = await ownerTx(t, (tx) => tx.leadActivity.findFirst({ where: { leadId, type: 'PORTAL_ACCESS_GRANTED' } }));
      expect(act).toBeTruthy();
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'portal.access_granted', entityId: res.id } }));
      expect(audit).toBeTruthy();
    });

    it('needs an email, and one email belongs to one customer', async () => {
      const noEmail = await lead(undefined);
      await book(noEmail);
      expect((await grant(noEmail).expect(422)).body.code).toBe('EMAIL_REQUIRED');
      await grant(noEmail, org.token, { email: 'not-an-email' }).expect(400);
      await grant(noEmail, org.token, { email: 'x@example.com', extra: 1 }).expect(400);
      const first = `shared${++seq}@example.com`;
      const a = await lead(first);
      await book(a);
      await grant(a).expect(201);
      expect((await grant(noEmail, org.token, { email: first }).expect(409)).body.code).toBe('EMAIL_IN_USE');
      await grant(noEmail, org.token, { email: `own${seq}@example.com` }).expect(201);
      await expect(
        ownerTx(t, (tx) => tx.$executeRaw`UPDATE portal_accounts SET email = 'UPPER@EXAMPLE.COM' WHERE contact_id IS NOT NULL`),
      ).rejects.toThrow(/portal_accounts_email_lower/);
    });

    it('takes access away at once, and can give it back', async () => {
      const c = await customer();
      const token = await signIn(c.email);
      await t.http().get(`${api}/portal/me`).auth(token, bearer).expect(200);
      await t.http().post(`${api}/leads/${c.leadId}/portal-access/revoke`).auth(exec.token, bearer).expect(403);
      const r = (await t.http().post(`${api}/leads/${c.leadId}/portal-access/revoke`).auth(org.token, bearer).expect(200)).body.data;
      expect(r.status).toBe('REVOKED');
      await t.http().get(`${api}/portal/me`).auth(token, bearer).expect(401);
      const before = codesSent(c.email);
      await requestCode(c.email).expect(202);
      expect(codesSent(c.email)).toBe(before);
      expect((await t.http().post(`${api}/leads/${c.leadId}/portal-access/revoke`).auth(org.token, bearer).expect(422)).body.code).toBe(
        'PORTAL_NOT_ACTIVE',
      );
      await grant(c.leadId).expect(201);
      const again = await signIn(c.email);
      await t.http().get(`${api}/portal/me`).auth(again, bearer).expect(200);
      await t.http().get(`${api}/portal/me`).auth(token, bearer).expect(401);
      await expect(
        ownerTx(t, (tx) => tx.$executeRaw`UPDATE portal_accounts SET status = 'REVOKED' WHERE id = ${r.id}::uuid`),
      ).rejects.toThrow(/portal_accounts_revoked/);
    });
  });

  describe('signing in', () => {
    it('answers the same for unknown addresses and organizations, and sends nothing', async () => {
      const before = t.mail.sent.length;
      const a = (await requestCode('nobody@example.com').expect(202)).body;
      const b = (await requestCode('nobody@example.com', 'no-such-org').expect(202)).body;
      expect(a).toEqual(b);
      expect(t.mail.sent.length).toBe(before);
      await t.http().post(`${api}/portal/auth/request-code`).send({ organization: 'portal', email: 'bad' }).expect(400);
      expect((await verify('nobody@example.com', '123456').expect(401)).body.code).toBe('INVALID_CODE');
      expect((await verify('nobody@example.com', '123456', 'no-such-org').expect(401)).body.code).toBe('INVALID_CODE');
      await verify('nobody@example.com', '12345').expect(400);
    });

    it('a code works once, only for its organization, and only within its time', async () => {
      const c = await customer();
      await requestCode(c.email.toUpperCase()).expect(202);
      const code = lastCode(c.email);
      await verify(c.email, code, 'portal-x').expect(401);
      const ok = (await verify(c.email, code).expect(200)).body.data;
      expect(ok.accessToken).toEqual(expect.any(String));
      expect(new Date(ok.expiresAt).getTime()).toBeGreaterThan(Date.now() + 11 * 3_600_000);
      await verify(c.email, code).expect(401);
      await requestCode(c.email).expect(202);
      const late = lastCode(c.email);
      await ownerTx(
        t,
        (tx) => tx.$executeRaw`UPDATE portal_login_codes SET expires_at = now() - interval '1 second' WHERE used_at IS NULL`,
      );
      await verify(c.email, late).expect(401);
      const stored = await ownerTx(t, (tx) => tx.portalLoginCode.findMany({ where: { account: { email: c.email } } }));
      expect(stored.every((s) => !s.codeHash.includes(late) && /^[0-9a-f]{64}$/.test(s.codeHash))).toBe(true);
      const signedIn = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'portal.signed_in', actorType: 'CUSTOMER' } }));
      expect(signedIn).toBeTruthy();
    });

    it('allows five wrong tries per code; a new code replaces the old one; at most five codes an hour', async () => {
      const c = await customer();
      await requestCode(c.email).expect(202);
      const code = lastCode(c.email);
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) await verify(c.email, wrong).expect(401);
      await verify(c.email, code).expect(401);
      await requestCode(c.email).expect(202);
      const old = lastCode(c.email);
      await requestCode(c.email).expect(202);
      const fresh = lastCode(c.email);
      if (old !== fresh) await verify(c.email, old).expect(401);
      await verify(c.email, fresh).expect(200);
      // Three codes so far this hour; two more are sent, then none.
      await requestCode(c.email).expect(202);
      await resetRateLimits();
      await requestCode(c.email).expect(202);
      const before = codesSent(c.email);
      await requestCode(c.email).expect(202);
      expect(codesSent(c.email)).toBe(before);
    });

    it('simultaneous guesses never use more than the allowed tries', async () => {
      const c = await customer();
      await requestCode(c.email).expect(202);
      const code = lastCode(c.email);
      const wrong = code === '000000' ? '111111' : '000000';
      await Promise.all(Array.from({ length: 8 }, () => verify(c.email, wrong)));
      const rows = await ownerTx(t, (tx) => tx.portalLoginCode.findMany({ where: { account: { email: c.email }, usedAt: null } }));
      expect(rows.every((r) => r.attempts <= 5)).toBe(true);
    });

    it('keeps portal and staff tokens apart, and signing out ends the session', async () => {
      const c = await customer();
      const token = await signIn(c.email);
      await t.http().get(`${api}/leads`).auth(token, bearer).expect(401);
      await t.http().get(`${api}/portal/me`).auth(org.token, bearer).expect(401);
      await t.http().get(`${api}/portal/me`).auth('garbage', bearer).expect(401);
      await t.http().get(`${api}/portal/me`).expect(401);
      await t.http().post(`${api}/portal/auth/sign-out`).auth(token, bearer).expect(204);
      await t.http().get(`${api}/portal/me`).auth(token, bearer).expect(401);
    });
  });

  describe("the customer's view", () => {
    it('shows only their confirmed bookings with verified money, progress and documents', async () => {
      const c = await customer();
      await book(c.leadId, false); // a booking still waiting for approval is not shown
      const someoneElse = await customer();
      const token = await signIn(c.email);
      const me = (await t.http().get(`${api}/portal/me`).auth(token, bearer).expect(200)).body.data;
      expect(me).toMatchObject({ email: c.email, organization: { slug: 'portal' } });
      const list = (await t.http().get(`${api}/portal/bookings`).auth(token, bearer).expect(200)).body.data;
      expect(list.map((b: { id: string }) => b.id)).toEqual([c.bookingId]);
      expect(list[0]).toMatchObject({ status: 'CONFIRMED', agreedPriceMinor: PRICE, currency: 'INR' });
      const d = (await t.http().get(`${api}/portal/bookings/${c.bookingId}`).auth(token, bearer).expect(200)).body.data;
      expect(d.totals).toEqual({
        agreedMinor: PRICE,
        paidMinor: '50000000',
        outstandingMinor: '800000000',
        overdueMinor: '35000000',
        refundedMinor: '0',
      });
      expect(d.installments.map((i: { state: string }) => i.state)).toEqual(['OVERDUE', 'DUE']);
      expect(d.payments).toEqual([
        {
          id: expect.any(String),
          receipt: expect.stringMatching(/^RCPT-\d+$/),
          amountMinor: '50000000',
          receivedOn: day(0),
          method: 'BANK_TRANSFER',
        },
      ]);
      // F-12: the receipt for their payment, without staff names or bank references; never someone else's.
      const r = (await t.http().get(`${api}/portal/payments/${d.payments[0].id}/receipt`).auth(token, bearer).expect(200)).body.data;
      expect(r).toMatchObject({ receipt: d.payments[0].receipt, amountMinor: '50000000', booking: { id: c.bookingId } });
      expect(r).not.toHaveProperty('confirmedBy');
      expect(r).not.toHaveProperty('reference');
      const theirs = (
        await t
          .http()
          .get(`${api}/portal/bookings`)
          .auth(await signIn(someoneElse.email), bearer)
          .expect(200)
      ).body.data;
      expect(theirs).toHaveLength(1);
      const otherPay = await ownerTx(t, (tx) => tx.payment.findFirstOrThrow({ where: { bookingId: someoneElse.bookingId } }));
      await t.http().get(`${api}/portal/payments/${otherPay.id}/receipt`).auth(token, bearer).expect(404);
      expect(d.onboarding.steps.length).toBeGreaterThan(0);
      expect(Object.keys(d.onboarding.steps[0]).sort()).toEqual(['dueAt', 'name', 'required', 'status']);
      expect(d.documents.map((x: { id: string }) => x.id)).toEqual([c.docId]);
      expect(JSON.stringify(d)).not.toMatch(/storageKey|reference|UTR|recordedBy|phone/);
      await t.http().get(`${api}/portal/bookings/${someoneElse.bookingId}`).auth(token, bearer).expect(404);
    });

    it('downloads their own documents (audited), never archived ones or anyone else’s', async () => {
      const c = await customer();
      const someoneElse = await customer();
      const token = await signIn(c.email);
      const res = await t
        .http()
        .get(`${api}/portal/documents/${c.docId}/content`)
        .auth(token, bearer)
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (x: Buffer) => chunks.push(x));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect((res.body as Buffer).equals(PDF)).toBe(true);
      expect(res.headers['content-disposition']).toContain('attachment');
      expect(res.headers['cache-control']).toBe('private, no-store');
      await t.http().get(`${api}/portal/documents/${c.archivedId}/content`).auth(token, bearer).expect(404);
      await t.http().get(`${api}/portal/documents/${someoneElse.docId}/content`).auth(token, bearer).expect(404);
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirst({ where: { action: 'document.downloaded', entityId: c.docId, actorType: 'CUSTOMER' } }),
      );
      expect(audit).toBeTruthy();
    });
  });

  describe('scope and isolation', () => {
    it("keeps staff to the lead's data scope", async () => {
      const c = await customer();
      await t.http().get(`${api}/leads/${c.leadId}/portal-access`).auth(exec2.token, bearer).expect(404);
    });

    it('keeps each organization’s customers apart, even with the same email', async () => {
      const c = await customer();
      // The other organization gives the same email address access to its own customer.
      const otherExec = await addMember(t, other.token, 'portal-x', ['sales_executive'], 'exec@portal-x.test');
      const otherHead = await addMember(t, other.token, 'portal-x', ['sales_head'], 'head@portal-x.test');
      const otherInv = await inventory(t, other.token, otherHead.token);
      const [unit] = await otherInv.units(1);
      const otherLead = await lead(c.email, otherExec.token);
      const ob = (
        await t
          .http()
          .post(`${api}/leads/${otherLead}/bookings`)
          .auth(otherExec.token, bearer)
          .send({ unitId: unit, agreedPriceMinor: PRICE })
          .expect(201)
      ).body.data.id;
      await t.http().post(`${api}/bookings/${ob}/approve`).auth(other.token, bearer).expect(200);
      await t.http().get(`${api}/leads/${c.leadId}/portal-access`).auth(other.token, bearer).expect(404);
      await grant(c.leadId, other.token).expect(404);
      await t.http().post(`${api}/leads/${c.leadId}/portal-access/revoke`).auth(other.token, bearer).expect(404);
      await grant(otherLead, other.token).expect(201);
      const a = await signIn(c.email, 'portal');
      const b = await signIn(c.email, 'portal-x');
      const aList = (await t.http().get(`${api}/portal/bookings`).auth(a, bearer).expect(200)).body.data.map((x: { id: string }) => x.id);
      const bList = (await t.http().get(`${api}/portal/bookings`).auth(b, bearer).expect(200)).body.data.map((x: { id: string }) => x.id);
      expect(aList).toEqual([c.bookingId]);
      expect(bList).toEqual([ob]);
      await t.http().get(`${api}/portal/bookings/${c.bookingId}`).auth(b, bearer).expect(404);
      await t.http().get(`${api}/portal/documents/${c.docId}/content`).auth(b, bearer).expect(404);
    });
  });
});

describe('Portal access authorization matrix', () => {
  let t: TestApp;
  let leadId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const cases_: Call[] = [
    {
      name: 'GET /leads/:id/portal-access',
      perm: 'lead:read',
      run: (tk) => status(t.http().get(`${api}/leads/${leadId}/portal-access`).auth(tk, bearer)),
    },
    {
      name: 'POST /leads/:id/portal-access',
      perm: 'portal:manage',
      run: (tk) => status(t.http().post(`${api}/leads/${leadId}/portal-access`).auth(tk, bearer).send({ email: 'bad' })),
    },
    {
      name: 'POST /leads/:id/portal-access/revoke',
      perm: 'portal:manage',
      run: (tk) => status(t.http().post(`${api}/leads/${leadId}/portal-access/revoke`).auth(tk, bearer)),
    },
  ];
  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'portal-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'portal-matrix', [role.key], `${role.key}@portal-matrix.test`)).token);
    }
    leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(owner.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Buyer', phone: '+919820066666' } })
        .expect(201)
    ).body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const code = await cases_.find((c) => c.name === name)!.run(tokens.get(roleKey)!);
    if (allowed) expect(code).not.toBe(403);
    else expect(code).toBe(403);
  });
});
