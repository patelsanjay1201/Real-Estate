import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';
import { inventory, PRICE } from './booking-fixture';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9195${String(60_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

type Member = { membershipId: string; token: string };
// PRICE is ₹85,00,000: a plan of 10% + 40% + 50%.
const PLAN = (dues: [number, number, number] = [-20, -5, 60]) => ({
  installments: [
    { name: 'On booking', dueDate: day(dues[0]), amountMinor: '85000000' },
    { name: 'On agreement', dueDate: day(dues[1]), amountMinor: '340000000' },
    { name: 'On possession', dueDate: day(dues[2]), amountMinor: '425000000' },
  ],
});

describe('Payments', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: Member;
  let exec2: Member;
  let accounts: Member;
  let accounts2: Member;
  let inv: Awaited<ReturnType<typeof inventory>>;

  async function confirmed(token = exec.token) {
    const [unit] = await inv.units(1);
    const leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: `Buyer ${++seq}`, phone: phone() } })
        .expect(201)
    ).body.data.id as string;
    const b = (
      await t.http().post(`${api}/leads/${leadId}/bookings`).auth(token, bearer).send({ unitId: unit, agreedPriceMinor: PRICE }).expect(201)
    ).body.data;
    await t.http().post(`${api}/bookings/${b.id}/approve`).auth(accounts.token, bearer).expect(200);
    return { id: b.id as string, leadId };
  }
  const plan = (id: string, body: unknown = PLAN(), token = exec.token) =>
    t
      .http()
      .put(`${api}/bookings/${id}/payment-plan`)
      .auth(token, bearer)
      .send(body as object);
  const post = (path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const summary = async (id: string, token = exec.token) =>
    (await t.http().get(`${api}/bookings/${id}/payments`).auth(token, bearer).expect(200)).body.data;
  /** A booking with an approved plan: exec drafts and submits, accounts approves. */
  async function withPlan(dues?: [number, number, number]) {
    const b = await confirmed();
    await plan(b.id, PLAN(dues)).expect(200);
    await post(`/bookings/${b.id}/payment-plan/submit`, exec.token).expect(200);
    await post(`/bookings/${b.id}/payment-plan/approve`, accounts.token).expect(200);
    return b;
  }
  const pay = (id: string, amountMinor: string, token = exec.token, extra: Record<string, unknown> = {}) =>
    post(`/bookings/${id}/payments`, token, {
      amountMinor,
      receivedOn: day(0),
      method: 'BANK_TRANSFER',
      reference: `UTR${++seq}`,
      ...extra,
    });

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'pay');
    other = await newOrg(t, 'pay-other');
    exec = await addMember(t, org.token, 'pay', ['sales_executive'], 'exec@pay.test');
    exec2 = await addMember(t, org.token, 'pay', ['sales_executive'], 'exec2@pay.test');
    // Accounts: an organization-wide finance role that also approves bookings and prices for the fixtures.
    await t
      .http()
      .post(`${api}/roles`)
      .auth(org.token, bearer)
      .send({
        key: 'accounts',
        name: 'Accounts',
        scope: 'ORGANIZATION',
        permissions: [
          'lead:read',
          'booking:read',
          'booking:approve',
          'price:read',
          'price:approve',
          'project:read',
          'unit:read',
          'payment:read',
          'payment:record',
          'payment:approve',
        ],
      })
      .expect(201);
    accounts = await addMember(t, org.token, 'pay', ['accounts'], 'accounts@pay.test');
    accounts2 = await addMember(t, org.token, 'pay', ['accounts'], 'accounts2@pay.test');
    inv = await inventory(t, org.token, accounts.token);
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('payment plan', () => {
    it('drafts a plan that adds up to the agreed price, and refuses one that does not', async () => {
      const b = await confirmed();
      const wrong = PLAN();
      wrong.installments[2].amountMinor = '425000001';
      const r = await plan(b.id, wrong).expect(422);
      expect(r.body).toMatchObject({ code: 'PLAN_TOTAL_MISMATCH', errors: [{ agreedPriceMinor: PRICE, totalMinor: '850000001' }] });
      const dup = PLAN();
      dup.installments[1].name = 'on booking';
      expect((await plan(b.id, dup).expect(422)).body.code).toBe('DUPLICATE_INSTALLMENT');
      await plan(b.id, { installments: [] }).expect(400);
      await plan(b.id, { installments: [{ name: 'X1', dueDate: '2027-02-30', amountMinor: PRICE }] }).expect(400);
      await plan(b.id, { installments: [{ name: 'X1', dueDate: day(1), amountMinor: '-5' }] }).expect(400);
      const s = (await plan(b.id).expect(200)).body.data;
      expect(s.plan).toMatchObject({
        status: 'DRAFT',
        installments: [{ position: 1, name: 'On booking', amountMinor: '85000000', state: null }, {}, {}],
      });
      // Redrafting replaces the installments.
      const again = (await plan(b.id, { installments: [{ name: 'Full payment', dueDate: day(30), amountMinor: PRICE }] }).expect(200)).body
        .data;
      expect(again.plan.installments).toHaveLength(1);
      const audits = await ownerTx(t, (tx) =>
        tx.auditLog.findMany({ where: { action: 'payment_plan.drafted', entityId: s.plan.id }, orderBy: { id: 'asc' } }),
      );
      expect(audits).toHaveLength(2);
      expect((audits[1].before as { installments: unknown[] }).installments).toHaveLength(3);
    });

    it('needs a confirmed booking', async () => {
      const [unit] = await inv.units(1);
      const leadId = (
        await t
          .http()
          .post(`${api}/leads`)
          .auth(exec.token, bearer)
          .send({ source: 'WALK_IN', contact: { fullName: 'Pending', phone: phone() } })
          .expect(201)
      ).body.data.id;
      const b = (
        await t
          .http()
          .post(`${api}/leads/${leadId}/bookings`)
          .auth(exec.token, bearer)
          .send({ unitId: unit, agreedPriceMinor: PRICE })
          .expect(201)
      ).body.data;
      expect((await plan(b.id).expect(422)).body.code).toBe('BOOKING_NOT_CONFIRMED');
      expect((await pay(b.id, '100').expect(422)).body.code).toBe('BOOKING_NOT_CONFIRMED');
    });

    it('is approved by someone other than the submitter, then locked, also in the database; a returned plan can be redrafted', async () => {
      const b = await confirmed();
      await plan(b.id).expect(200);
      expect((await post(`/bookings/${b.id}/payment-plan/approve`, accounts.token).expect(422)).body.code).toBe('PLAN_NOT_PENDING');
      // Accounts drafts and submits this time, so accounts cannot approve it.
      await post(`/bookings/${b.id}/payment-plan/submit`, accounts.token).expect(200);
      await post(`/bookings/${b.id}/payment-plan/approve`, exec.token).expect(403);
      await post(`/bookings/${b.id}/payment-plan/approve`, accounts.token).expect(403);
      await post(`/bookings/${b.id}/payment-plan/reject`, accounts2.token, {}).expect(400);
      const back = (await post(`/bookings/${b.id}/payment-plan/reject`, accounts2.token, { reason: 'Possession date wrong' }).expect(200))
        .body.data;
      expect(back.plan).toMatchObject({
        status: 'DRAFT',
        rejectionReason: 'Possession date wrong',
        decidedBy: { id: accounts2.membershipId },
      });
      await plan(b.id, PLAN([-20, -5, 90])).expect(200);
      await post(`/bookings/${b.id}/payment-plan/submit`, exec.token).expect(200);
      const ok = (await post(`/bookings/${b.id}/payment-plan/approve`, accounts.token).expect(200)).body.data;
      expect(ok.plan).toMatchObject({
        status: 'APPROVED',
        rejectionReason: null,
        submittedBy: { id: exec.membershipId },
        decidedBy: { id: accounts.membershipId },
      });
      expect((await plan(b.id).expect(422)).body.code).toBe('PLAN_LOCKED');
      await expect(ownerTx(t, (tx) => tx.installment.deleteMany({ where: { planId: ok.plan.id } }))).rejects.toThrow(/cannot change/);
      await expect(
        ownerTx(t, (tx) => tx.paymentPlan.update({ where: { id: ok.plan.id }, data: { decidedById: exec.membershipId } })),
      ).rejects.toThrow(/payment_plans_checker/);
      const act = await ownerTx(t, (tx) => tx.leadActivity.findFirst({ where: { leadId: b.leadId, type: 'PAYMENT_PLAN_APPROVED' } }));
      expect(act).toBeTruthy();
    });
  });

  describe('payments received', () => {
    it('counts a payment only once someone else confirms it, numbers receipts, and applies money to the earliest installments', async () => {
      const b = await withPlan();
      // Recorded, not yet counted.
      const p1 = (await pay(b.id, '85000000', exec.token, { method: 'CHEQUE', reference: '000123' }).expect(201)).body.data;
      expect(p1).toMatchObject({
        status: 'RECORDED',
        receipt: null,
        amountMinor: '85000000',
        currency: 'INR',
        method: 'CHEQUE',
        recordedBy: { id: exec.membershipId },
      });
      let s = await summary(b.id);
      expect(s.totals).toMatchObject({
        confirmedMinor: '0',
        awaitingConfirmationMinor: '85000000',
        outstandingMinor: PRICE,
        overdueMinor: '425000000',
      });
      expect(s.plan.installments.map((i: { state: string }) => i.state)).toEqual(['OVERDUE', 'OVERDUE', 'DUE']);
      // The recorder cannot confirm; a salesperson has no approval right.
      await post(`/payments/${p1.id}/confirm`, exec.token).expect(403);
      const c1 = (await post(`/payments/${p1.id}/confirm`, accounts.token).expect(200)).body.data;
      expect(c1).toMatchObject({ status: 'CONFIRMED', decidedBy: { id: accounts.membershipId } });
      expect(c1.receipt).toMatch(/^RCPT-\d+$/);
      // F-12: the receipt, from the payment record, ready to print.
      const r1 = (await t.http().get(`${api}/payments/${p1.id}/receipt`).auth(exec.token, bearer).expect(200)).body.data;
      expect(r1).toMatchObject({
        receipt: c1.receipt,
        receivedFrom: expect.any(String),
        amountMinor: '85000000',
        currency: 'INR',
        method: 'CHEQUE',
        reference: '000123',
        booking: { id: b.id },
        issuer: { name: expect.any(String) },
        project: { name: expect.any(String) },
        unit: expect.any(String),
        confirmedBy: expect.any(String),
      });
      expect((await post(`/payments/${p1.id}/confirm`, accounts2.token).expect(422)).body.code).toBe('PAYMENT_DECIDED');
      // A part payment of the second installment.
      const p2 = (await pay(b.id, '100000000').expect(201)).body.data;
      const c2 = (await post(`/payments/${p2.id}/confirm`, accounts.token).expect(200)).body.data;
      expect(Number(c2.receipt.slice(5))).toBe(Number(c1.receipt.slice(5)) + 1);
      s = await summary(b.id);
      expect(s.plan.installments).toMatchObject([
        { state: 'PAID', paidMinor: '85000000', outstandingMinor: '0' },
        { state: 'OVERDUE', paidMinor: '100000000', outstandingMinor: '240000000' },
        { state: 'DUE', paidMinor: '0', outstandingMinor: '425000000' },
      ]);
      expect(s.totals).toMatchObject({
        confirmedMinor: '185000000',
        outstandingMinor: '665000000',
        overdueMinor: '240000000',
        awaitingConfirmationMinor: '0',
      });
      const acts = await ownerTx(t, (tx) => tx.leadActivity.count({ where: { leadId: b.leadId, type: 'PAYMENT_RECEIVED' } }));
      expect(acts).toBe(2);
      expect(await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'payment.confirmed', entityId: p1.id } }))).toBe(1);
    });

    it('refuses future dates, bad input, overpayment, and self-confirmation in the database', async () => {
      const b = await withPlan([5, 30, 60]);
      expect((await pay(b.id, '100', exec.token, { receivedOn: day(2) }).expect(422)).body.code).toBe('RECEIVED_IN_FUTURE');
      await pay(b.id, '100', exec.token, { method: 'BITCOIN' }).expect(400);
      await pay(b.id, '0').expect(400);
      await pay(b.id, '12.50').expect(400);
      const big = (await pay(b.id, PRICE).expect(201)).body.data;
      const extra = (await pay(b.id, '1').expect(201)).body.data;
      await post(`/payments/${big.id}/confirm`, accounts.token).expect(200);
      expect((await post(`/payments/${extra.id}/confirm`, accounts.token).expect(422)).body.code).toBe('OVERPAYMENT');
      const s = await summary(b.id);
      expect(s.plan.installments.map((i: { state: string }) => i.state)).toEqual(['PAID', 'PAID', 'PAID']);
      await expect(
        ownerTx(t, (tx) =>
          tx.payment.update({
            where: { id: extra.id },
            data: { status: 'CONFIRMED', receiptNumber: 999999, decidedById: exec.membershipId, decidedAt: new Date() },
          }),
        ),
      ).rejects.toThrow(/payments_checker/);
    });

    it('rejects a payment that did not arrive, with a reason; it never counts', async () => {
      const b = await withPlan();
      const p = (await pay(b.id, '85000000', exec.token, { method: 'CHEQUE' }).expect(201)).body.data;
      await post(`/payments/${p.id}/reject`, accounts.token, {}).expect(400);
      const r = (await post(`/payments/${p.id}/reject`, accounts.token, { reason: 'Cheque bounced: insufficient funds' }).expect(200)).body
        .data;
      expect(r).toMatchObject({ status: 'REJECTED', receipt: null, rejectionReason: 'Cheque bounced: insufficient funds' });
      expect((await summary(b.id)).totals.confirmedMinor).toBe('0');
      expect(await ownerTx(t, (tx) => tx.leadActivity.count({ where: { leadId: b.leadId, type: 'PAYMENT_BOUNCED' } }))).toBe(1);
    });

    it('simultaneous confirmations never go above the agreed price', async () => {
      const b = await withPlan([5, 30, 60]);
      const ps = [];
      for (let i = 0; i < 6; i++) ps.push((await pay(b.id, '200000000').expect(201)).body.data.id);
      const codes = await Promise.all(ps.map((id) => post(`/payments/${id}/confirm`, accounts.token).then((r) => r.status)));
      expect(codes.filter((c) => c === 200)).toHaveLength(4);
      expect(codes.filter((c) => c === 422)).toHaveLength(2);
      expect((await summary(b.id)).totals.confirmedMinor).toBe('800000000');
    });
  });

  describe('dues and lists', () => {
    it('lists overdue installments with what is still owed, and payments waiting for my decision', async () => {
      const b = await withPlan();
      const p = (await pay(b.id, '85000000').expect(201)).body.data;
      await post(`/payments/${p.id}/confirm`, accounts.token).expect(200);
      const dues = (await t.http().get(`${api}/dues`).auth(exec.token, bearer).expect(200)).body.data;
      const mine = dues.filter((d: { booking: { id: string } }) => d.booking.id === b.id);
      expect(mine).toEqual([
        expect.objectContaining({
          installment: expect.objectContaining({ name: 'On agreement', amountMinor: '340000000' }),
          paidMinor: '0',
          outstandingMinor: '340000000',
        }),
      ]);
      const waiting = (await pay(b.id, '1000').expect(201)).body.data;
      const forAccounts = (
        await t.http().get(`${api}/payments`).query({ awaitingMyDecision: 'yes', limit: 200 }).auth(accounts.token, bearer).expect(200)
      ).body.data;
      expect(forAccounts.map((x: { id: string }) => x.id)).toContain(waiting.id);
      const recorded = (
        await t.http().get(`${api}/payments`).query({ status: 'CONFIRMED', limit: 200 }).auth(exec.token, bearer).expect(200)
      ).body.data;
      expect(recorded.map((x: { id: string }) => x.id)).toContain(p.id);
      expect(recorded.map((x: { id: string }) => x.id)).not.toContain(waiting.id);
    });
  });

  describe('plan list', () => {
    it('lists plans waiting for my approval, leaving out the ones I sent, and filters by status', async () => {
      const b = await confirmed();
      await plan(b.id).expect(200);
      await post(`/bookings/${b.id}/payment-plan/submit`, exec.token).expect(200);
      const ids = async (token: string, query: Record<string, string>) =>
        (
          await t
            .http()
            .get(`${api}/payment-plans`)
            .query({ limit: 200, ...query })
            .auth(token, bearer)
            .expect(200)
        ).body.data.map((x: { booking: { id: string } }) => x.booking.id);
      const row = (
        await t.http().get(`${api}/payment-plans`).query({ awaitingMyDecision: 'yes', limit: 200 }).auth(accounts.token, bearer)
      ).body.data.find((x: { booking: { id: string } }) => x.booking.id === b.id);
      expect(row).toMatchObject({
        status: 'PENDING_APPROVAL',
        installments: 3,
        totalMinor: PRICE,
        submittedBy: { id: exec.membershipId },
        booking: { leadId: b.leadId },
      });
      expect(await ids(exec.token, { awaitingMyDecision: 'yes' })).not.toContain(b.id);
      expect(await ids(exec.token, { status: 'PENDING_APPROVAL' })).toContain(b.id);
      expect(await ids(accounts.token, { status: 'APPROVED' })).not.toContain(b.id);
      await post(`/bookings/${b.id}/payment-plan/approve`, accounts.token).expect(200);
      expect(await ids(accounts.token, { awaitingMyDecision: 'yes' })).not.toContain(b.id);
      expect(await ids(accounts.token, { status: 'APPROVED' })).toContain(b.id);
      await t.http().get(`${api}/payment-plans`).query({ status: 'NOPE' }).auth(accounts.token, bearer).expect(400);
    });
  });

  describe('refunds', () => {
    it('after a cancellation: at most what was paid, approved by someone else, then paid out with a reference', async () => {
      const b = await withPlan();
      const p = (await pay(b.id, '85000000').expect(201)).body.data;
      await post(`/payments/${p.id}/confirm`, accounts.token).expect(200);
      expect(
        (await post(`/bookings/${b.id}/refunds`, exec.token, { amountMinor: '1000', reason: 'Too early' }).expect(422)).body.code,
      ).toBe('BOOKING_NOT_CANCELLED');
      await post(`/bookings/${b.id}/cancellation`, exec.token, { reason: 'Loan refused' }).expect(200);
      await post(`/bookings/${b.id}/cancellation/approve`, accounts.token).expect(200);
      expect(
        (await post(`/bookings/${b.id}/refunds`, exec.token, { amountMinor: '85000001', reason: 'Full refund' }).expect(422)).body.code,
      ).toBe('REFUND_TOO_LARGE');
      const r1 = (
        await post(`/bookings/${b.id}/refunds`, exec.token, { amountMinor: '80000000', reason: 'Refund less 5 lakh deduction' }).expect(201)
      ).body.data;
      expect(r1).toMatchObject({ status: 'REQUESTED', amountMinor: '80000000', requestedBy: { id: exec.membershipId } });
      // What is left to ask for is 5 lakh.
      expect((await post(`/bookings/${b.id}/refunds`, exec.token, { amountMinor: '5000001', reason: 'More' }).expect(422)).body.code).toBe(
        'REFUND_TOO_LARGE',
      );
      await post(`/refunds/${r1.id}/approve`, exec.token).expect(403);
      expect((await post(`/refunds/${r1.id}/paid`, accounts.token, { reference: 'NEFT1' }).expect(422)).body.code).toBe(
        'REFUND_NOT_APPROVED',
      );
      await post(`/refunds/${r1.id}/approve`, accounts.token).expect(200);
      await post(`/refunds/${r1.id}/paid`, accounts.token, {}).expect(400);
      const paid = (await post(`/refunds/${r1.id}/paid`, accounts.token, { reference: 'NEFT998877' }).expect(200)).body.data;
      expect(paid).toMatchObject({ status: 'PAID', paidReference: 'NEFT998877' });
      // Accounts asks for the rest; accounts cannot approve it, accounts2 rejects it.
      const r2 = (
        await post(`/bookings/${b.id}/refunds`, accounts.token, { amountMinor: '5000000', reason: 'Deduction waived' }).expect(201)
      ).body.data;
      await post(`/refunds/${r2.id}/approve`, accounts.token).expect(403);
      const rej = (await post(`/refunds/${r2.id}/reject`, accounts2.token, { reason: 'Deduction stands per agreement' }).expect(200)).body
        .data;
      expect(rej).toMatchObject({ status: 'REJECTED', rejectionReason: 'Deduction stands per agreement' });
      const s = await summary(b.id);
      expect(s.totals).toMatchObject({ refundedMinor: '80000000', refundPendingMinor: '0' });
      const types = (
        await ownerTx(t, (tx) =>
          tx.leadActivity.findMany({ where: { leadId: b.leadId, type: { in: ['REFUND_APPROVED', 'REFUND_PAID'] } } }),
        )
      ).map((a) => a.type);
      expect(types.sort()).toEqual(['REFUND_APPROVED', 'REFUND_PAID']);
      const list = (await t.http().get(`${api}/refunds`).query({ status: 'PAID', limit: 200 }).auth(accounts.token, bearer).expect(200))
        .body.data;
      expect(list.map((x: { id: string }) => x.id)).toContain(r1.id);
      // No new payments on a cancelled booking.
      expect((await pay(b.id, '100').expect(422)).body.code).toBe('BOOKING_NOT_CONFIRMED');
    });
  });

  describe('scope and isolation', () => {
    it("keeps to the booking's data scope", async () => {
      const b = await withPlan();
      const p = (await pay(b.id, '1000').expect(201)).body.data;
      await t.http().get(`${api}/bookings/${b.id}/payments`).auth(exec2.token, bearer).expect(404);
      // No receipt before confirmation, and none outside the booking's scope.
      await t.http().get(`${api}/payments/${p.id}/receipt`).auth(exec.token, bearer).expect(404);
      await post(`/payments/${p.id}/confirm`, accounts.token).expect(200);
      await t.http().get(`${api}/payments/${p.id}/receipt`).auth(exec.token, bearer).expect(200);
      await t.http().get(`${api}/payments/${p.id}/receipt`).auth(exec2.token, bearer).expect(404);
      await pay(b.id, '1000', exec2.token).expect(404);
      await plan(b.id, PLAN(), exec2.token).expect(404);
      const list = (await t.http().get(`${api}/payments`).query({ limit: 200 }).auth(exec2.token, bearer).expect(200)).body.data;
      expect(list.map((x: { id: string }) => x.id)).not.toContain(p.id);
      const dues = (await t.http().get(`${api}/dues`).auth(exec2.token, bearer).expect(200)).body.data;
      expect(dues.map((d: { booking: { id: string } }) => d.booking.id)).not.toContain(b.id);
      const plans = (await t.http().get(`${api}/payment-plans`).query({ limit: 200 }).auth(exec2.token, bearer).expect(200)).body.data;
      expect(plans.map((x: { booking: { id: string } }) => x.booking.id)).not.toContain(b.id);
    });

    it("never shows or changes another organization's money", async () => {
      const b = await withPlan();
      const p = (await pay(b.id, '1000').expect(201)).body.data;
      await t.http().get(`${api}/bookings/${b.id}/payments`).auth(other.token, bearer).expect(404);
      await post(`/payments/${p.id}/confirm`, other.token).expect(404);
      await t.http().get(`${api}/payments/${p.id}/receipt`).auth(other.token, bearer).expect(404);
      await post(`/payments/${p.id}/reject`, other.token, { reason: 'Not mine' }).expect(404);
      await pay(b.id, '1000', other.token).expect(404);
      await plan(b.id, PLAN(), other.token).expect(404);
      expect((await t.http().get(`${api}/payments`).auth(other.token, bearer).expect(200)).body.data).toHaveLength(0);
      expect((await t.http().get(`${api}/dues`).auth(other.token, bearer).expect(200)).body.data).toHaveLength(0);
      expect((await t.http().get(`${api}/payment-plans`).auth(other.token, bearer).expect(200)).body.data).toHaveLength(0);
      expect((await ownerTx(t, (tx) => tx.payment.findUniqueOrThrow({ where: { id: p.id } }))).status).toBe('RECORDED');
    });
  });
});

