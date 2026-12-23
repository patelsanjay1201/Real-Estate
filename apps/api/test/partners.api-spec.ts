import { PrismaClient, SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, login, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';
import { inventory, PRICE, uniq } from './booking-fixture';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9197${String(50_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const uuid = '00000000-0000-7000-8000-000000000000';
const DAY = 86_400_000;

type Member = { membershipId: string; token: string };

describe('Channel partners', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let head: Member;
  /** A second owner, who decides what the first one requested. */
  let boss: Member;
  let finance: Member;
  let finance2: Member;
  let exec: Member;
  let manager: Member;
  let marketing: Member;
  let inv: Awaited<ReturnType<typeof inventory>>;

  const get = (path: string, token = org.token) => t.http().get(`${api}${path}`).auth(token, bearer);
  const post = (path: string, body: object = {}, token = org.token) => t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const patch = (path: string, body: object, token = org.token) => t.http().patch(`${api}${path}`).auth(token, bearer).send(body);

  const partnerBody = (extra: object = {}) => ({
    firmName: uniq('Realty'),
    reraNumber: uniq('A518'),
    contactName: 'Priya Broker',
    phone: phone(),
    commissionType: 'PERCENT',
    commissionRateBps: 200,
    ...extra,
  });
  async function partner(extra: object = {}, token = org.token) {
    const p = (await post('/partners', partnerBody(extra), token).expect(201)).body.data;
    await post(`/partners/${p.id}/activate`, {}, token).expect(200);
    return p.id as string;
  }
  const customer = (extra: object = {}) => ({ fullName: `Buyer ${++seq}`, phone: phone(), customerConsent: true, ...extra });
  const register = (partnerId: string, body: object = customer(), token = org.token) =>
    post(`/partners/${partnerId}/registrations`, body, token);
  const walkIn = async (body: object, token = org.token) =>
    (await post('/leads', { source: 'WALK_IN', contact: body }, token).expect(201)).body.data.id as string;
  /** A booking of a lead, requested by the owner and approved by the second owner. */
  async function book(leadId: string, approve = true, price = PRICE) {
    const [unitId] = await inv.units(1);
    const b = (await post(`/leads/${leadId}/bookings`, { unitId, agreedPriceMinor: price }).expect(201)).body.data;
    if (approve) await post(`/bookings/${b.id}/approve`, {}, boss.token).expect(200);
    return b.id as string;
  }
  async function cancelBooking(id: string) {
    await post(`/bookings/${id}/cancellation`, { reason: 'Changed their mind' }).expect(200);
    await post(`/bookings/${id}/cancellation/approve`, {}, boss.token).expect(200);
  }
  const commissionOf = async (bookingId: string) => ownerTx(t, (tx) => tx.partnerCommission.findFirst({ where: { bookingId } }));
  const age = (registrationId: string, days: number) =>
    ownerTx(t, async (tx) => {
      const r = await tx.partnerLeadRegistration.findUniqueOrThrow({ where: { id: registrationId } });
      await tx.partnerLeadRegistration.update({
        where: { id: registrationId },
        data: {
          registeredAt: new Date(r.registeredAt.getTime() - days * DAY),
          protectedUntil: r.protectedUntil && new Date(r.protectedUntil.getTime() - days * DAY),
        },
      });
    });
  const closeLead = (leadId: string) => post(`/leads/${leadId}/stage`, { stage: 'closed_lost', lostReason: 'Not now' }).expect(200);

  // Partner portal
  const invite = (partnerId: string, email: string, token = org.token) =>
    post(`/partners/${partnerId}/users`, { fullName: 'Portal Person', email }, token);
  const requestCode = (email: string, organization = 'partners') =>
    t.http().post(`${api}/partner-portal/auth/request-code`).send({ organization, email });
  const verify = (email: string, code: string, organization = 'partners') =>
    t.http().post(`${api}/partner-portal/auth/verify`).send({ organization, email, code });
  const codes = (email: string) => t.mail.sent.filter((m) => m.to === email && /sign-in code/.test(m.subject));
  const lastCode = (email: string) => /code is (\d{6})/.exec(codes(email).at(-1)!.text)![1];
  async function signIn(partnerId: string, email = `${uniq('p')}@broker.test`) {
    await invite(partnerId, email).expect(201);
    await requestCode(email).expect(202);
    return (await verify(email, lastCode(email)).expect(200)).body.data.accessToken as string;
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'partners');
    other = await newOrg(t, 'partners-x');
    head = await addMember(t, org.token, 'partners', ['sales_head'], 'head@partners.test');
    boss = await addMember(t, org.token, 'partners', ['org_owner'], 'boss@partners.test');
    finance = await addMember(t, org.token, 'partners', ['finance'], 'fin@partners.test');
    finance2 = await addMember(t, org.token, 'partners', ['finance'], 'fin2@partners.test');
    exec = await addMember(t, org.token, 'partners', ['sales_executive'], 'exec@partners.test');
    manager = await addMember(t, org.token, 'partners', ['sales_manager'], 'mgr@partners.test');
    marketing = await addMember(t, org.token, 'partners', ['marketing_manager'], 'mkt@partners.test');
    inv = await inventory(t, org.token, head.token);
    // Company-scoped roles see the company's projects only once their branch is set.
    const companyId = (await get('/companies').expect(200)).body.data[0].id;
    const branch = (await post('/branches', { companyId, name: 'Pune' }).expect(201)).body.data.id;
    for (const m of [head, finance, finance2, marketing]) await patch(`/members/${m.membershipId}`, { branchId: branch }).expect(200);
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('registry', () => {
    it('starts pending, and is activated only with a RERA number and commission terms', async () => {
      const bare = (await post('/partners', { firmName: 'Bare Realty', contactName: 'A B', phone: phone() }).expect(201)).body.data;
      expect(bare).toMatchObject({ status: 'PENDING', commission: null, reraNumber: null });
      expect((await post(`/partners/${bare.id}/activate`).expect(422)).body.code).toBe('PARTNER_INCOMPLETE');
      expect((await register(bare.id).expect(422)).body.code).toBe('PARTNER_NOT_ACTIVE');
      await patch(`/partners/${bare.id}`, { reraNumber: ' a518 0001 ', commissionType: 'FIXED', commissionFixedMinor: '5000000' }).expect(
        200,
      );
      const p = (await post(`/partners/${bare.id}/activate`).expect(200)).body.data;
      expect(p).toMatchObject({
        status: 'ACTIVE',
        reraNumber: 'A5180001',
        commission: { type: 'FIXED', fixedMinor: '5000000', rateBps: null },
      });
      expect((await patch(`/partners/${bare.id}`, { reraNumber: '' }).expect(422)).body.code).toBe('PARTNER_INCOMPLETE');
    });

    it('refuses bad input, mismatched terms and a RERA number already used', async () => {
      await post('/partners', partnerBody({ pan: 'NOTAPAN' })).expect(400);
      await post('/partners', partnerBody({ gstin: '123' })).expect(400);
      await post('/partners', partnerBody({ commissionRateBps: 10_001 })).expect(400);
      await post('/partners', partnerBody({ status: 'ACTIVE' })).expect(400);
      expect((await post('/partners', partnerBody({ phone: '12345' })).expect(422)).body.code).toBe('INVALID_PHONE');
      expect((await post('/partners', partnerBody({ commissionFixedMinor: '100' })).expect(422)).body.code).toBe('COMMISSION_TERMS');
      expect((await post('/partners', partnerBody({ managerId: finance.membershipId })).expect(422)).body.code).toBe('UNKNOWN_MANAGER');
      const reraNumber = uniq('A1');
      await post('/partners', partnerBody({ reraNumber })).expect(201);
      expect((await post('/partners', partnerBody({ reraNumber: reraNumber.toLowerCase() })).expect(409)).body.code).toBe('RERA_IN_USE');
      // Another organization may work with the same agent.
      await post('/partners', partnerBody({ reraNumber }), other.token).expect(201);
    });

    it('shows full PAN and GSTIN only to people who handle commissions, and never logs them', async () => {
      const p = (await post('/partners', partnerBody({ pan: 'abcde1234f', gstin: '27ABCDE1234F1Z5' })).expect(201)).body.data;
      expect((await get(`/partners/${p.id}`, finance.token).expect(200)).body.data).toMatchObject({
        pan: 'ABCDE1234F',
        gstin: '27ABCDE1234F1Z5',
      });
      for (const m of [head, manager, marketing]) {
        const seen = (await get(`/partners/${p.id}`, m.token).expect(200)).body.data;
        expect(seen).toMatchObject({ pan: '******234F', gstin: '***********F1Z5' });
      }
      await patch(`/partners/${p.id}`, { pan: 'ZZZZZ9999Z' }).expect(200);
      const logs = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityId: p.id } }));
      expect(logs.map((l) => l.action).sort()).toEqual(['partner.created', 'partner.updated']);
      expect(JSON.stringify(logs)).not.toMatch(/ABCDE1234F|ZZZZZ9999Z/);
      expect(logs.find((l) => l.action === 'partner.updated')!.after).toMatchObject({ panChanged: true, gstinChanged: false });
    });

    it('checks the version, filters and pages', async () => {
      const p = (await post('/partners', partnerBody({ firmName: 'Zebra Homes' })).expect(201)).body.data;
      await patch(`/partners/${p.id}`, { city: 'Pune' }).set('If-Match', `"${p.version}"`).expect(200);
      await patch(`/partners/${p.id}`, { city: 'Nashik' }).set('If-Match', `"${p.version}"`).expect(412);
      const found = (await get('/partners?q=zebra&status=PENDING').expect(200)).body;
      expect(found.data.map((x: { id: string }) => x.id)).toEqual([p.id]);
      const first = (await get('/partners?limit=1').expect(200)).body;
      expect(first.page.hasMore).toBe(true);
      const second = (await get(`/partners?limit=1&cursor=${first.page.nextCursor}`).expect(200)).body;
      expect(second.data[0].id).not.toBe(first.data[0].id);
    });
  });

  describe('protection window', () => {
    it('makes a lead for a new customer and protects it for the partner for 90 days', async () => {
      const id = await partner({ firmName: 'First Realty', managerId: exec.membershipId });
      const r = (await register(id, customer({ projectId: inv.projectId, requirements: '3 BHK, high floor' })).expect(201)).body.data;
      expect(r).toMatchObject({
        status: 'PROTECTED',
        partner: { id },
        registeredBy: { kind: 'MEMBER' },
        lead: { stage: { name: 'New inquiry' } },
      });
      const days = (new Date(r.protectedUntil).getTime() - new Date(r.registeredAt).getTime()) / DAY;
      expect(days).toBe(90);
      const lead = (await get(`/leads/${r.lead.id}`).expect(200)).body.data;
      expect(lead).toMatchObject({ source: 'CHANNEL_PARTNER', sourceDetail: 'First Realty', owner: { id: exec.membershipId } });
      const touch = await ownerTx(t, (tx) => tx.leadTouch.findFirst({ where: { leadId: r.lead.id } }));
      expect(touch).toMatchObject({ eventType: 'partner', eventId: r.id, isFirst: true });
      const task = await ownerTx(t, (tx) => tx.task.findFirst({ where: { leadId: r.lead.id, status: 'OPEN' } }));
      expect(task).toMatchObject({ assigneeId: exec.membershipId });
      const badge = (await get(`/leads/${r.lead.id}/partner-registrations`, exec.token).expect(200)).body.data;
      expect(badge).toEqual([expect.objectContaining({ status: 'PROTECTED', partner: { id, firmName: 'First Realty' } })]);
      expect(JSON.stringify(badge)).not.toMatch(/commission|rate/i);
      const notice = (await get('/notifications', exec.token).expect(200)).body.data[0];
      expect(notice.title).toBe('First Realty registered a new customer');
      const events = await ownerTx(t, (tx) => tx.domainEvent.findMany({ where: { entityId: r.id } }));
      expect(events.map((e) => e.type)).toEqual(['partner.lead_registered']);
    });

    it('needs the customer consent, a valid phone and a project of this organization', async () => {
      const id = await partner();
      await register(id, customer({ customerConsent: false })).expect(400);
      await register(id, { ...customer(), customerConsent: undefined }).expect(400);
      expect((await register(id, customer({ phone: '99999' })).expect(422)).body.code).toBe('INVALID_PHONE');
      expect((await register(id, customer({ projectId: uuid })).expect(422)).body.code).toBe('UNKNOWN_PROJECT');
    });

    it.each([
      ['phone', (c: { phone: string }) => ({ phone: c.phone })],
      ['second phone number', (c: { altPhone: string }) => ({ phone: c.altPhone })],
      ['email', (c: { email: string }) => ({ email: c.email.toUpperCase() })],
    ])('records a customer already being worked as a duplicate, matched by %s', async (_, pick) => {
      const known = { fullName: 'Known Person', phone: phone(), altPhone: phone(), email: `${uniq('k')}@example.com` };
      const leadId = await walkIn(known);
      const id = await partner();
      const before = await ownerTx(t, (tx) => tx.lead.count());
      const r = (await register(id, customer(pick(known as never))).expect(201)).body.data;
      expect(r).toMatchObject({ status: 'DUPLICATE', protectedUntil: null, lead: { id: leadId } });
      expect(await ownerTx(t, (tx) => tx.lead.count())).toBe(before);
      const act = await ownerTx(t, (tx) => tx.leadActivity.findFirst({ where: { leadId, type: 'PARTNER_REGISTERED' } }));
      expect(act?.data).toMatchObject({ status: 'DUPLICATE' });
    });

    it('two partners registering one new customer at once: exactly one is protected', async () => {
      const ids = await Promise.all([partner(), partner(), partner(), partner()]);
      for (let round = 0; round < 3; round++) {
        const c = customer({ email: `${uniq('race')}@example.com` });
        const rs = await Promise.all(ids.map((id) => register(id, c)));
        expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 201]);
        const states = rs.map((r) => r.body.data.status).sort();
        expect(states).toEqual(['DUPLICATE', 'DUPLICATE', 'DUPLICATE', 'PROTECTED']);
        expect(await ownerTx(t, (tx) => tx.lead.count({ where: { contact: { phone: c.phone } } }))).toBe(1);
      }
    });

    it('a partner registering while the customer is entered directly leaves one contact and no error', async () => {
      const id = await partner();
      for (let round = 0; round < 3; round++) {
        const c = customer();
        const [r] = await Promise.all([
          register(id, c),
          post('/leads', { source: 'WALK_IN', contact: { fullName: c.fullName, phone: c.phone } }),
        ]);
        expect(r.status).toBe(201);
        expect(await ownerTx(t, (tx) => tx.contact.count({ where: { phone: c.phone } }))).toBe(1);
      }
    });

    it('tells a partner who registers the same customer again that they already have', async () => {
      const id = await partner();
      const c = customer();
      await register(id, c).expect(201);
      expect((await register(id, c).expect(409)).body.code).toBe('ALREADY_REGISTERED');
    });

    it('holds after the lead is closed until it runs out, then another partner can register the customer', async () => {
      const [a, b] = [await partner(), await partner()];
      const c = customer();
      const first = (await register(a, c).expect(201)).body.data;
      await closeLead(first.lead.id);
      expect((await register(b, c).expect(201)).body.data.status).toBe('DUPLICATE');
      await age(first.id, 90);
      expect((await get(`/partners/${a}/registrations?status=EXPIRED`).expect(200)).body.data[0].id).toBe(first.id);
      expect((await get(`/partners/${a}/registrations?status=PROTECTED`).expect(200)).body.data).toEqual([]);
      const second = (await register(b, c).expect(201)).body.data;
      expect(second.status).toBe('PROTECTED');
      expect(second.lead.id).not.toBe(first.lead.id);
      const row = await ownerTx(t, (tx) => tx.partnerLeadRegistration.findUniqueOrThrow({ where: { id: first.id } }));
      expect(row.status).toBe('EXPIRED');
    });

    it('uses the organization setting for new registrations only', async () => {
      const id = await partner();
      const before = (await register(id).expect(201)).body.data;
      await t.http().put(`${api}/partners/settings`).auth(org.token, bearer).send({ protectionDays: 0 }).expect(400);
      await t.http().put(`${api}/partners/settings`).auth(org.token, bearer).send({ protectionDays: 30 }).expect(200);
      const after = (await register(id).expect(201)).body.data;
      const days = (r: { protectedUntil: string; registeredAt: string }) =>
        (Date.parse(r.protectedUntil) - Date.parse(r.registeredAt)) / DAY;
      expect(days(after)).toBe(30);
      const rows = (await get(`/partners/${id}/registrations`).expect(200)).body.data;
      expect(days(rows.find((r: { id: string }) => r.id === before.id))).toBe(90);
      await t.http().put(`${api}/partners/settings`).auth(org.token, bearer).send({ protectionDays: 90 }).expect(200);
      expect((await get('/partners/settings', manager.token).expect(200)).body.data).toEqual({ protectionDays: 90 });
    });

    it('is released early by someone allowed to, with a reason, once', async () => {
      const id = await partner();
      const r = (await register(id).expect(201)).body.data;
      await post(`/partner-registrations/${r.id}/release`, { reason: 'x' }).expect(400);
      await post(`/partner-registrations/${r.id}/release`, { reason: 'Partner agreed' }, finance.token).expect(403);
      const done = (await post(`/partner-registrations/${r.id}/release`, { reason: 'Partner agreed' }).expect(200)).body.data;
      expect(done).toMatchObject({ status: 'RELEASED', released: { reason: 'Partner agreed' } });
      expect((await post(`/partner-registrations/${r.id}/release`, { reason: 'Again please' }).expect(422)).body.code).toBe(
        'NOT_PROTECTED',
      );
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'partner.protection_released', entityId: r.id } }));
      expect(audit?.after).toMatchObject({ reason: 'Partner agreed' });
      expect(await commissionOf(await book(r.lead.id))).toBeNull();
    });

    it('shows members only registrations on leads in their data scope, with phones masked for Marketing', async () => {
      const id = await partner();
      const r = (await register(id, customer({ projectId: inv.projectId })).expect(201)).body.data;
      expect((await get(`/partners/${id}/registrations`, manager.token).expect(200)).body.data).toEqual([]);
      await get(`/leads/${r.lead.id}/partner-registrations`, manager.token).expect(404);
      const seen = (await get(`/partners/${id}/registrations`, marketing.token).expect(200)).body.data;
      expect(seen).toHaveLength(1);
      expect(seen[0].customer.phone).toMatch(/^\+91\*+\d{3}$/);
    });
  });

  describe('merging leads', () => {
    const merge = (keep: string, otherLeadId: string) => post(`/leads/${keep}/merge`, { otherLeadId });

    it('carries protection to the surviving customer, so the booking still earns the commission', async () => {
      const id = await partner();
      const r = (await register(id).expect(201)).body.data;
      const direct = await walkIn({ fullName: 'Same Person', phone: phone() });
      await merge(direct, r.lead.id).expect(200);
      const badge = (await get(`/leads/${direct}/partner-registrations`).expect(200)).body.data;
      expect(badge).toEqual([expect.objectContaining({ id: r.id, status: 'PROTECTED' })]);
      expect(await commissionOf(await book(direct))).toMatchObject({ partnerId: id, registrationId: r.id });
    });

    it('waits for a person when two partners protect the two customers', async () => {
      const [a, b] = [await partner(), await partner()];
      const ra = (await register(a).expect(201)).body.data;
      const rb = (await register(b).expect(201)).body.data;
      expect((await merge(ra.lead.id, rb.lead.id).expect(422)).body.code).toBe('TWO_PARTNERS');
      await post(`/partner-registrations/${ra.id}/release`, { reason: 'Second partner brought them' }).expect(200);
      await merge(ra.lead.id, rb.lead.id).expect(200);
      expect(await commissionOf(await book(ra.lead.id))).toMatchObject({ partnerId: b });
    });

    it('keeps one protection when the same partner registered both, and lets an expired one step aside', async () => {
      const [a, b] = [await partner(), await partner()];
      const r1 = (await register(a).expect(201)).body.data;
      const r2 = (await register(a).expect(201)).body.data;
      await merge(r1.lead.id, r2.lead.id).expect(200);
      const states = async (lead: string) =>
        ((await get(`/leads/${lead}/partner-registrations`).expect(200)).body.data as { id: string; status: string }[]).map((x) => [
          x.id,
          x.status,
        ]);
      expect(await states(r1.lead.id)).toEqual([
        [r2.id, 'DUPLICATE'],
        [r1.id, 'PROTECTED'],
      ]);
      const old = (await register(a).expect(201)).body.data;
      await age(old.id, 91);
      const live = (await register(b).expect(201)).body.data;
      await merge(old.lead.id, live.lead.id).expect(200);
      expect(await states(old.lead.id)).toEqual([
        [live.id, 'PROTECTED'],
        [old.id, 'EXPIRED'],
      ]);
    });
  });

  describe('commissions', () => {
    const list = async (q = '', token = org.token) => (await get(`/partner-commissions${q}`, token).expect(200)).body.data;
    async function draft(extra: object = {}, price = PRICE) {
      const partnerId = await partner(extra);
      const r = (await register(partnerId, customer({ projectId: inv.projectId })).expect(201)).body.data;
      const bookingId = await book(r.lead.id, true, price);
      const c = (await commissionOf(bookingId))!;
      return { partnerId, leadId: r.lead.id as string, registrationId: r.id as string, bookingId, id: c.id, c };
    }

    it('drafts one commission when the booking is confirmed, on the agreed price', async () => {
      const partnerId = await partner();
      const r = (await register(partnerId, customer({ projectId: inv.projectId })).expect(201)).body.data;
      const bookingId = await book(r.lead.id, false, '800000000');
      expect(await commissionOf(bookingId)).toBeNull();
      await post(`/bookings/${bookingId}/approve`, {}, boss.token).expect(200);
      expect((await post(`/bookings/${bookingId}/approve`, {}, boss.token).expect(422)).body.code).toBe('BOOKING_NOT_PENDING');
      const rows = await list(`?partnerId=${partnerId}`, finance.token);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        status: 'DRAFT',
        basisMinor: '800000000',
        computedMinor: '16000000',
        amountMinor: '16000000',
        terms: { type: 'PERCENT', rateBps: 200 },
        allowed: { submit: true, decide: false, markPaid: false },
      });
      const notice = (await get('/notifications', finance.token).expect(200)).body.data[0];
      expect(notice).toMatchObject({ kind: 'partner.commission_created', link: '/partners/commissions' });
    });

    it('uses the terms of the day the customer was registered, for a fixed amount too', async () => {
      const partnerId = await partner({ commissionType: 'FIXED', commissionRateBps: undefined, commissionFixedMinor: '2500000' });
      const r = (await register(partnerId).expect(201)).body.data;
      await patch(`/partners/${partnerId}`, { commissionType: 'PERCENT', commissionRateBps: 500 }).expect(200);
      expect(await commissionOf(await book(r.lead.id))).toMatchObject({ commissionType: 'FIXED', computedMinor: 2_500_000n });
      const later = (await register(partnerId).expect(201)).body.data;
      expect(await commissionOf(await book(later.lead.id))).toMatchObject({ commissionType: 'PERCENT', rateBps: 500 });
    });

    it('gives none to a duplicate or an expired protection, but approval taking long does not cost the partner', async () => {
      const partnerId = await partner();
      const c = { fullName: 'Direct', phone: phone() };
      const direct = await walkIn(c);
      await register(partnerId, customer({ phone: c.phone })).expect(201);
      expect(await commissionOf(await book(direct))).toBeNull();

      const gone = (await register(partnerId).expect(201)).body.data;
      await age(gone.id, 91);
      expect(await commissionOf(await book(gone.lead.id))).toBeNull();

      const slow = (await register(partnerId).expect(201)).body.data;
      const bookingId = await book(slow.lead.id, false);
      // Requested on day 89, decided on day 91.
      await age(slow.id, 91);
      await ownerTx(t, (tx) => tx.booking.update({ where: { id: bookingId }, data: { createdAt: new Date(Date.now() - 2 * DAY) } }));
      await post(`/bookings/${bookingId}/approve`, {}, boss.token).expect(200);
      expect(await commissionOf(bookingId)).toMatchObject({ registrationId: slow.id });
    });

    it('covers the customer when they come back directly while protected', async () => {
      const partnerId = await partner();
      const c = customer();
      const r = (await register(partnerId, c).expect(201)).body.data;
      await closeLead(r.lead.id);
      const again = await walkIn({ fullName: c.fullName, phone: c.phone });
      expect(await commissionOf(await book(again))).toMatchObject({ partnerId });
    });

    it('is sent by one person, approved by another, then marked paid', async () => {
      const { id } = await draft();
      expect((await post(`/partner-commissions/${id}/approve`, {}, head.token).expect(422)).body.code).toBe('COMMISSION_STATUS');
      await post(`/partner-commissions/${id}/submit`, {}, head.token).expect(403);
      await post(`/partner-commissions/${id}/submit`, {}, finance.token).expect(200);
      expect((await list('?awaitingMyDecision=yes', finance.token)).map((c: { id: string }) => c.id)).not.toContain(id);
      const waiting = (await list('?awaitingMyDecision=yes', head.token)).find((c: { id: string }) => c.id === id);
      expect(waiting.allowed).toEqual({ submit: false, decide: true, markPaid: false });
      await post(`/partner-commissions/${id}/approve`, {}, finance.token).expect(403);
      await post(`/partner-commissions/${id}/reject`, { reason: 'Not mine to decide' }, finance.token).expect(403);
      expect((await post(`/partner-commissions/${id}/mark-paid`, { reference: 'UTR1' }, finance.token).expect(422)).body.code).toBe(
        'COMMISSION_STATUS',
      );
      await post(`/partner-commissions/${id}/approve`, {}, head.token).expect(200);
      const paid = (await post(`/partner-commissions/${id}/mark-paid`, { reference: 'UTR123' }, finance.token).expect(200)).body.data;
      expect(paid).toMatchObject({ status: 'PAID', paid: { reference: 'UTR123' } });
      await post(`/partner-commissions/${id}/mark-paid`, { reference: 'UTR124' }, finance.token).expect(422);
      const actions = await ownerTx(t, (tx) => tx.auditLog.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } }));
      expect(actions.map((a) => a.action)).toEqual([
        'partner.commission_created',
        'partner.commission_submitted',
        'partner.commission_approved',
        'partner.commission_paid',
      ]);
    });

    it('needs a reason to change the amount, never more than the price, and can be sent back and corrected', async () => {
      const { id } = await draft();
      const submit = (body: object) => post(`/partner-commissions/${id}/submit`, body, finance.token);
      expect((await submit({ amountMinor: '15000000' }).expect(422)).body.code).toBe('ADJUST_REASON_REQUIRED');
      expect((await submit({ amountMinor: '850000001', adjustReason: 'Too much' }).expect(422)).body.code).toBe('COMMISSION_TOO_LARGE');
      await submit({ amountMinor: '-5', adjustReason: 'Negative' }).expect(400);
      await submit({ amountMinor: '15000000', adjustReason: 'Shared with another agent' }).expect(200);
      const back = (await post(`/partner-commissions/${id}/reject`, { reason: 'Attach the invoice' }, head.token).expect(200)).body.data;
      expect(back).toMatchObject({ status: 'DRAFT', returnReason: 'Attach the invoice', submittedBy: null });
      const again = (await submit({}).expect(200)).body.data;
      expect(again).toMatchObject({ status: 'PENDING_APPROVAL', amountMinor: '17000000', adjustReason: null });
      await post(`/partner-commissions/${id}/approve`, {}, head.token).set('If-Match', '"0"').expect(412);
    });

    it('two approvals or payments at once count once', async () => {
      const { id } = await draft();
      await post(`/partner-commissions/${id}/submit`, {}, finance.token).expect(200);
      const approvals = await Promise.all([head, finance2].map((m) => post(`/partner-commissions/${id}/approve`, {}, m.token)));
      expect(approvals.map((r) => r.status).sort()).toEqual([200, 422]);
      const pays = await Promise.all(
        [finance, finance2].map((m) => post(`/partner-commissions/${id}/mark-paid`, { reference: 'UTR9' }, m.token)),
      );
      expect(pays.map((r) => r.status).sort()).toEqual([200, 422]);
    });

    it('is cancelled with the booking, and one already paid is flagged to get back', async () => {
      const unpaid = await draft();
      await post(`/partner-commissions/${unpaid.id}/submit`, {}, finance.token).expect(200);
      await post(`/partner-commissions/${unpaid.id}/approve`, {}, head.token).expect(200);
      await cancelBooking(unpaid.bookingId);
      expect((await commissionOf(unpaid.bookingId))!.status).toBe('CANCELLED');
      await post(`/partner-commissions/${unpaid.id}/mark-paid`, { reference: 'UTR5' }, finance.token).expect(422);

      const paid = await draft();
      await post(`/partner-commissions/${paid.id}/submit`, {}, finance.token).expect(200);
      await post(`/partner-commissions/${paid.id}/approve`, {}, head.token).expect(200);
      await post(`/partner-commissions/${paid.id}/mark-paid`, { reference: 'UTR6' }, finance.token).expect(200);
      await cancelBooking(paid.bookingId);
      const recover = await list('?toRecover=yes', finance.token);
      expect(recover.map((c: { id: string }) => c.id)).toEqual([paid.id]);
      expect(recover[0]).toMatchObject({ status: 'PAID', bookingCancelledAt: expect.any(String) });
      const notice = (await get('/notifications', finance.token).expect(200)).body.data[0];
      expect(notice.title).toMatch(/already paid/);
    });

    it('the database refuses a self-approved commission and changes to the computed amount', async () => {
      const { id, c } = await draft();
      await expect(
        ownerTx(t, (tx) =>
          tx.partnerCommission.update({
            where: { id },
            data: {
              status: 'APPROVED',
              submittedById: finance.membershipId,
              submittedAt: new Date(),
              decidedById: finance.membershipId,
              decidedAt: new Date(),
            },
          }),
        ),
      ).rejects.toThrow(/partner_commissions_approved/);
      const app = new PrismaClient({ datasourceUrl: process.env.APP_DATABASE_URL });
      const asApp = (sql: string) =>
        app.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.org_id', ${org.org.id}, true)`;
          return tx.$executeRawUnsafe(sql);
        });
      await expect(asApp(`UPDATE partner_commissions SET computed_minor = 1 WHERE id = '${c.id}'`)).rejects.toThrow(/permission denied/);
      await expect(asApp(`DELETE FROM partner_lead_registrations`)).rejects.toThrow(/permission denied/);
      await expect(asApp(`UPDATE partner_lead_registrations SET protected_until = now()`)).rejects.toThrow(/permission denied/);
      await app.$disconnect();
    });
  });

  describe('partner portal', () => {
    it('signs in with an emailed code, used once, and answers the same for unknown addresses', async () => {
      const id = await partner();
      const email = `${uniq('sign')}@broker.test`;
      await invite(id, email).expect(201);
      expect(t.mail.sent.at(-1)!.text).toContain('/partner/login?org=partners');
      expect((await invite(id, email).expect(409)).body.code).toBe('PORTAL_ALREADY_ACTIVE');
      expect((await invite(await partner(), email).expect(409)).body.code).toBe('EMAIL_IN_USE');
      const known = await requestCode(email).expect(202);
      const unknown = await requestCode('nobody@broker.test').expect(202);
      expect(unknown.body).toEqual(known.body);
      expect(codes('nobody@broker.test')).toHaveLength(0);
      const code = lastCode(email);
      const token = (await verify(email, code).expect(200)).body.data.accessToken;
      expect((await verify(email, code).expect(401)).body.code).toBe('INVALID_CODE');
      expect((await get('/partner-portal/me', token).expect(200)).body.data).toMatchObject({ email, protectionDays: 90 });
      await t.http().post(`${api}/partner-portal/auth/sign-out`).auth(token, bearer).expect(204);
      await get('/partner-portal/me', token).expect(401);
    });

    it('locks a code after five wrong tries', async () => {
      const email = `${uniq('lock')}@broker.test`;
      await invite(await partner(), email).expect(201);
      await requestCode(email).expect(202);
      const code = lastCode(email);
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) await verify(email, wrong).expect(401);
      await verify(email, code).expect(401);
    });

    it('registers a customer and shows the stage of their own lead', async () => {
      const id = await partner({ firmName: 'Portal Realty', managerId: exec.membershipId });
      const token = await signIn(id);
      const projects = (await get('/partner-portal/projects', token).expect(200)).body.data;
      expect(Object.keys(projects[0] ?? { id: 1, name: 1, city: 1 }).sort()).toEqual(['city', 'id', 'name']);
      const c = customer({ projectId: inv.projectId });
      const r = (await post('/partner-portal/leads', c, token).expect(201)).body.data;
      expect(r).toMatchObject({ status: 'PROTECTED', stage: 'New inquiry', customer: { name: c.fullName, phone: c.phone } });
      const row = await ownerTx(t, (tx) => tx.partnerLeadRegistration.findUniqueOrThrow({ where: { id: r.id }, include: { lead: true } }));
      expect(row.registeredById).toBeNull();
      expect(row.lead).toMatchObject({ source: 'CHANNEL_PARTNER', ownerId: exec.membershipId, createdById: null });
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'partner.lead_registered', entityId: r.id } }));
      expect(audit).toMatchObject({ actorType: 'PARTNER', actorId: row.partnerUserId });
      await closeLead(row.leadId);
      expect((await get('/partner-portal/leads', token).expect(200)).body.data[0].stage).toBe('Closed lost');
    });

    it('tells a partner a customer is a duplicate and nothing else about them', async () => {
      const token = await signIn(await partner());
      const known = { fullName: 'Secret Existing Name', phone: phone(), email: `${uniq('sec')}@private.test` };
      const leadId = await walkIn(known, exec.token);
      const r = (await post('/partner-portal/leads', customer({ phone: known.phone }), token).expect(201)).body;
      expect(r.data).toMatchObject({ status: 'DUPLICATE', stage: null, protectedUntil: null });
      const text = JSON.stringify([r, (await get('/partner-portal/leads', token).expect(200)).body]);
      for (const secret of [known.fullName, known.email, leadId, 'exec', 'New inquiry', 'WALK_IN']) expect(text).not.toContain(secret);
    });

    it('keeps partners apart, and hides an amount until it is approved', async () => {
      const [a, b] = [await partner(), await partner()];
      const [ta, tb] = [await signIn(a), await signIn(b)];
      const c = customer({ projectId: inv.projectId });
      const r = (await post('/partner-portal/leads', c, ta).expect(201)).body.data;
      const leadId = (await ownerTx(t, (tx) => tx.partnerLeadRegistration.findUniqueOrThrow({ where: { id: r.id } }))).leadId;
      const bookingId = await book(leadId);
      const { id } = (await commissionOf(bookingId))!;
      const mine = async (token: string) => (await get('/partner-portal/commissions', token).expect(200)).body.data;
      expect(await mine(ta)).toEqual([expect.objectContaining({ status: 'IN_REVIEW', amountMinor: null, customer: c.fullName })]);
      await post(`/partner-commissions/${id}/submit`, {}, finance.token).expect(200);
      await post(`/partner-commissions/${id}/approve`, {}, head.token).expect(200);
      expect(await mine(ta)).toEqual([expect.objectContaining({ status: 'APPROVED', amountMinor: '17000000' })]);
      expect(await mine(tb)).toEqual([]);
      expect((await get('/partner-portal/leads', tb).expect(200)).body.data).toEqual([]);
    });

    it('ends at once when access is taken away or the partner is suspended', async () => {
      const id = await partner();
      const email = `${uniq('rev')}@broker.test`;
      const token = await signIn(id, email);
      const [user] = (await get(`/partners/${id}/users`).expect(200)).body.data;
      await post(`/partners/${id}/users/${user.id}/revoke`).expect(200);
      await get('/partner-portal/me', token).expect(401);
      await invite(id, email).expect(201);
      await get('/partner-portal/me', token).expect(401); // the old session stays ended
      await requestCode(email).expect(202);
      const fresh = (await verify(email, lastCode(email)).expect(200)).body.data.accessToken;
      await get('/partner-portal/me', fresh).expect(200);
      await post(`/partners/${id}/suspend`, { reason: 'Registration lapsed' }).expect(200);
      await get('/partner-portal/me', fresh).expect(401);
      const sent = codes(email).length;
      await requestCode(email).expect(202);
      expect(codes(email)).toHaveLength(sent);
      expect((await register(id).expect(422)).body.code).toBe('PARTNER_NOT_ACTIVE');
    });

    it('refuses staff tokens, and staff routes refuse partner tokens', async () => {
      const token = await signIn(await partner());
      await get('/partner-portal/me', org.token).expect(401);
      await get('/partners', token).expect(401);
      await get('/portal/me', token).expect(401);
    });
  });

  it('keeps organizations apart: another organization gets 404 for every partner record', async () => {
    const id = await partner();
    const r = (await register(id, customer({ projectId: inv.projectId })).expect(201)).body.data;
    const c = (await commissionOf(await book(r.lead.id)))!;
    const email = `${uniq('iso')}@broker.test`;
    const user = (await invite(id, email).expect(201)).body.data;
    const x = other.token;
    const calls = [
      get(`/partners/${id}`, x),
      patch(`/partners/${id}`, { city: 'X' }, x),
      post(`/partners/${id}/activate`, {}, x),
      post(`/partners/${id}/suspend`, { reason: 'Hijack' }, x),
      get(`/partners/${id}/users`, x),
      post(`/partners/${id}/users`, { fullName: 'Hi Jack', email: 'h@x.test' }, x),
      post(`/partners/${id}/users/${user.id}/revoke`, {}, x),
      get(`/partners/${id}/registrations`, x),
      register(id, customer(), x),
      post(`/partner-registrations/${r.id}/release`, { reason: 'Hijack' }, x),
      get(`/leads/${r.lead.id}/partner-registrations`, x),
      post(`/partner-commissions/${c.id}/submit`, {}, x),
      post(`/partner-commissions/${c.id}/approve`, {}, x),
      post(`/partner-commissions/${c.id}/reject`, { reason: 'Hijack' }, x),
      post(`/partner-commissions/${c.id}/mark-paid`, { reference: 'UTR' }, x),
    ];
    for (const call of calls) expect((await call).status).toBe(404);
    expect(JSON.stringify((await get('/partners', x).expect(200)).body)).not.toContain(id);
    expect((await get('/partner-commissions', x).expect(200)).body.data).toEqual([]);
    // The same address signing in to the other organization finds nothing.
    await requestCode(email, 'partners-x').expect(202);
    expect(codes(email)).toHaveLength(0);
    // Row-level security holds even for a query without an organization filter.
    const app = new PrismaClient({ datasourceUrl: process.env.APP_DATABASE_URL });
    await app.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${other.org.id}, true)`;
      expect(await tx.channelPartner.count({ where: { id } })).toBe(0);
      expect(await tx.partnerLeadRegistration.count()).toBe(0);
      expect(await tx.partnerCommission.count()).toBe(0);
      expect(await tx.partnerUser.count()).toBe(0);
      expect(await tx.partnerLoginCode.count()).toBe(0);
      expect(await tx.partnerSession.count()).toBe(0);
    });
    await app.$disconnect();
  });

  describe('authorization matrix', () => {
    const routes: [string, PermissionKey[], (token: string) => Promise<number>][] = [
      ['GET /partners', ['partner:read'], async (k) => (await get('/partners', k)).status],
      ['POST /partners', ['partner:manage'], async (k) => (await post('/partners', partnerBody(), k)).status],
      ['GET /partners/settings', ['partner:read'], async (k) => (await get('/partners/settings', k)).status],
      [
        'PUT /partners/settings',
        ['partner:manage'],
        async (k) => (await t.http().put(`${api}/partners/settings`).auth(k, bearer).send({ protectionDays: 90 })).status,
      ],
      ['GET /partners/:id', ['partner:read'], async (k) => (await get(`/partners/${uuid}`, k)).status],
      ['PATCH /partners/:id', ['partner:manage'], async (k) => (await patch(`/partners/${uuid}`, {}, k)).status],
      ['POST /partners/:id/activate', ['partner:manage'], async (k) => (await post(`/partners/${uuid}/activate`, {}, k)).status],
      [
        'POST /partners/:id/suspend',
        ['partner:manage'],
        async (k) => (await post(`/partners/${uuid}/suspend`, { reason: 'Test' }, k)).status,
      ],
      ['GET /partners/:id/users', ['partner:read'], async (k) => (await get(`/partners/${uuid}/users`, k)).status],
      [
        'POST /partners/:id/users',
        ['partner:manage'],
        async (k) => (await post(`/partners/${uuid}/users`, { fullName: 'Aa', email: 'a@b.test' }, k)).status,
      ],
      [
        'POST /partners/:id/users/:userId/revoke',
        ['partner:manage'],
        async (k) => (await post(`/partners/${uuid}/users/${uuid}/revoke`, {}, k)).status,
      ],
      [
        'GET /partners/:id/registrations',
        ['partner:read', 'lead:read'],
        async (k) => (await get(`/partners/${uuid}/registrations`, k)).status,
      ],
      ['POST /partners/:id/registrations', ['partner:read', 'lead:create'], async (k) => (await register(uuid, customer(), k)).status],
      [
        'POST /partner-registrations/:id/release',
        ['partner:release'],
        async (k) => (await post(`/partner-registrations/${uuid}/release`, { reason: 'Test' }, k)).status,
      ],
      ['GET /leads/:id/partner-registrations', ['lead:read'], async (k) => (await get(`/leads/${uuid}/partner-registrations`, k)).status],
      ['GET /partner-commissions', ['partner:read', 'booking:read'], async (k) => (await get('/partner-commissions', k)).status],
      [
        'POST /partner-commissions/:id/submit',
        ['partner:commission:manage'],
        async (k) => (await post(`/partner-commissions/${uuid}/submit`, {}, k)).status,
      ],
      [
        'POST /partner-commissions/:id/approve',
        ['partner:commission:approve'],
        async (k) => (await post(`/partner-commissions/${uuid}/approve`, {}, k)).status,
      ],
      [
        'POST /partner-commissions/:id/reject',
        ['partner:commission:approve'],
        async (k) => (await post(`/partner-commissions/${uuid}/reject`, { reason: 'Test' }, k)).status,
      ],
      [
        'POST /partner-commissions/:id/mark-paid',
        ['partner:commission:manage'],
        async (k) => (await post(`/partner-commissions/${uuid}/mark-paid`, { reference: 'UTR' }, k)).status,
      ],
    ];

    it.each(SYSTEM_ROLES.map((r) => [r.key, r] as const))('%s', async (key, role) => {
      let token = org.token;
      if (key !== 'org_owner') {
        await addMember(t, org.token, 'partners', [key], `matrix-${key}@partners.test`);
        token = await login(t, `matrix-${key}@partners.test`, undefined, 'partners');
      }
      for (const [name, needs, run] of routes) {
        const allowed = needs.every((p) => role.permissions.includes(p));
        expect([name, (await run(token)) !== 403]).toEqual([name, allowed]);
      }
    });

    it('needs sign-in everywhere', async () => {
      for (const [, , run] of routes) expect(await run('nope')).toBe(401);
    });
  });
});
