import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9198${String(30_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const uniq = (p: string) => `${p}-${++seq}-${Date.now() % 100000}`;
const PRICE = '850000000'; // ₹85,00,000 in paise

type Member = { membershipId: string; token: string };

/** A project with one tower and unit type; `units(n)` adds units with an approved price. */
async function inventory(t: TestApp, owner: string, checker: string) {
  const co = await t
    .http()
    .post(`${api}/companies`)
    .auth(owner, bearer)
    .send({ name: uniq('Co') })
    .expect(201);
  const p = await t
    .http()
    .post(`${api}/projects`)
    .auth(owner, bearer)
    .send({ companyId: co.body.data.id, name: uniq('Skyline'), city: 'Pune' })
    .expect(201);
  const projectId = p.body.data.id as string;
  const tower = await t.http().post(`${api}/projects/${projectId}/towers`).auth(owner, bearer).send({ name: 'A', floors: 20 }).expect(201);
  const ut = await t
    .http()
    .post(`${api}/projects/${projectId}/unit-types`)
    .auth(owner, bearer)
    .send({ name: '2 BHK', category: 'APARTMENT' })
    .expect(201);
  const unit = async () =>
    (
      await t
        .http()
        .post(`${api}/projects/${projectId}/units`)
        .auth(owner, bearer)
        .send({ unitNumber: uniq('U'), unitTypeId: ut.body.data.id, towerId: tower.body.data.id, floor: 5, carpetAreaSqft: '850' })
        .expect(201)
    ).body.data.id as string;
  return {
    projectId,
    unpriced: unit,
    /** Units with an approved list price (owner drafts and submits, the checker approves). */
    async units(n: number) {
      const ids: string[] = [];
      for (let i = 0; i < n; i++) ids.push(await unit());
      const pl = await t
        .http()
        .post(`${api}/projects/${projectId}/price-lists`)
        .auth(owner, bearer)
        .send({ name: uniq('Prices'), items: ids.map((unitId) => ({ unitId, priceMinor: PRICE })) })
        .expect(201);
      await t.http().post(`${api}/price-lists/${pl.body.data.id}/submit`).auth(owner, bearer).expect(200);
      await t.http().post(`${api}/price-lists/${pl.body.data.id}/approve`).auth(checker, bearer).expect(200);
      return ids;
    },
  };
}

describe('Bookings', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: Member;
  let exec2: Member;
  let checker: Member;
  let finance: Member;
  let inv: Awaited<ReturnType<typeof inventory>>;
  let otherUnit: string;

  async function lead(token = exec.token, o: { email?: string; name?: string } = {}) {
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({
        source: 'WALK_IN',
        contact: { fullName: o.name ?? `Buyer ${++seq}`, phone: phone(), ...(o.email ? { email: o.email } : {}) },
      })
      .expect(201);
    return r.body.data.id as string;
  }
  const book = (leadId: string, unitId: string, token = exec.token, agreed = '820000000') =>
    t.http().post(`${api}/leads/${leadId}/bookings`).auth(token, bearer).send({ unitId, agreedPriceMinor: agreed });
  const act = (id: string, path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}/bookings/${id}/${path}`).auth(token, bearer).send(body);
  const stageOf = async (leadId: string) =>
    (await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId }, include: { stage: true } }))).stage.key;
  const unitStatus = async (id: string) => (await ownerTx(t, (tx) => tx.unit.findUniqueOrThrow({ where: { id } }))).status;

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'bk');
    other = await newOrg(t, 'bk-other');
    exec = await addMember(t, org.token, 'bk', ['sales_executive'], 'exec@bk.test');
    exec2 = await addMember(t, org.token, 'bk', ['sales_executive'], 'exec2@bk.test');
    finance = await addMember(t, org.token, 'bk', ['finance'], 'finance@bk.test');
    // A checker who sees every lead: approves price lists and bookings.
    await t
      .http()
      .post(`${api}/roles`)
      .auth(org.token, bearer)
      .send({
        key: 'checker',
        name: 'Checker',
        scope: 'ORGANIZATION',
        permissions: ['lead:read', 'booking:read', 'booking:approve', 'price:read', 'price:approve', 'project:read', 'unit:read'],
      })
      .expect(201);
    checker = await addMember(t, org.token, 'bk', ['checker'], 'checker@bk.test');
    inv = await inventory(t, org.token, checker.token);
    const oco = await t.http().post(`${api}/companies`).auth(other.token, bearer).send({ name: 'Other Co' }).expect(201);
    const op = await t
      .http()
      .post(`${api}/projects`)
      .auth(other.token, bearer)
      .send({ companyId: oco.body.data.id, name: 'Other', city: 'Pune' })
      .expect(201);
    const out = await t
      .http()
      .post(`${api}/projects/${op.body.data.id}/unit-types`)
      .auth(other.token, bearer)
      .send({ name: '1 BHK', category: 'APARTMENT' })
      .expect(201);
    otherUnit = (
      await t
        .http()
        .post(`${api}/projects/${op.body.data.id}/units`)
        .auth(other.token, bearer)
        .send({ unitNumber: 'X1', unitTypeId: out.body.data.id, carpetAreaSqft: '500' })
        .expect(201)
    ).body.data.id;
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('requesting', () => {
    it('reserves the unit at the agreed price, moves the lead to Booking initiated, and records it', async () => {
      const [unit] = await inv.units(1);
      const id = await lead();
      const r = await book(id, unit).expect(201);
      expect(r.body.data).toMatchObject({
        status: 'PENDING_APPROVAL',
        listPriceMinor: PRICE,
        agreedPriceMinor: '820000000',
        discountMinor: '30000000',
        currency: 'INR',
        requestedBy: { id: exec.membershipId },
        decidedBy: null,
        unit: { id: unit, status: 'RESERVED' },
      });
      expect(r.body.data.number).toMatch(/^BK-\d+$/);
      expect(await unitStatus(unit)).toBe('RESERVED');
      expect(await stageOf(id)).toBe('booking_initiated');
      const acts = await ownerTx(t, (tx) => tx.leadActivity.findMany({ where: { leadId: id } }));
      expect(acts.find((a) => a.type === 'BOOKING_REQUESTED')?.data).toMatchObject({
        number: r.body.data.number,
        agreedPriceMinor: '820000000',
      });
      expect(acts.find((a) => a.type === 'STAGE_CHANGED' && (a.data as { byBooking?: boolean }).byBooking)).toBeTruthy();
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'booking.requested', entityId: r.body.data.id } }));
      expect(audit?.after).toMatchObject({ unitId: unit, listPriceMinor: PRICE, agreedPriceMinor: '820000000' });
      // A reserved unit cannot be edited or held.
      expect((await t.http().patch(`${api}/units/${unit}`).auth(org.token, bearer).send({ facing: 'East' }).expect(422)).body.code).toBe(
        'UNIT_LOCKED',
      );
      expect((await t.http().post(`${api}/units/${unit}/holds`).auth(exec2.token, bearer).send({ hours: 1 }).expect(409)).body.code).toBe(
        'UNIT_NOT_AVAILABLE',
      );
      // Nor repriced while the booking waits.
      const reprice = await t
        .http()
        .post(`${api}/projects/${inv.projectId}/price-lists`)
        .auth(org.token, bearer)
        .send({ name: 'Reprice', items: [{ unitId: unit, priceMinor: '900000000' }] })
        .expect(422);
      expect(reprice.body.code).toBe('UNIT_LOCKED');
    });

    it('refuses units that are not bookable and prices that are not allowed', async () => {
      const id = await lead();
      const unpriced = await inv.unpriced();
      expect((await book(id, unpriced).expect(422)).body.code).toBe('NO_APPROVED_PRICE');
      const [a, b, c] = await inv.units(3);
      expect((await book(id, a, exec.token, '850000001').expect(422)).body.code).toBe('ABOVE_LIST_PRICE');
      await book(id, a, exec.token, '0').expect(400);
      await book(id, a, exec.token, '12.5').expect(400);
      await t
        .http()
        .post(`${api}/leads/${id}/bookings`)
        .auth(exec.token, bearer)
        .send({ unitId: a, agreedPriceMinor: 820000000 })
        .expect(400);
      expect((await book(id, otherUnit).expect(422)).body.code).toBe('UNKNOWN_UNIT');
      await t.http().post(`${api}/units/${b}/block`).auth(org.token, bearer).send({ reason: 'Owner use' }).expect(200);
      expect((await book(id, b).expect(409)).body.code).toBe('UNIT_NOT_AVAILABLE');
      await t.http().post(`${api}/units/${c}/holds`).auth(exec2.token, bearer).send({ hours: 2 }).expect(201);
      expect((await book(id, c).expect(409)).body.code).toBe('UNIT_HELD');
      // At list price is fine.
      await book(id, a, exec.token, PRICE).expect(201);
      expect((await book(await lead(), a).expect(409)).body.code).toBe('UNIT_NOT_AVAILABLE');

      const closed = await lead();
      await t
        .http()
        .post(`${api}/leads/${closed}/stage`)
        .auth(exec.token, bearer)
        .send({ stage: 'closed_lost', lostReason: 'Budget' })
        .expect(200);
      expect((await book(closed, (await inv.units(1))[0]).expect(422)).body.code).toBe('LEAD_CLOSED');
    });

    it('takes over the requester’s own hold', async () => {
      const [unit] = await inv.units(1);
      const hold = await t.http().post(`${api}/units/${unit}/holds`).auth(exec.token, bearer).send({ hours: 2 }).expect(201);
      await book(await lead(), unit).expect(201);
      const h = await ownerTx(t, (tx) => tx.unitHold.findUniqueOrThrow({ where: { id: hold.body.data.id } }));
      expect(h.status).toBe('CONVERTED');
      await t.http().delete(`${api}/units/${unit}/holds/${hold.body.data.id}`).auth(exec.token, bearer).expect(422);
    });

    it('lets exactly one of 10 simultaneous bookings of a unit through', async () => {
      const [unit] = await inv.units(1);
      const leads = await Promise.all(Array.from({ length: 10 }, () => lead()));
      const results = await Promise.all(leads.map((l) => book(l, unit)));
      const codes = results.map((r) => r.status).sort();
      expect(codes.filter((c) => c === 201)).toHaveLength(1);
      expect(codes.filter((c) => c === 409)).toHaveLength(9);
      const active = await ownerTx(t, (tx) =>
        tx.booking.count({ where: { unitId: unit, status: { in: ['PENDING_APPROVAL', 'CONFIRMED'] } } }),
      );
      expect(active).toBe(1);
    });
  });

  describe('approval (maker-checker)', () => {
    it('a different person with booking:approve confirms it: unit BOOKED, lead Booked', async () => {
      const [unit] = await inv.units(1);
      const id = await lead();
      const b = (await book(id, unit).expect(201)).body.data;
      await act(b.id, 'approve', exec.token).expect(403);
      await t.http().post(`${api}/bookings/${b.id}/approve`).auth(checker.token, bearer).set('If-Match', '9').expect(412);
      const r = await t
        .http()
        .post(`${api}/bookings/${b.id}/approve`)
        .auth(checker.token, bearer)
        .set('If-Match', String(b.version))
        .expect(200);
      expect(r.body.data).toMatchObject({ status: 'CONFIRMED', decidedBy: { id: checker.membershipId } });
      expect(await unitStatus(unit)).toBe('BOOKED');
      expect(await stageOf(id)).toBe('booked');
      expect((await act(b.id, 'approve', checker.token).expect(422)).body.code).toBe('BOOKING_NOT_PENDING');
      expect((await act(b.id, 'withdraw', exec.token, { reason: 'Changed mind' }).expect(422)).body.code).toBe('BOOKING_NOT_PENDING');
    });

    it('nobody approves their own booking, in the API or the database', async () => {
      const [unit] = await inv.units(1);
      const id = await lead(org.token);
      const b = (await book(id, unit, org.token).expect(201)).body.data;
      await act(b.id, 'approve', org.token).expect(403);
      await act(b.id, 'reject', org.token, { reason: 'Own decision' }).expect(403);
      await expect(
        ownerTx(t, (tx) =>
          tx.booking.update({
            where: { id: b.id },
            data: { status: 'CONFIRMED', decidedById: org.ownerMembershipId, decidedAt: new Date() },
          }),
        ),
      ).rejects.toThrow();
      await act(b.id, 'approve', checker.token).expect(200);
    });

    it('rejecting frees the unit and returns the lead to its earlier stage', async () => {
      const [unit] = await inv.units(1);
      const id = await lead();
      await t.http().post(`${api}/leads/${id}/stage`).auth(exec.token, bearer).send({ stage: 'contacted' }).expect(200);
      const b = (await book(id, unit).expect(201)).body.data;
      await act(b.id, 'reject', checker.token, {}).expect(400);
      const r = await act(b.id, 'reject', checker.token, { reason: 'Discount too high' }).expect(200);
      expect(r.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'Discount too high' });
      expect(await unitStatus(unit)).toBe('AVAILABLE');
      expect(await stageOf(id)).toBe('contacted');
      // The unit can be booked again.
      await book(await lead(), unit).expect(201);
    });

    it('only the requester withdraws a pending booking', async () => {
      const [unit] = await inv.units(1);
      const id = await lead();
      const b = (await book(id, unit).expect(201)).body.data;
      await act(b.id, 'withdraw', exec2.token, { reason: 'Not mine' }).expect(404);
      await act(b.id, 'withdraw', org.token, { reason: 'Not mine' }).expect(403);
      const r = await act(b.id, 'withdraw', exec.token, { reason: 'Customer asked for time' }).expect(200);
      expect(r.body.data).toMatchObject({ status: 'WITHDRAWN', withdrawReason: 'Customer asked for time' });
      expect(await unitStatus(unit)).toBe('AVAILABLE');
      expect(await stageOf(id)).toBe('new_inquiry');
    });

    it('with two bookings on one lead, the stage follows what is still active', async () => {
      const [u1, u2] = await inv.units(2);
      const id = await lead();
      const b1 = (await book(id, u1).expect(201)).body.data;
      const b2 = (await book(id, u2).expect(201)).body.data;
      await act(b1.id, 'reject', checker.token, { reason: 'Wrong floor' }).expect(200);
      expect(await stageOf(id)).toBe('booking_initiated');
      await act(b2.id, 'approve', checker.token).expect(200);
      expect(await stageOf(id)).toBe('booked');
    });
  });

  describe('cancelling a confirmed booking', () => {
    async function confirmed() {
      const [unit] = await inv.units(1);
      const id = await lead();
      const b = (await book(id, unit).expect(201)).body.data;
      await act(b.id, 'approve', checker.token).expect(200);
      return { unit, leadId: id, b: (await t.http().get(`${api}/bookings/${b.id}`).auth(exec.token, bearer).expect(200)).body.data };
    }

    it('needs a request and a second person’s approval; then the unit is free and the lead closes as Cancelled', async () => {
      const { unit, leadId, b } = await confirmed();
      await t
        .http()
        .post(`${api}/tasks`)
        .auth(exec.token, bearer)
        .send({ title: 'Collect cheque', dueAt: new Date(Date.now() + 86_400_000).toISOString(), leadId })
        .expect(201);
      expect((await act(b.id, 'cancellation/approve', checker.token).expect(422)).body.code).toBe('NO_CANCELLATION_PENDING');
      const req = await act(b.id, 'cancellation', exec.token, { reason: 'Loan not sanctioned' }).expect(200);
      expect(req.body.data.status).toBe('CONFIRMED');
      expect(req.body.data.cancellation).toMatchObject({ reason: 'Loan not sanctioned', pending: true, requestedById: exec.membershipId });
      expect(await unitStatus(unit)).toBe('BOOKED');
      expect((await act(b.id, 'cancellation', exec.token, { reason: 'Again' }).expect(422)).body.code).toBe('CANCELLATION_PENDING');
      await act(b.id, 'cancellation/approve', exec.token).expect(403);

      const done = await act(b.id, 'cancellation/approve', checker.token).expect(200);
      expect(done.body.data.status).toBe('CANCELLED');
      expect(await unitStatus(unit)).toBe('AVAILABLE');
      expect(await stageOf(leadId)).toBe('cancelled');
      const open = await ownerTx(t, (tx) => tx.task.count({ where: { leadId, status: 'OPEN' } }));
      expect(open).toBe(0);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'booking.cancelled', entityId: b.id } }));
      expect(audit?.after).toMatchObject({ status: 'CANCELLED', reason: 'Loan not sanctioned' });
    });

    it('a rejected cancellation keeps the booking; nobody approves their own cancellation request', async () => {
      const { unit, b } = await confirmed();
      expect((await act(b.id, 'cancellation/reject', checker.token, { reason: 'Nothing asked' }).expect(422)).body.code).toBe(
        'NO_CANCELLATION_PENDING',
      );
      await act(b.id, 'cancellation', exec.token, { reason: 'Customer upset' }).expect(200);
      const r = await act(b.id, 'cancellation/reject', checker.token, { reason: 'Resolved on a call' }).expect(200);
      expect(r.body.data).toMatchObject({ status: 'CONFIRMED', cancellation: { pending: false, rejectionReason: 'Resolved on a call' } });
      expect(await unitStatus(unit)).toBe('BOOKED');
      // The owner asks this time, so the owner cannot approve it.
      await act(b.id, 'cancellation', org.token, { reason: 'Second request' }).expect(200);
      await act(b.id, 'cancellation/approve', org.token).expect(403);
      await act(b.id, 'cancellation/approve', checker.token).expect(200);
    });

    it('pending bookings are withdrawn or rejected, not cancelled', async () => {
      const [unit] = await inv.units(1);
      const b = (await book(await lead(), unit).expect(201)).body.data;
      expect((await act(b.id, 'cancellation', exec.token, { reason: 'Changed mind' }).expect(422)).body.code).toBe('BOOKING_NOT_CONFIRMED');
    });
  });

  describe('lists, scope and isolation', () => {
    it('lists bookings with filters, including the ones waiting for my decision', async () => {
      const [u1, u2] = await inv.units(2);
      const mine = (await book(await lead(), u1).expect(201)).body.data;
      const theirs = (await book(await lead(org.token), u2, org.token).expect(201)).body.data;
      const forChecker = (
        await t.http().get(`${api}/bookings`).query({ awaitingMyDecision: 'yes', limit: 200 }).auth(checker.token, bearer).expect(200)
      ).body;
      const ids = forChecker.data.map((x: { id: string }) => x.id);
      expect(ids).toEqual(expect.arrayContaining([mine.id, theirs.id]));
      const forOwner = (
        await t.http().get(`${api}/bookings`).query({ awaitingMyDecision: 'yes', limit: 200 }).auth(org.token, bearer).expect(200)
      ).body;
      expect(forOwner.data.map((x: { id: string }) => x.id)).toContain(mine.id);
      expect(forOwner.data.map((x: { id: string }) => x.id)).not.toContain(theirs.id);
      const pending = (
        await t
          .http()
          .get(`${api}/bookings`)
          .query({ status: 'PENDING_APPROVAL', projectId: inv.projectId, limit: 1 })
          .auth(org.token, bearer)
          .expect(200)
      ).body;
      expect(pending.data).toHaveLength(1);
      expect(pending.page.hasMore).toBe(true);
      await t.http().get(`${api}/bookings`).query({ status: 'MAYBE' }).auth(org.token, bearer).expect(400);
      const forLead = (await t.http().get(`${api}/leads/${mine.lead.id}/bookings`).auth(exec.token, bearer).expect(200)).body;
      expect(forLead.data.map((x: { id: string }) => x.id)).toEqual([mine.id]);
    });

    it("keeps to data scope: another salesperson's bookings are not found", async () => {
      const [unit] = await inv.units(1);
      const b = (await book(await lead(), unit).expect(201)).body.data;
      await t.http().get(`${api}/bookings/${b.id}`).auth(exec2.token, bearer).expect(404);
      await t.http().get(`${api}/leads/${b.lead.id}/bookings`).auth(exec2.token, bearer).expect(404);
      await book(b.lead.id, (await inv.units(1))[0], exec2.token).expect(404);
      const list = (await t.http().get(`${api}/bookings`).query({ limit: 200 }).auth(exec2.token, bearer).expect(200)).body;
      expect(list.data.map((x: { id: string }) => x.id)).not.toContain(b.id);
      // Finance (company scope, no branch set) sees only what it owns: nothing here.
      const fin = (await t.http().get(`${api}/bookings`).auth(finance.token, bearer).expect(200)).body;
      expect(fin.data).toHaveLength(0);
    });

    it("never shows or changes another organization's bookings", async () => {
      const [unit] = await inv.units(1);
      const b = (await book(await lead(), unit).expect(201)).body.data;
      await t.http().get(`${api}/bookings/${b.id}`).auth(other.token, bearer).expect(404);
      await t.http().get(`${api}/leads/${b.lead.id}/bookings`).auth(other.token, bearer).expect(404);
      for (const [path, body] of [
        ['approve', {}],
        ['reject', { reason: 'Nope nope' }],
        ['withdraw', { reason: 'Nope nope' }],
        ['cancellation', { reason: 'Nope nope' }],
        ['cancellation/approve', {}],
        ['cancellation/reject', { reason: 'Nope nope' }],
      ] as const) {
        await act(b.id, path, other.token, body).expect(404);
      }
      await book(b.lead.id, otherUnit, other.token).expect(404);
      expect((await t.http().get(`${api}/bookings`).auth(other.token, bearer).expect(200)).body.data).toHaveLength(0);
      expect((await t.http().get(`${api}/bookings/${b.id}`).auth(exec.token, bearer).expect(200)).body.data.status).toBe(
        'PENDING_APPROVAL',
      );
    });

    it('a lead with a booking cannot be merged away', async () => {
      const email = `${uniq('m')}@bk.test`;
      const keep = await lead(org.token, { email, name: 'Ravi Kumar' });
      const booked = await lead(org.token, { email, name: 'Ravi K' });
      await book(booked, (await inv.units(1))[0], org.token).expect(201);
      expect(
        (await t.http().post(`${api}/leads/${keep}/merge`).auth(org.token, bearer).send({ otherLeadId: booked }).expect(422)).body.code,
      ).toBe('LEAD_HAS_BOOKING');
    });
  });
});

describe('Booking authorization matrix', () => {
  let t: TestApp;
  let leadId: string;
  let bookingId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const cases_: Call[] = [
    { name: 'GET /bookings', perm: 'booking:read', run: (tk) => status(t.http().get(`${api}/bookings`).auth(tk, bearer)) },
    { name: 'GET /bookings/:id', perm: 'booking:read', run: (tk) => status(t.http().get(`${api}/bookings/${bookingId}`).auth(tk, bearer)) },
    {
      name: 'GET /leads/:id/bookings',
      perm: 'booking:read',
      run: (tk) => status(t.http().get(`${api}/leads/${leadId}/bookings`).auth(tk, bearer)),
    },
    {
      name: 'POST /leads/:id/bookings',
      perm: 'booking:create',
      run: (tk) => status(t.http().post(`${api}/leads/${leadId}/bookings`).auth(tk, bearer).send({ unitId: 'bad' })),
    },
    ...(['approve', 'cancellation/approve'] as const).map((p): Call => ({
      name: `POST /bookings/:id/${p}`,
      perm: 'booking:approve',
      run: (tk: string) => status(t.http().post(`${api}/bookings/${bookingId}/${p}`).auth(tk, bearer).set('If-Match', 'x')),
    })),
    ...(['reject', 'cancellation/reject'] as const).map((p): Call => ({
      name: `POST /bookings/:id/${p}`,
      perm: 'booking:approve',
      run: (tk: string) => status(t.http().post(`${api}/bookings/${bookingId}/${p}`).auth(tk, bearer).send({})),
    })),
    ...(['withdraw', 'cancellation'] as const).map((p): Call => ({
      name: `POST /bookings/:id/${p}`,
      perm: 'booking:create',
      run: (tk: string) => status(t.http().post(`${api}/bookings/${bookingId}/${p}`).auth(tk, bearer).send({})),
    })),
  ];
  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'bk-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'bk-matrix', [role.key], `${role.key}@bk-matrix.test`)).token);
    }
    const checker = tokens.get('sales_head')!;
    const inv = await inventory(t, owner.token, checker);
    const [unit] = await inv.units(1);
    leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(owner.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Buyer', phone: '+919820088888' } })
        .expect(201)
    ).body.data.id;
    bookingId = (
      await t
        .http()
        .post(`${api}/leads/${leadId}/bookings`)
        .auth(owner.token, bearer)
        .send({ unitId: unit, agreedPriceMinor: PRICE })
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