describe('Payment authorization matrix', () => {
  let t: TestApp;
  let bookingId: string;
  let paymentId: string;
  let refundId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const post =
    (path: () => string, body: Record<string, unknown> = {}) =>
    (tk: string) =>
      status(t.http().post(`${api}${path()}`).auth(tk, bearer).set('If-Match', 'x').send(body));
  const cases_: Call[] = [
    {
      name: 'GET /bookings/:id/payments',
      perm: 'payment:read',
      run: (tk) => status(t.http().get(`${api}/bookings/${bookingId}/payments`).auth(tk, bearer)),
    },
    {
      name: 'PUT /bookings/:id/payment-plan',
      perm: 'payment:record',
      run: (tk) => status(t.http().put(`${api}/bookings/${bookingId}/payment-plan`).auth(tk, bearer).send({})),
    },
    {
      name: 'POST /bookings/:id/payment-plan/submit',
      perm: 'payment:record',
      run: post(() => `/bookings/${bookingId}/payment-plan/submit`),
    },
    {
      name: 'POST /bookings/:id/payment-plan/approve',
      perm: 'payment:approve',
      run: post(() => `/bookings/${bookingId}/payment-plan/approve`),
    },
    {
      name: 'POST /bookings/:id/payment-plan/reject',
      perm: 'payment:approve',
      run: post(() => `/bookings/${bookingId}/payment-plan/reject`),
    },
    { name: 'POST /bookings/:id/payments', perm: 'payment:record', run: post(() => `/bookings/${bookingId}/payments`) },
    { name: 'GET /payments', perm: 'payment:read', run: (tk) => status(t.http().get(`${api}/payments`).auth(tk, bearer)) },
    {
      name: 'GET /payments/:id/receipt',
      perm: 'payment:read',
      run: (tk) => status(t.http().get(`${api}/payments/${paymentId}/receipt`).auth(tk, bearer)),
    },
    { name: 'POST /payments/:id/confirm', perm: 'payment:approve', run: post(() => `/payments/${paymentId}/confirm`) },
    { name: 'POST /payments/:id/reject', perm: 'payment:approve', run: post(() => `/payments/${paymentId}/reject`) },
    { name: 'GET /dues', perm: 'payment:read', run: (tk) => status(t.http().get(`${api}/dues`).auth(tk, bearer)) },
    { name: 'POST /bookings/:id/refunds', perm: 'payment:record', run: post(() => `/bookings/${bookingId}/refunds`) },
    { name: 'GET /payment-plans', perm: 'payment:read', run: (tk) => status(t.http().get(`${api}/payment-plans`).auth(tk, bearer)) },
    { name: 'GET /refunds', perm: 'payment:read', run: (tk) => status(t.http().get(`${api}/refunds`).auth(tk, bearer)) },
    { name: 'POST /refunds/:id/approve', perm: 'payment:approve', run: post(() => `/refunds/${refundId}/approve`) },
    { name: 'POST /refunds/:id/reject', perm: 'payment:approve', run: post(() => `/refunds/${refundId}/reject`) },
    { name: 'POST /refunds/:id/paid', perm: 'payment:approve', run: post(() => `/refunds/${refundId}/paid`) },
  ];
  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'pay-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'pay-matrix', [role.key], `${role.key}@pay-matrix.test`)).token);
    }
    const inv = await inventory(t, owner.token, tokens.get('sales_head')!);
    const [unit] = await inv.units(1);
    const leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(owner.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Buyer', phone: '+919820055555' } })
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
    paymentId = (
      await t
        .http()
        .post(`${api}/bookings/${bookingId}/payments`)
        .auth(owner.token, bearer)
        .send({ amountMinor: '1000', receivedOn: day(0), method: 'UPI' })
        .expect(201)
    ).body.data.id;
    // A refund row to aim at (the booking stays confirmed; the endpoints still check permissions first).
    refundId = (
      await ownerTx(t, (tx) =>
        tx.refund.create({
          data: {
            organizationId: owner.org.id,
            bookingId,
            amountMinor: 1000n,
            currency: 'INR',
            reason: 'Matrix',
            requestedById: owner.ownerMembershipId,
          },
        }),
      )
    ).id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const code = await cases_.find((c) => c.name === name)!.run(tokens.get(roleKey)!);
    if (allowed) expect(code).not.toBe(403);
    else expect(code).toBe(403);
  });
});
