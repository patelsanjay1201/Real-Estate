import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';
import { inventory, PRICE } from './booking-fixture';

/** Fix list F-02 (review G-20, G-50): after Booked, the agreement and payments move the lead to Closed won. */
const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9194${String(50_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
type Member = { membershipId: string; token: string };

// PRICE is ₹85,00,000: 10% due 20 days ago, 40% due 5 days ago, 50% in 60 days.
const PLAN = {
  installments: [
    { name: 'On booking', dueDate: day(-20), amountMinor: '85000000' },
    { name: 'On agreement', dueDate: day(-5), amountMinor: '340000000' },
    { name: 'On possession', dueDate: day(60), amountMinor: '425000000' },
  ],
};

describe('Agreement for sale and the stages after Booked', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: Member;
  let admin: Member;
  let head: Member;
  let inv: Awaited<ReturnType<typeof inventory>>;

  const post = (path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const stageOf = async (leadId: string) =>
    (await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId }, include: { stage: true } }))).stage.key;

  /** exec requests, the owner approves: the lead is Booked. */
  async function booked() {
    const [unit] = await inv.units(1);
    const leadId = (
      await post('/leads', exec.token, { source: 'WALK_IN', contact: { fullName: `Buyer ${++seq}`, phone: phone() } }).expect(201)
    ).body.data.id as string;
    const b = (await post(`/leads/${leadId}/bookings`, exec.token, { unitId: unit, agreedPriceMinor: PRICE }).expect(201)).body.data;
    await post(`/bookings/${b.id}/approve`, org.token).expect(200);
    return { id: b.id as string, leadId };
  }
  async function signed(b: { id: string }) {
    await post(`/bookings/${b.id}/agreement/sent`, admin.token).expect(200);
    await post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(0), registrationRef: 'PUN-2026-1234' }).expect(200);
    return (await post(`/bookings/${b.id}/agreement/confirm`, org.token).expect(200)).body.data;
  }
  async function approvedPlan(b: { id: string }) {
    await t.http().put(`${api}/bookings/${b.id}/payment-plan`).auth(exec.token, bearer).send(PLAN).expect(200);
    await post(`/bookings/${b.id}/payment-plan/submit`, exec.token).expect(200);
    await post(`/bookings/${b.id}/payment-plan/approve`, org.token).expect(200);
  }
  async function paid(b: { id: string }, amountMinor: string) {
    const p = (await post(`/bookings/${b.id}/payments`, exec.token, { amountMinor, receivedOn: day(0), method: 'UPI' }).expect(201)).body
      .data;
    await post(`/payments/${p.id}/confirm`, org.token).expect(200);
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'agr');
    other = await newOrg(t, 'agr-other');
    exec = await addMember(t, org.token, 'agr', ['sales_executive'], 'exec@agr.test');
    admin = await addMember(t, org.token, 'agr', ['org_admin'], 'admin@agr.test');
    // An organization-wide role that both records agreement steps and approves (prices for the fixture too).
    await post('/roles', org.token, {
      key: 'postsales_head',
      name: 'Post-sales head',
      scope: 'ORGANIZATION',
      permissions: [
        'lead:read',
        'booking:read',
        'booking:approve',
        'agreement:manage',
        'price:read',
        'price:approve',
        'project:read',
        'unit:read',
      ],
    }).expect(201);
    head = await addMember(t, org.token, 'agr', ['postsales_head'], 'head@agr.test');
    inv = await inventory(t, org.token, head.token);
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  it('moves Booked → Agreement pending → Agreement completed → Payment pending → Closed won', async () => {
    const b = await booked();
    expect(await stageOf(b.leadId)).toBe('booked');

    const sent = (await post(`/bookings/${b.id}/agreement/sent`, admin.token, { note: 'Draft emailed' }).expect(200)).body.data;
    expect(sent.agreement).toMatchObject({ status: 'SENT', sentBy: { id: admin.membershipId } });
    expect(await stageOf(b.leadId)).toBe('agreement_pending');

    // Recording the signing alone does not move the lead: a second person confirms it.
    const rec = (
      await post(`/bookings/${b.id}/agreement/signed`, head.token, { signedOn: day(0), registrationRef: 'PUN-2026-1234' }).expect(200)
    ).body.data;
    expect(rec.agreement).toMatchObject({ status: 'SIGNED', signedOn: day(0), registrationRef: 'PUN-2026-1234' });
    expect(await stageOf(b.leadId)).toBe('agreement_pending');
    // It waits in the owner's "awaiting my decision" list, not in the recorder's.
    const mine = async (token: string) =>
      (await t.http().get(`${api}/bookings?awaitingMyDecision=yes&limit=100`).auth(token, bearer).expect(200)).body.data.map(
        (x: { id: string }) => x.id,
      );
    expect(await mine(org.token)).toContain(b.id);
    expect(await mine(head.token)).not.toContain(b.id);
    // The person who recorded it cannot confirm it, even with approval rights; an admin without them cannot either.
    expect((await post(`/bookings/${b.id}/agreement/confirm`, head.token).expect(403)).body.detail).toMatch(/Someone other/);
    await post(`/bookings/${b.id}/agreement/confirm`, admin.token).expect(403);

    const conf = (await post(`/bookings/${b.id}/agreement/confirm`, org.token).expect(200)).body.data;
    expect(conf.agreement).toMatchObject({ status: 'CONFIRMED', confirmedBy: { fullName: expect.any(String) } });
    // No approved payment plan yet.
    expect(await stageOf(b.leadId)).toBe('agreement_completed');

    // Two installments are already due and unpaid.
    await approvedPlan(b);
    expect(await stageOf(b.leadId)).toBe('payment_pending');
    await paid(b, '85000000');
    expect(await stageOf(b.leadId)).toBe('payment_pending');
    await paid(b, '340000000');
    expect(await stageOf(b.leadId)).toBe('closed_won');

    const lead = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: b.leadId } }));
    expect(lead.closedAt).not.toBeNull();
    const moves = await ownerTx(t, (tx) =>
      tx.leadActivity.findMany({ where: { leadId: b.leadId, type: 'STAGE_CHANGED' }, orderBy: { id: 'asc' } }),
    );
    expect(moves.map((m) => (m.data as { to: string }).to)).toEqual([
      'booking_initiated',
      'booked',
      'agreement_pending',
      'agreement_completed',
      'payment_pending',
      'closed_won',
    ]);
    const types = await ownerTx(t, (tx) =>
      tx.leadActivity.findMany({
        where: { leadId: b.leadId, type: { in: ['AGREEMENT_SENT', 'AGREEMENT_SIGNED', 'AGREEMENT_CONFIRMED'] } },
      }),
    );
    expect(types.length).toBe(3);
    const audits = await ownerTx(t, (tx) =>
      tx.auditLog.findMany({ where: { entityId: b.id, action: { startsWith: 'booking.agreement' } } }),
    );
    expect(audits.map((a) => a.action).sort()).toEqual([
      'booking.agreement_confirmed',
      'booking.agreement_sent',
      'booking.agreement_signed',
    ]);

    // The won filter now finds it.
    const won = (await t.http().get(`${api}/leads?status=won&limit=100`).auth(org.token, bearer).expect(200)).body.data;
    expect(won.map((l: { id: string }) => l.id)).toContain(b.leadId);
  });

  it('goes straight to Closed won when signing is confirmed after everything due is paid', async () => {
    const b = await booked();
    await approvedPlan(b);
    await paid(b, '425000000');
    expect(await stageOf(b.leadId)).toBe('booked'); // payments alone do not move a Booked lead
    await signed(b);
    expect(await stageOf(b.leadId)).toBe('closed_won');
  });

  it('a returned signing goes back to sent, with the reason; it can be recorded again', async () => {
    const b = await booked();
    await post(`/bookings/${b.id}/agreement/sent`, admin.token).expect(200);
    await post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(0) }).expect(200);
    expect((await post(`/bookings/${b.id}/agreement/return`, admin.token, { reason: 'Page 4 not signed' }).expect(403)).status).toBe(403);
    const r = (await post(`/bookings/${b.id}/agreement/return`, org.token, { reason: 'Page 4 not signed' }).expect(200)).body.data;
    expect(r.agreement).toMatchObject({ status: 'SENT', signedOn: null, returnReason: 'Page 4 not signed' });
    expect(await stageOf(b.leadId)).toBe('agreement_pending');
    await post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(0) }).expect(200);
    await post(`/bookings/${b.id}/agreement/confirm`, org.token).expect(200);
    expect(await stageOf(b.leadId)).toBe('agreement_completed');
  });

  it('refuses steps out of order, bad dates and a booking that is not confirmed', async () => {
    const b = await booked();
    const code = async (p: PromiseLike<{ body: { code: string } }>) => (await p).body.code;
    expect(await code(post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(0) }).expect(422))).toBe(
      'AGREEMENT_NOT_SENT',
    );
    expect(await code(post(`/bookings/${b.id}/agreement/confirm`, org.token).expect(422))).toBe('AGREEMENT_NOT_SIGNED');
    await post(`/bookings/${b.id}/agreement/sent`, admin.token).expect(200);
    expect(await code(post(`/bookings/${b.id}/agreement/sent`, admin.token).expect(422))).toBe('AGREEMENT_ALREADY_SENT');
    expect(await code(post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(3) }).expect(422))).toBe('SIGNED_IN_FUTURE');
    expect(await code(post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(-30) }).expect(422))).toBe(
      'SIGNED_BEFORE_BOOKING',
    );
    await post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: '18-12-2026' }).expect(400);
    await post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(0), extra: 1 }).expect(400);
    await post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(0) }).expect(200);
    expect(await code(post(`/bookings/${b.id}/agreement/signed`, admin.token, { signedOn: day(0) }).expect(422))).toBe(
      'AGREEMENT_SIGNING_RECORDED',
    );
    await post(`/bookings/${b.id}/agreement/confirm`, org.token).expect(200);
    expect(await code(post(`/bookings/${b.id}/agreement/return`, org.token, { reason: 'too late' }).expect(422))).toBe(
      'AGREEMENT_CONFIRMED',
    );

    // A booking still waiting for approval has no agreement.
    const [unit] = await inv.units(1);
    const leadId = (await post('/leads', exec.token, { source: 'WALK_IN', contact: { fullName: 'Pending', phone: phone() } }).expect(201))
      .body.data.id;
    const pending = (await post(`/leads/${leadId}/bookings`, exec.token, { unitId: unit, agreedPriceMinor: PRICE }).expect(201)).body.data;
    expect(await code(post(`/bookings/${pending.id}/agreement/sent`, admin.token).expect(422))).toBe('BOOKING_NOT_CONFIRMED');
  });

  it('a cancelled booking takes a won lead to Cancelled', async () => {
    const b = await booked();
    await approvedPlan(b);
    await paid(b, '425000000');
    await signed(b);
    expect(await stageOf(b.leadId)).toBe('closed_won');
    await post(`/bookings/${b.id}/cancellation`, exec.token, { reason: 'Customer withdrew' }).expect(200);
    await post(`/bookings/${b.id}/cancellation/approve`, org.token).expect(200);
    expect(await stageOf(b.leadId)).toBe('cancelled');
  });

  it("returns 404 for another organization's booking and changes nothing", async () => {
    const b = await booked();
    const bodies: Record<string, Record<string, unknown>> = {
      sent: {},
      signed: { signedOn: day(0) },
      confirm: {},
      return: { reason: 'not mine' },
    };
    for (const [path, body] of Object.entries(bodies)) {
      await post(`/bookings/${b.id}/agreement/${path}`, other.token, body).expect(404);
    }
    const row = await ownerTx(t, (tx) => tx.booking.findUniqueOrThrow({ where: { id: b.id } }));
    expect(row.agreementSentAt).toBeNull();
  });

  it('a sales executive cannot record agreement steps', async () => {
    const b = await booked();
    const exec2 = await addMember(t, org.token, 'agr', ['sales_executive'], `exec${++seq}@agr.test`);
    // Sales executives have no agreement permission at all: 403 before scope.
    await post(`/bookings/${b.id}/agreement/sent`, exec2.token).expect(403);
  });
});

