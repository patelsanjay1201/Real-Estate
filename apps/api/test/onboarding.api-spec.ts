import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';
import { DEFAULT_ONBOARDING_STEPS } from '../src/modules/onboarding/onboarding-lifecycle';
import { inventory, PRICE } from './booking-fixture';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9197${String(40_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;

type Member = { membershipId: string; token: string };
type Step = { id: string; name: string; required: boolean; status: string; dueAt: string; version: number; note: string | null };

describe('Customer onboarding', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: Member;
  let exec2: Member;
  let crm: Member;
  let finance: Member;
  let checker: Member;
  let inv: Awaited<ReturnType<typeof inventory>>;

  async function lead(token = exec.token) {
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({ source: 'WALK_IN', contact: { fullName: `Buyer ${++seq}`, phone: phone() } })
      .expect(201);
    return r.body.data.id as string;
  }
  /** A booking requested by `token` and approved by the checker; returns the booking and its checklist. */
  async function confirmed(token = exec.token) {
    const [unit] = await inv.units(1);
    const leadId = await lead(token);
    const b = (
      await t.http().post(`${api}/leads/${leadId}/bookings`).auth(token, bearer).send({ unitId: unit, agreedPriceMinor: PRICE }).expect(201)
    ).body.data;
    const pending = (await t.http().get(`${api}/bookings/${b.id}/onboarding`).auth(token, bearer).expect(200)).body.data;
    expect(pending).toBeNull();
    await t.http().post(`${api}/bookings/${b.id}/approve`).auth(checker.token, bearer).expect(200);
    const c = (await t.http().get(`${api}/bookings/${b.id}/onboarding`).auth(token, bearer).expect(200)).body.data;
    return { booking: b, leadId, unit, checklist: c };
  }
  const step = (checklistId: string, s: Step, action: 'done' | 'skip' | 'reopen', body: Record<string, unknown> = {}, token = exec.token) =>
    t
      .http()
      .post(`${api}/onboarding/${checklistId}/steps/${s.id}/${action}`)
      .auth(token, bearer)
      .set('If-Match', String(s.version))
      .send(body);

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'ob');
    other = await newOrg(t, 'ob-other');
    exec = await addMember(t, org.token, 'ob', ['sales_executive'], 'exec@ob.test');
    exec2 = await addMember(t, org.token, 'ob', ['sales_executive'], 'exec2@ob.test');
    crm = await addMember(t, org.token, 'ob', ['crm_executive'], 'crm@ob.test');
    finance = await addMember(t, org.token, 'ob', ['finance'], 'finance@ob.test');
    // A checker who sees every lead: approves price lists and bookings, and reads onboarding.
    await t
      .http()
      .post(`${api}/roles`)
      .auth(org.token, bearer)
      .send({
        key: 'checker',
        name: 'Checker',
        scope: 'ORGANIZATION',
        permissions: [
          'lead:read',
          'booking:read',
          'booking:approve',
          'price:read',
          'price:approve',
          'project:read',
          'unit:read',
          'onboarding:read',
        ],
      })
      .expect(201);
    checker = await addMember(t, org.token, 'ob', ['checker'], 'checker@ob.test');
    inv = await inventory(t, org.token, checker.token);
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('starting', () => {
    it('confirming a booking starts a checklist from the default steps, with due dates from the confirmation', async () => {
      const before = Date.now();
      const { booking, leadId, checklist } = await confirmed();
      expect(checklist).toMatchObject({
        status: 'IN_PROGRESS',
        booking: { id: booking.id, number: booking.number, status: 'CONFIRMED' },
        lead: { id: leadId },
        progress: { requiredDone: 0, required: 6, overdue: 0 },
      });
      expect(checklist.steps).toHaveLength(7);
      expect(checklist.steps[0]).toMatchObject({ position: 1, name: 'Welcome call to the customer', required: true, status: 'PENDING' });
      const loan = checklist.steps.find((s: Step) => s.name === 'Home loan details');
      expect(loan.required).toBe(false);
      const due = new Date(checklist.steps[0].dueAt).getTime();
      expect(due).toBeGreaterThanOrEqual(before + 24 * 3600_000 - 1000);
      expect(due).toBeLessThanOrEqual(Date.now() + 24 * 3600_000 + 1000);
      const acts = await ownerTx(t, (tx) => tx.leadActivity.findMany({ where: { leadId, type: 'ONBOARDING_STARTED' } }));
      expect(acts).toHaveLength(1);
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'onboarding.started', entityId: checklist.id } }));
      expect(audit).toBeTruthy();
    });

    it('rejected and withdrawn bookings get no checklist', async () => {
      const [u1, u2] = await inv.units(2);
      const a = (
        await t
          .http()
          .post(`${api}/leads/${await lead()}/bookings`)
          .auth(exec.token, bearer)
          .send({ unitId: u1, agreedPriceMinor: PRICE })
          .expect(201)
      ).body.data;
      await t.http().post(`${api}/bookings/${a.id}/reject`).auth(checker.token, bearer).send({ reason: 'Wrong unit' }).expect(200);
      const b = (
        await t
          .http()
          .post(`${api}/leads/${await lead()}/bookings`)
          .auth(exec.token, bearer)
          .send({ unitId: u2, agreedPriceMinor: PRICE })
          .expect(201)
      ).body.data;
      await t.http().post(`${api}/bookings/${b.id}/withdraw`).auth(exec.token, bearer).send({ reason: 'Customer paused' }).expect(200);
      for (const id of [a.id, b.id])
        expect((await t.http().get(`${api}/bookings/${id}/onboarding`).auth(exec.token, bearer).expect(200)).body.data).toBeNull();
    });
  });

  describe('working through the steps', () => {
    it('marks steps done with a note; the checklist completes when every required step is done, and reopening undoes that', async () => {
      const { leadId, checklist } = await confirmed();
      // This test is about completion; the document and plan requirements have their own test below.
      await ownerTx(t, (tx) => tx.onboardingStep.updateMany({ where: { checklistId: checklist.id }, data: { requirement: 'NONE' } }));
      let c = checklist;
      const required = c.steps.filter((s: Step) => s.required) as Step[];
      for (const s of required.slice(0, -1)) {
        c = (
          await step(
            c.id,
            c.steps.find((x: Step) => x.id === s.id),
            'done',
            { note: `Done: ${s.name}` },
          ).expect(200)
        ).body.data;
      }
      expect(c).toMatchObject({ status: 'IN_PROGRESS', progress: { requiredDone: 5, required: 6 } });
      const first = c.steps[0];
      expect(first).toMatchObject({ status: 'DONE', note: 'Done: Welcome call to the customer', doneBy: { id: exec.membershipId } });
      // A finished step cannot be finished again, and a stale version is refused.
      expect((await step(c.id, first, 'done').expect(422)).body.code).toBe('STEP_NOT_PENDING');
      const last = c.steps.find((s: Step) => s.id === required[required.length - 1].id);
      await step(c.id, { ...last, version: last.version + 1 }, 'done').expect(412);
      c = (await step(c.id, last, 'done').expect(200)).body.data;
      // The optional step is still pending: it does not hold up completion.
      expect(c).toMatchObject({ status: 'COMPLETED', progress: { requiredDone: 6, required: 6 } });
      expect(c.completedAt).toBeTruthy();
      const acts = await ownerTx(t, (tx) =>
        tx.leadActivity.findMany({ where: { leadId, type: { in: ['ONBOARDING_STEP_DONE', 'ONBOARDING_COMPLETED'] } } }),
      );
      expect(acts.filter((a) => a.type === 'ONBOARDING_STEP_DONE')).toHaveLength(6);
      expect(acts.filter((a) => a.type === 'ONBOARDING_COMPLETED')).toHaveLength(1);
      // Reopening a required step puts the checklist back in progress, with a reason in the audit log.
      const reopened = c.steps.find((s: Step) => s.id === last.id);
      await step(c.id, reopened, 'reopen', {}).expect(400);
      c = (await step(c.id, reopened, 'reopen', { reason: 'Signature missing on page 3' }).expect(200)).body.data;
      expect(c.status).toBe('IN_PROGRESS');
      expect(c.completedAt).toBeNull();
      expect(c.steps.find((s: Step) => s.id === last.id)).toMatchObject({ status: 'PENDING', note: null, doneBy: null, doneAt: null });
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'onboarding.step_reopened', entityId: last.id } }));
      expect(audit?.after).toMatchObject({ status: 'PENDING', reason: 'Signature missing on page 3' });
      expect(await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'onboarding.reopened', entityId: c.id } }))).toBe(1);
      // Reopening a pending step makes no sense.
      expect(
        (
          await step(
            c.id,
            c.steps.find((s: Step) => s.id === last.id),
            'reopen',
            { reason: 'Again' },
          ).expect(422)
        ).body.code,
      ).toBe('STEP_NOT_FINISHED');
    });

    it('a document step closes only once its document is verified; the plan step only once the plan is approved (F-11, F-23)', async () => {
      const { booking, leadId, checklist: c } = await confirmed();
      const by = (name: string) => c.steps.find((s: Step) => s.name === name) as Step & { requirement: string };
      const kyc = by('Collect KYC documents');
      const photos = by('Collect photographs of the applicants');
      const plan = by('Share the payment plan');
      expect([kyc.requirement, photos.requirement, plan.requirement, by('Welcome call to the customer').requirement]).toEqual([
        'VERIFIED_DOCUMENT',
        'VERIFIED_DOCUMENT',
        'APPROVED_PAYMENT_PLAN',
        'NONE',
      ]);
      expect((await step(c.id, photos, 'done').expect(422)).body.code).toBe('STEP_NEEDS_DOCUMENT');
      const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('1 0 obj << >> endobj\n%%EOF\n')]);
      const doc = (
        await t
          .http()
          .post(`${api}/leads/${leadId}/documents`)
          .auth(exec.token, bearer)
          .field('category', 'ID_PROOF')
          .field('onboardingStepId', kyc.id)
          .attach('file', PDF, 'pan.pdf')
          .expect(201)
      ).body.data;
      const refused = (await step(c.id, kyc, 'done').expect(422)).body;
      expect(refused.code).toBe('STEP_DOCUMENT_UNVERIFIED');
      expect(refused.detail).toMatch(/pan\.pdf/);
      await t.http().post(`${api}/documents/${doc.id}/verify`).auth(org.token, bearer).expect(200);
      await step(c.id, kyc, 'done').expect(200);

      expect((await step(c.id, plan, 'done').expect(422)).body.code).toBe('STEP_NEEDS_APPROVED_PLAN');
      await t
        .http()
        .put(`${api}/bookings/${booking.id}/payment-plan`)
        .auth(exec.token, bearer)
        .send({ installments: [{ name: 'On booking', dueDate: new Date().toISOString().slice(0, 10), amountMinor: PRICE }] })
        .expect(200);
      await t.http().post(`${api}/bookings/${booking.id}/payment-plan/submit`).auth(exec.token, bearer).expect(200);
      expect((await step(c.id, plan, 'done').expect(422)).body.code).toBe('STEP_NEEDS_APPROVED_PLAN');
      await t.http().post(`${api}/bookings/${booking.id}/payment-plan/approve`).auth(org.token, bearer).expect(200);
      await step(c.id, plan, 'done').expect(200);
    });

    it('keeps the requirement when the organization changes its steps, and refuses an unknown one', async () => {
      const steps = [
        { name: 'Welcome call', required: true, dueDays: 1 },
        { name: 'Collect KYC', required: true, dueDays: 3, requirement: 'VERIFIED_DOCUMENT' },
      ];
      const put = (body: unknown) =>
        t
          .http()
          .put(`${api}/onboarding-template`)
          .auth(org.token, bearer)
          .send(body as object);
      const saved = (await put({ steps }).expect(200)).body.data;
      expect(saved.map((x: { requirement: string }) => x.requirement)).toEqual(['NONE', 'VERIFIED_DOCUMENT']);
      await put({ steps: [{ name: 'X step', required: true, dueDays: 1, requirement: 'SIGNED_IN_BLOOD' }] }).expect(400);
      // Back to the default steps for the other tests.
      await put({ steps: DEFAULT_ONBOARDING_STEPS }).expect(200);
    });

    it('skips only optional steps, with a reason; the database refuses a skipped required step', async () => {
      const { checklist: c } = await confirmed();
      const loan = c.steps.find((s: Step) => !s.required);
      const welcome = c.steps[0];
      expect((await step(c.id, welcome, 'skip', { reason: 'Not needed' }).expect(422)).body.code).toBe('STEP_REQUIRED');
      await step(c.id, loan, 'skip', {}).expect(400);
      const after = (await step(c.id, loan, 'skip', { reason: 'Paying from savings' }).expect(200)).body.data;
      expect(after.steps.find((s: Step) => s.id === loan.id)).toMatchObject({ status: 'SKIPPED', note: 'Paying from savings' });
      await expect(
        ownerTx(t, (tx) =>
          tx.onboardingStep.update({
            where: { id: welcome.id },
            data: { status: 'SKIPPED', note: 'x', doneAt: new Date(), doneById: exec.membershipId },
          }),
        ),
      ).rejects.toThrow(/onboarding_steps_required_not_skipped/);
    });

    it('a cancelled booking closes its checklist; finished steps stay and nothing more can change', async () => {
      const { booking, checklist: c } = await confirmed();
      await step(c.id, c.steps[0], 'done').expect(200);
      await t
        .http()
        .post(`${api}/bookings/${booking.id}/cancellation`)
        .auth(exec.token, bearer)
        .send({ reason: 'Loan refused' })
        .expect(200);
      await t.http().post(`${api}/bookings/${booking.id}/cancellation/approve`).auth(checker.token, bearer).expect(200);
      const after = (await t.http().get(`${api}/onboarding/${c.id}`).auth(exec.token, bearer).expect(200)).body.data;
      expect(after.status).toBe('CANCELLED');
      expect(after.steps[0].status).toBe('DONE');
      expect((await step(c.id, after.steps[1], 'done').expect(422)).body.code).toBe('ONBOARDING_CANCELLED');
      expect(await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'onboarding.cancelled', entityId: c.id } }))).toBe(1);
    });

    it('a step id from another checklist is not found', async () => {
      const a = await confirmed();
      const b = await confirmed();
      await step(a.checklist.id, b.checklist.steps[0], 'done').expect(404);
    });
  });

  describe('the template', () => {
    it('lists the default steps, and replacing them affects only bookings confirmed afterwards', async () => {
      const running = (await confirmed()).checklist;
      const tpl = (await t.http().get(`${api}/onboarding-template`).auth(exec.token, bearer).expect(200)).body.data;
      expect(tpl).toHaveLength(7);
      const steps = [
        { name: 'Welcome call', required: true, dueDays: 1 },
        { name: 'KYC', description: 'PAN and Aadhaar', required: true, dueDays: 2 },
        { name: 'Parking choice', required: false, dueDays: 10 },
      ];
      await t.http().put(`${api}/onboarding-template`).auth(exec.token, bearer).send({ steps }).expect(403);
      await t.http().put(`${api}/onboarding-template`).auth(org.token, bearer).send({ steps: [] }).expect(400);
      await t
        .http()
        .put(`${api}/onboarding-template`)
        .auth(org.token, bearer)
        .send({ steps: [{ name: 'A', required: true, dueDays: 1 }] })
        .expect(400);
      await t
        .http()
        .put(`${api}/onboarding-template`)
        .auth(org.token, bearer)
        .send({ steps: [{ name: 'KYC', required: true, dueDays: 400 }] })
        .expect(400);
      expect(
        (
          await t
            .http()
            .put(`${api}/onboarding-template`)
            .auth(org.token, bearer)
            .send({ steps: [steps[1], { ...steps[1], name: 'kyc' }] })
            .expect(422)
        ).body.code,
      ).toBe('DUPLICATE_STEP');
      const saved = (await t.http().put(`${api}/onboarding-template`).auth(org.token, bearer).send({ steps }).expect(200)).body.data;
      expect(saved.map((s: { position: number; name: string }) => [s.position, s.name])).toEqual([
        [1, 'Welcome call'],
        [2, 'KYC'],
        [3, 'Parking choice'],
      ]);
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirst({ where: { action: 'onboarding.template_changed' }, orderBy: { id: 'desc' } }),
      );
      expect((audit?.before as { steps: unknown[] }).steps).toHaveLength(7);
      expect((audit?.after as { steps: unknown[] }).steps).toHaveLength(3);
      const fresh = (await confirmed()).checklist;
      expect(fresh.steps.map((s: Step) => s.name)).toEqual(['Welcome call', 'KYC', 'Parking choice']);
      expect(fresh.progress.required).toBe(2);
      const again = (await t.http().get(`${api}/onboarding/${running.id}`).auth(exec.token, bearer).expect(200)).body.data;
      expect(again.steps).toHaveLength(7);
      // Back to the default for the rest of the file.
      await t.http().put(`${api}/onboarding-template`).auth(org.token, bearer).send({ steps: DEFAULT_ONBOARDING_STEPS }).expect(200);
    });
  });

  describe('lists, scope and isolation', () => {
    it('lists checklists by status and project, and the ones with overdue steps', async () => {
      const a = (await confirmed()).checklist;
      const b = (await confirmed()).checklist;
      // Make one of b's steps overdue.
      await ownerTx(t, (tx) =>
        tx.onboardingStep.update({ where: { id: b.steps[0].id }, data: { dueAt: new Date(Date.now() - 3600_000) } }),
      );
      const all = (await t.http().get(`${api}/onboarding`).query({ limit: 200 }).auth(exec.token, bearer).expect(200)).body.data;
      const ids = all.map((x: { id: string }) => x.id);
      expect(ids).toEqual(expect.arrayContaining([a.id, b.id]));
      const overdue = (await t.http().get(`${api}/onboarding`).query({ overdue: 'yes', limit: 200 }).auth(exec.token, bearer).expect(200))
        .body.data;
      expect(overdue.map((x: { id: string }) => x.id)).toContain(b.id);
      expect(overdue.map((x: { id: string }) => x.id)).not.toContain(a.id);
      expect(overdue.find((x: { id: string }) => x.id === b.id).progress.overdue).toBe(1);
      const inProject = (
        await t.http().get(`${api}/onboarding`).query({ projectId: inv.projectId, limit: 200 }).auth(exec.token, bearer).expect(200)
      ).body.data;
      expect(inProject.length).toBeGreaterThanOrEqual(2);
      const completed = (
        await t.http().get(`${api}/onboarding`).query({ status: 'COMPLETED', limit: 200 }).auth(exec.token, bearer).expect(200)
      ).body.data;
      expect(completed.map((x: { id: string }) => x.id)).not.toContain(a.id);
      await t.http().get(`${api}/onboarding`).query({ overdue: 'no' }).auth(exec.token, bearer).expect(400);
    });

    it("keeps to data scope: another salesperson's checklists are not found; read-only roles cannot change steps", async () => {
      const { booking, checklist: c } = await confirmed();
      await t.http().get(`${api}/onboarding/${c.id}`).auth(exec2.token, bearer).expect(404);
      await t.http().get(`${api}/bookings/${booking.id}/onboarding`).auth(exec2.token, bearer).expect(404);
      await step(c.id, c.steps[0], 'done', {}, exec2.token).expect(404);
      const list = (await t.http().get(`${api}/onboarding`).query({ limit: 200 }).auth(exec2.token, bearer).expect(200)).body.data;
      expect(list.map((x: { id: string }) => x.id)).not.toContain(c.id);
      // An organization-wide checker and the owner see it.
      await t.http().get(`${api}/onboarding/${c.id}`).auth(checker.token, bearer).expect(200);
      await t.http().get(`${api}/onboarding/${c.id}`).auth(org.token, bearer).expect(200);
      // Finance reads onboarding but cannot change it.
      await step(c.id, c.steps[0], 'done', {}, finance.token).expect(403);
      // The CRM executive without a branch sees only their own leads' bookings.
      await t.http().get(`${api}/onboarding/${c.id}`).auth(crm.token, bearer).expect(404);
    });

    it("never shows or changes another organization's checklists", async () => {
      const { booking, checklist: c } = await confirmed();
      await t.http().get(`${api}/onboarding/${c.id}`).auth(other.token, bearer).expect(404);
      await t.http().get(`${api}/bookings/${booking.id}/onboarding`).auth(other.token, bearer).expect(404);
      await step(c.id, c.steps[0], 'done', {}, other.token).expect(404);
      const list = (await t.http().get(`${api}/onboarding`).query({ limit: 200 }).auth(other.token, bearer).expect(200)).body.data;
      expect(list).toHaveLength(0);
      // The other organization's template is its own default, untouched by this one.
      const tpl = (await t.http().get(`${api}/onboarding-template`).auth(other.token, bearer).expect(200)).body.data;
      expect(tpl).toHaveLength(7);
      await t
        .http()
        .put(`${api}/onboarding-template`)
        .auth(other.token, bearer)
        .send({ steps: [{ name: 'Only step', required: true, dueDays: 1 }] })
        .expect(200);
      expect((await t.http().get(`${api}/onboarding-template`).auth(org.token, bearer).expect(200)).body.data).toHaveLength(7);
    });
  });
});

describe('Onboarding authorization matrix', () => {
  let t: TestApp;
  let checklistId: string;
  let stepId: string;
  let bookingId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const cases_: Call[] = [
    { name: 'GET /onboarding', perm: 'onboarding:read', run: (tk) => status(t.http().get(`${api}/onboarding`).auth(tk, bearer)) },
    {
      name: 'GET /onboarding/:id',
      perm: 'onboarding:read',
      run: (tk) => status(t.http().get(`${api}/onboarding/${checklistId}`).auth(tk, bearer)),
    },
    {
      name: 'GET /bookings/:id/onboarding',
      perm: 'onboarding:read',
      run: (tk) => status(t.http().get(`${api}/bookings/${bookingId}/onboarding`).auth(tk, bearer)),
    },
    ...(['done', 'skip', 'reopen'] as const).map((p): Call => ({
      name: `POST /onboarding/:id/steps/:stepId/${p}`,
      perm: 'onboarding:manage',
      run: (tk) =>
        status(t.http().post(`${api}/onboarding/${checklistId}/steps/${stepId}/${p}`).auth(tk, bearer).set('If-Match', 'x').send({})),
    })),
    {
      name: 'GET /onboarding-template',
      perm: 'onboarding:read',
      run: (tk) => status(t.http().get(`${api}/onboarding-template`).auth(tk, bearer)),
    },
    {
      name: 'PUT /onboarding-template',
      perm: 'onboarding:configure',
      run: (tk) => status(t.http().put(`${api}/onboarding-template`).auth(tk, bearer).send({ steps: [] })),
    },
  ];
  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'ob-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'ob-matrix', [role.key], `${role.key}@ob-matrix.test`)).token);
    }
    const inv = await inventory(t, owner.token, tokens.get('sales_head')!);
    const [unit] = await inv.units(1);
    const leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(owner.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Buyer', phone: '+919820077777' } })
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
    const c = (await t.http().get(`${api}/bookings/${bookingId}/onboarding`).auth(owner.token, bearer).expect(200)).body.data;
    checklistId = c.id;
    stepId = c.steps[0].id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const code = await cases_.find((c) => c.name === name)!.run(tokens.get(roleKey)!);
    if (allowed) expect(code).not.toBe(403);
    else expect(code).toBe(403);
  });
});