describe('Agreement authorization matrix', () => {
  let t: TestApp;
  let bookingId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; path: string };
  const cases: Call[] = [
    { name: 'POST /bookings/:id/agreement/sent', perm: 'agreement:manage', path: 'sent' },
    { name: 'POST /bookings/:id/agreement/signed', perm: 'agreement:manage', path: 'signed' },
    { name: 'POST /bookings/:id/agreement/confirm', perm: 'booking:approve', path: 'confirm' },
    { name: 'POST /bookings/:id/agreement/return', perm: 'booking:approve', path: 'return' },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'agr-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'agr-matrix', [role.key], `${role.key}@agr-matrix.test`)).token);
    }
    const inv = await inventory(t, owner.token, tokens.get('sales_head')!);
    const [unit] = await inv.units(1);
    const leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(owner.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Buyer', phone: '+919820066666' } })
        .expect(201)
    ).body.data.id;
    bookingId = (
      await t
        .http()
        .post(`${api}/leads/${leadId}/bookings`)
        .auth(tokens.get('org_admin')!, bearer)
        .send({ unitId: unit, agreedPriceMinor: PRICE })
        .expect(201)
    ).body.data.id;
    await t.http().post(`${api}/bookings/${bookingId}/approve`).auth(owner.token, bearer).expect(200);
  });
  afterAll(() => t.close());

  for (const c of cases) {
    for (const role of SYSTEM_ROLES) {
      const allowed = role.permissions.includes(c.perm);
      it(`${c.name} as ${role.key}: ${allowed ? 'passes the permission check' : '403'}`, async () => {
        await resetRateLimits();
        // An invalid If-Match stops a permitted call before it changes anything.
        const res = await t
          .http()
          .post(`${api}/bookings/${bookingId}/agreement/${c.path}`)
          .auth(tokens.get(role.key)!, bearer)
          .set('If-Match', 'x')
          .send({});
        if (allowed) expect(res.status).not.toBe(403);
        else expect(res.status).toBe(403);
      });
    }
  }
});
