import { Injectable } from '@nestjs/common';
import { Prisma, type ActivityType } from '@reos/db';
import { businessRule, forbidden, notFound, staleVersion } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import * as D from './payments.dto';
import { allocate, today, ymd } from './allocate';
import { loadReceipt } from './receipt';
import { syncDealStage } from '../bookings/deal-stage';
import { emitEvent } from '../workflows/events';

const person = { select: { id: true, user: { select: { fullName: true } } } } as const;

export const PLAN_INCLUDE = {
  installments: { orderBy: { position: 'asc' } },
  submittedBy: person,
  decidedBy: person,
} satisfies Prisma.PaymentPlanInclude;
export const PAYMENT_INCLUDE = {
  recordedBy: person,
  decidedBy: person,
  booking: { select: { id: true, number: true, lead: { select: { id: true, contact: { select: { fullName: true } } } } } },
} satisfies Prisma.PaymentInclude;
const REFUND_INC = { requestedBy: person, decidedBy: person, booking: PAYMENT_INCLUDE.booking } satisfies Prisma.RefundInclude;

export type PlanRow = Prisma.PaymentPlanGetPayload<{ include: typeof PLAN_INCLUDE }>;
export type PaymentRow = Prisma.PaymentGetPayload<{ include: typeof PAYMENT_INCLUDE }>;
export type RefundRow = Prisma.RefundGetPayload<{ include: typeof REFUND_INC }>;

export { allocate, today, type InstallmentState } from './allocate';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Everything about a booking's money: plan with each installment's state, payments, refunds and totals. */
  summary(ctx: TenantContext, bookingId: string) {
    return this.db.tenant(ctx, (tx) => this.load(tx, ctx, bookingId));
  }

  // ─── Payment plan ──────────────────────────────────────────────────────────

  /** Drafts (or redrafts) the plan. The installments must add up to the booking's agreed price. */
  setPlan(ctx: TenantContext, bookingId: string, dto: D.PlanDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, bookingId);
      if (b.status !== 'CONFIRMED') throw businessRule('BOOKING_NOT_CONFIRMED', 'A payment plan needs a confirmed booking');
      const names = dto.installments.map((i) => i.name.toLowerCase());
      if (new Set(names).size !== names.length) throw businessRule('DUPLICATE_INSTALLMENT', 'Each installment needs its own name');
      const total = dto.installments.reduce((s, i) => s + BigInt(i.amountMinor), 0n);
      if (total !== b.agreedPriceMinor) {
        throw businessRule('PLAN_TOTAL_MISMATCH', 'The installments must add up to the agreed price', {
          errors: [{ field: 'installments', agreedPriceMinor: b.agreedPriceMinor.toString(), totalMinor: total.toString() }],
        });
      }
      let plan = await tx.paymentPlan.findFirst({ where: { organizationId: ctx.organizationId, bookingId } });
      if (plan && plan.status !== 'DRAFT') throw businessRule('PLAN_LOCKED', 'The plan has been submitted or approved and cannot change');
      if (plan && expectedVersion !== undefined && plan.version !== expectedVersion) throw staleVersion();
      const before = plan
        ? await tx.installment.findMany({ where: { organizationId: ctx.organizationId, planId: plan.id }, orderBy: { position: 'asc' } })
        : [];
      if (plan) {
        await tx.installment.deleteMany({ where: { organizationId: ctx.organizationId, planId: plan.id } });
        plan = await tx.paymentPlan.update({ where: { id: plan.id }, data: { version: { increment: 1 } } });
      } else {
        plan = await tx.paymentPlan.create({ data: { organizationId: ctx.organizationId, bookingId } });
      }
      await tx.installment.createMany({
        data: dto.installments.map((i, n) => ({
          organizationId: ctx.organizationId,
          planId: plan.id,
          position: n + 1,
          name: i.name,
          dueDate: new Date(`${i.dueDate}T00:00:00Z`),
          amountMinor: BigInt(i.amountMinor),
        })),
      });
      const view = (rows: { name: string; dueDate: Date | string; amountMinor: bigint | string }[]) =>
        rows.map((r) => ({
          name: r.name,
          dueDate: typeof r.dueDate === 'string' ? r.dueDate : ymd(r.dueDate),
          amountMinor: r.amountMinor.toString(),
        }));
      await this.audit.record(tx, ctx, {
        action: 'payment_plan.drafted',
        entityType: 'payment_plan',
        entityId: plan.id,
        before: before.length ? { installments: view(before) } : undefined,
        after: { bookingId, installments: view(dto.installments) },
      });
      return this.load(tx, ctx, bookingId);
    });
  }

  submitPlan(ctx: TenantContext, bookingId: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const plan = await this.lockPlan(tx, ctx, bookingId, expectedVersion);
      if (plan.status !== 'DRAFT') throw businessRule('PLAN_NOT_DRAFT', 'The plan is already submitted or approved');
      await tx.paymentPlan.update({
        where: { id: plan.id },
        data: {
          status: 'PENDING_APPROVAL',
          submittedById: ctx.membershipId,
          submittedAt: new Date(),
          decidedById: null,
          decidedAt: null,
          rejectionReason: null,
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'payment_plan.submitted',
        entityType: 'payment_plan',
        entityId: plan.id,
        before: { status: 'DRAFT' },
        after: { status: 'PENDING_APPROVAL' },
      });
      return this.load(tx, ctx, bookingId);
    });
  }

  decidePlan(ctx: TenantContext, bookingId: string, approve: boolean, reason: string | undefined, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const plan = await this.lockPlan(tx, ctx, bookingId, expectedVersion);
      if (plan.status !== 'PENDING_APPROVAL') throw businessRule('PLAN_NOT_PENDING', 'The plan is not waiting for approval');
      this.assertChecker(ctx, plan.submittedById!, 'approve a payment plan you submitted');
      await tx.paymentPlan.update({
        where: { id: plan.id },
        data: approve
          ? { status: 'APPROVED', decidedById: ctx.membershipId, decidedAt: new Date(), version: { increment: 1 } }
          : { status: 'DRAFT', decidedById: ctx.membershipId, decidedAt: new Date(), rejectionReason: reason!, version: { increment: 1 } },
      });
      if (approve) await this.activity(tx, ctx, bookingId, 'PAYMENT_PLAN_APPROVED', null, { planId: plan.id });
      await this.audit.record(tx, ctx, {
        action: approve ? 'payment_plan.approved' : 'payment_plan.returned',
        entityType: 'payment_plan',
        entityId: plan.id,
        before: { status: 'PENDING_APPROVAL' },
        after: { status: approve ? 'APPROVED' : 'DRAFT', ...(reason ? { reason } : {}) },
      });
      if (approve) await this.syncDeal(tx, ctx, bookingId, 'Payment plan approved');
      return this.load(tx, ctx, bookingId);
    });
  }

  // ─── Payments ──────────────────────────────────────────────────────────────

  /** Money the customer says they paid. It counts only once someone else confirms it. */
  record(ctx: TenantContext, bookingId: string, dto: D.RecordPaymentDto) {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, bookingId);
      if (b.status !== 'CONFIRMED') throw businessRule('BOOKING_NOT_CONFIRMED', 'Payments are recorded against a confirmed booking');
      const tz = await this.timezone(tx, ctx);
      if (dto.receivedOn > today(tz)) throw businessRule('RECEIVED_IN_FUTURE', 'The payment date cannot be in the future');
      const p = await tx.payment.create({
        data: {
          organizationId: ctx.organizationId,
          bookingId,
          amountMinor: BigInt(dto.amountMinor),
          currency: b.currency,
          receivedOn: new Date(`${dto.receivedOn}T00:00:00Z`),
          method: dto.method,
          reference: dto.reference || null,
          note: dto.note || null,
          recordedById: ctx.membershipId,
        },
        include: PAYMENT_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'payment.recorded',
        entityType: 'payment',
        entityId: p.id,
        after: {
          bookingId,
          amountMinor: dto.amountMinor,
          receivedOn: dto.receivedOn,
          method: dto.method,
          reference: dto.reference ?? null,
        },
      });
      return p;
    });
  }

  /** A second person confirms the money arrived: it gets a receipt number and counts towards the plan. */
  confirm(ctx: TenantContext, id: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const p = await this.lockPayment(tx, ctx, id, expectedVersion);
      if (p.status !== 'RECORDED') throw businessRule('PAYMENT_DECIDED', `The payment is already ${p.status.toLowerCase()}`);
      this.assertChecker(ctx, p.recordedById, 'confirm a payment you recorded');
      const b = await tx.booking.findUniqueOrThrow({ where: { id: p.bookingId } });
      const confirmed = await this.confirmedTotal(tx, ctx, p.bookingId);
      if (confirmed + p.amountMinor > b.agreedPriceMinor) {
        throw businessRule('OVERPAYMENT', 'Confirming this payment would take the total paid above the agreed price');
      }
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const last = await tx.payment.aggregate({ where: { organizationId: ctx.organizationId }, _max: { receiptNumber: true } });
      const receiptNumber = (last._max.receiptNumber ?? 0) + 1;
      const after = await tx.payment.update({
        where: { id },
        data: { status: 'CONFIRMED', receiptNumber, decidedById: ctx.membershipId, decidedAt: new Date(), version: { increment: 1 } },
        include: PAYMENT_INCLUDE,
      });
      await this.activity(tx, ctx, p.bookingId, 'PAYMENT_RECEIVED', null, {
        paymentId: id,
        receipt: `RCPT-${receiptNumber}`,
        amountMinor: p.amountMinor.toString(),
        currency: p.currency,
      });
      await this.audit.record(tx, ctx, {
        action: 'payment.confirmed',
        entityType: 'payment',
        entityId: id,
        before: { status: 'RECORDED' },
        after: { status: 'CONFIRMED', receiptNumber },
      });
      await emitEvent(tx, {
        organizationId: ctx.organizationId,
        type: 'payment.confirmed',
        leadId: b.leadId,
        entityType: 'payment',
        entityId: id,
        data: { bookingId: p.bookingId, amountMinor: p.amountMinor.toString(), currency: p.currency },
        actorId: ctx.membershipId,
      });
      await this.syncDeal(tx, ctx, p.bookingId, `Payment RCPT-${receiptNumber} confirmed`);
      return after;
    });
  }

  /** The money did not arrive (a bounced cheque, a wrong reference). */
  rejectPayment(ctx: TenantContext, id: string, reason: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const p = await this.lockPayment(tx, ctx, id, expectedVersion);
      if (p.status !== 'RECORDED') throw businessRule('PAYMENT_DECIDED', `The payment is already ${p.status.toLowerCase()}`);
      this.assertChecker(ctx, p.recordedById, 'reject a payment you recorded');
      const after = await tx.payment.update({
        where: { id },
        data: {
          status: 'REJECTED',
          rejectionReason: reason,
          decidedById: ctx.membershipId,
          decidedAt: new Date(),
          version: { increment: 1 },
        },
        include: PAYMENT_INCLUDE,
      });
      await this.activity(tx, ctx, p.bookingId, 'PAYMENT_BOUNCED', reason, {
        paymentId: id,
        amountMinor: p.amountMinor.toString(),
        currency: p.currency,
      });
      await this.audit.record(tx, ctx, {
        action: 'payment.rejected',
        entityType: 'payment',
        entityId: id,
        before: { status: 'RECORDED' },
        after: { status: 'REJECTED', reason },
      });
      return after;
    });
  }

  listPayments(ctx: TenantContext, q: D.PaymentQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const and: Prisma.PaymentWhereInput[] = [{ organizationId: ctx.organizationId, booking: await this.bookingScope(tx, ctx) }];
      if (q.status) and.push({ status: q.status });
      if (q.awaitingMyDecision) and.push({ status: 'RECORDED', recordedById: { not: ctx.membershipId } });
      const rows = await tx.payment.findMany({
        where: { AND: and },
        include: PAYMENT_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  /** Plans across the bookings in scope, newest first; awaitingMyDecision leaves out plans you sent yourself. */
  listPlans(ctx: TenantContext, q: D.PlanQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const and: Prisma.PaymentPlanWhereInput[] = [{ organizationId: ctx.organizationId, booking: await this.bookingScope(tx, ctx) }];
      if (q.status) and.push({ status: q.status });
      if (q.awaitingMyDecision) and.push({ status: 'PENDING_APPROVAL', submittedById: { not: ctx.membershipId } });
      const rows = await tx.paymentPlan.findMany({
        where: { AND: and },
        include: { ...PLAN_INCLUDE, booking: PAYMENT_INCLUDE.booking },
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  // ─── Refunds ───────────────────────────────────────────────────────────────

  /** After a cancellation: at most what was confirmed as paid, less refunds already asked for. */
  requestRefund(ctx: TenantContext, bookingId: string, dto: D.RefundDto) {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, bookingId);
      if (b.status !== 'CANCELLED') throw businessRule('BOOKING_NOT_CANCELLED', 'Refunds are for cancelled bookings');
      const paid = await this.confirmedTotal(tx, ctx, bookingId);
      const asked = await this.refundTotal(tx, ctx, bookingId);
      const amount = BigInt(dto.amountMinor);
      if (amount > paid - asked) throw businessRule('REFUND_TOO_LARGE', 'The refund is more than the confirmed payments not yet refunded');
      const r = await tx.refund.create({
        data: {
          organizationId: ctx.organizationId,
          bookingId,
          amountMinor: amount,
          currency: b.currency,
          reason: dto.reason,
          requestedById: ctx.membershipId,
        },
        include: REFUND_INC,
      });
      await this.audit.record(tx, ctx, {
        action: 'refund.requested',
        entityType: 'refund',
        entityId: r.id,
        after: { bookingId, amountMinor: dto.amountMinor, reason: dto.reason },
      });
      return r;
    });
  }

  decideRefund(ctx: TenantContext, id: string, approve: boolean, reason: string | undefined, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const r = await this.lockRefund(tx, ctx, id, expectedVersion);
      if (r.status !== 'REQUESTED') throw businessRule('REFUND_DECIDED', `The refund is already ${r.status.toLowerCase()}`);
      this.assertChecker(ctx, r.requestedById, 'decide a refund you requested');
      const after = await tx.refund.update({
        where: { id },
        data: approve
          ? { status: 'APPROVED', decidedById: ctx.membershipId, decidedAt: new Date(), version: { increment: 1 } }
          : {
              status: 'REJECTED',
              rejectionReason: reason!,
              decidedById: ctx.membershipId,
              decidedAt: new Date(),
              version: { increment: 1 },
            },
        include: REFUND_INC,
      });
      if (approve)
        await this.activity(tx, ctx, r.bookingId, 'REFUND_APPROVED', r.reason, {
          refundId: id,
          amountMinor: r.amountMinor.toString(),
          currency: r.currency,
        });
      await this.audit.record(tx, ctx, {
        action: approve ? 'refund.approved' : 'refund.rejected',
        entityType: 'refund',
        entityId: id,
        before: { status: 'REQUESTED' },
        after: { status: approve ? 'APPROVED' : 'REJECTED', ...(reason ? { reason } : {}) },
      });
      return after;
    });
  }

  /** Finance records the transfer that paid an approved refund. */
  paidOut(ctx: TenantContext, id: string, reference: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const r = await this.lockRefund(tx, ctx, id, expectedVersion);
      if (r.status !== 'APPROVED') throw businessRule('REFUND_NOT_APPROVED', 'Only an approved refund can be paid out');
      if (!ctx.permissions.has('payment:approve')) throw forbidden('You cannot record refund payouts');
      const after = await tx.refund.update({
        where: { id },
        data: { status: 'PAID', paidReference: reference, paidAt: new Date(), version: { increment: 1 } },
        include: REFUND_INC,
      });
      await this.activity(tx, ctx, r.bookingId, 'REFUND_PAID', null, {
        refundId: id,
        amountMinor: r.amountMinor.toString(),
        currency: r.currency,
        reference,
      });
      const booking = await tx.booking.findUniqueOrThrow({ where: { id: r.bookingId }, select: { leadId: true } });
      await emitEvent(tx, {
        organizationId: ctx.organizationId,
        type: 'refund.paid',
        leadId: booking.leadId,
        entityType: 'refund',
        entityId: id,
        data: { bookingId: r.bookingId, amountMinor: r.amountMinor.toString(), currency: r.currency },
        actorId: ctx.membershipId,
      });
      await this.audit.record(tx, ctx, {
        action: 'refund.paid',
        entityType: 'refund',
        entityId: id,
        before: { status: 'APPROVED' },
        after: { status: 'PAID', reference },
      });
      return after;
    });
  }

  listRefunds(ctx: TenantContext, q: D.RefundQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const and: Prisma.RefundWhereInput[] = [{ organizationId: ctx.organizationId, booking: await this.bookingScope(tx, ctx) }];
      if (q.status) and.push({ status: q.status });
      const rows = await tx.refund.findMany({
        where: { AND: and },
        include: REFUND_INC,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  // ─── Dues ──────────────────────────────────────────────────────────────────

  /** Overdue installments of approved plans on confirmed bookings in scope, most overdue first. */
  overdue(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const tz = await this.timezone(tx, ctx);
      const now = today(tz);
      const plans = await tx.paymentPlan.findMany({
        where: {
          organizationId: ctx.organizationId,
          status: 'APPROVED',
          booking: { AND: [await this.bookingScope(tx, ctx), { status: 'CONFIRMED' }] },
          installments: { some: { dueDate: { lt: new Date(`${now}T00:00:00Z`) } } },
        },
        include: {
          installments: true,
          booking: {
            select: {
              id: true,
              number: true,
              currency: true,
              project: { select: { name: true } },
              unit: { select: { unitNumber: true } },
              lead: { select: { id: true, contact: { select: { fullName: true, phone: true } } } },
            },
          },
        },
        take: 1000,
      });
      const paid = await tx.payment.groupBy({
        by: ['bookingId'],
        where: { organizationId: ctx.organizationId, status: 'CONFIRMED', bookingId: { in: plans.map((p) => p.bookingId) } },
        _sum: { amountMinor: true },
      });
      const paidBy = new Map(paid.map((p) => [p.bookingId, p._sum.amountMinor ?? 0n]));
      const rows = plans.flatMap((p) => {
        const states = new Map(allocate(p.installments, paidBy.get(p.bookingId) ?? 0n, now).map((a) => [a.id, a]));
        return p.installments
          .filter((i) => states.get(i.id)!.state === 'OVERDUE')
          .map((i) => ({ installment: i, state: states.get(i.id)!, booking: p.booking }));
      });
      return rows.sort((a, b) => a.installment.dueDate.getTime() - b.installment.dueDate.getTime()).slice(0, 500);
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async load(tx: Tx, ctx: TenantContext, bookingId: string) {
    const b = await tx.booking.findFirst({
      where: { AND: [{ id: bookingId }, await this.bookingScope(tx, ctx)] },
      select: { id: true, number: true, status: true, agreedPriceMinor: true, currency: true },
    });
    if (!b) throw notFound('Booking');
    const [plan, payments, refunds, tz] = await Promise.all([
      tx.paymentPlan.findFirst({ where: { organizationId: ctx.organizationId, bookingId }, include: PLAN_INCLUDE }),
      tx.payment.findMany({ where: { organizationId: ctx.organizationId, bookingId }, include: PAYMENT_INCLUDE, orderBy: { id: 'desc' } }),
      tx.refund.findMany({ where: { organizationId: ctx.organizationId, bookingId }, include: REFUND_INC, orderBy: { id: 'desc' } }),
      this.timezone(tx, ctx),
    ]);
    const sum = (rows: { amountMinor: bigint }[]) => rows.reduce((s, r) => s + r.amountMinor, 0n);
    const confirmed = sum(payments.filter((p) => p.status === 'CONFIRMED'));
    const allocation = plan?.status === 'APPROVED' ? allocate(plan.installments, confirmed, today(tz)) : [];
    return {
      booking: b,
      plan,
      allocation: new Map(allocation.map((a) => [a.id, a])),
      payments,
      refunds,
      totals: {
        agreedMinor: b.agreedPriceMinor,
        confirmedMinor: confirmed,
        awaitingConfirmationMinor: sum(payments.filter((p) => p.status === 'RECORDED')),
        outstandingMinor: b.agreedPriceMinor - confirmed,
        overdueMinor: allocation.filter((a) => a.state === 'OVERDUE').reduce((s, a) => s + a.outstandingMinor, 0n),
        refundedMinor: sum(refunds.filter((r) => r.status === 'PAID')),
        refundPendingMinor: sum(refunds.filter((r) => r.status === 'REQUESTED' || r.status === 'APPROVED')),
      },
    };
  }

  private async confirmedTotal(tx: Tx, ctx: TenantContext, bookingId: string) {
    const a = await tx.payment.aggregate({
      where: { organizationId: ctx.organizationId, bookingId, status: 'CONFIRMED' },
      _sum: { amountMinor: true },
    });
    return a._sum.amountMinor ?? 0n;
  }

  private async refundTotal(tx: Tx, ctx: TenantContext, bookingId: string) {
    const a = await tx.refund.aggregate({
      where: { organizationId: ctx.organizationId, bookingId, status: { not: 'REJECTED' } },
      _sum: { amountMinor: true },
    });
    return a._sum.amountMinor ?? 0n;
  }

  /** Moves the lead on (Payment pending, Closed won) when money or the plan changes (F-02). */
  private async syncDeal(tx: Tx, ctx: TenantContext, bookingId: string, note: string) {
    const b = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { leadId: true } });
    await syncDealStage(tx, ctx, this.audit, b.leadId, note);
  }

  private async timezone(tx: Tx, ctx: TenantContext) {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { timezone: true } });
    return org.timezone;
  }

  private assertChecker(ctx: TenantContext, makerId: string, what: string) {
    if (!ctx.permissions.has('payment:approve')) throw forbidden('You cannot approve payments');
    if (makerId === ctx.membershipId) throw forbidden(`Someone else must do this: you cannot ${what}`);
  }

  /** A confirmed payment's receipt, for a booking in the caller's scope. */
  receipt(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => loadReceipt(tx, ctx.organizationId, { id, booking: await this.bookingScope(tx, ctx) }, true));
  }

  private async bookingScope(tx: Tx, ctx: TenantContext): Promise<Prisma.BookingWhereInput> {
    const leads = await leadScopeWhere(tx, ctx);
    // An empty lead filter means every lead; Prisma does not read `lead: {}` inside OR that way.
    if (Object.keys(leads).length === 0) return { organizationId: ctx.organizationId };
    return { organizationId: ctx.organizationId, OR: [{ lead: leads }, { requestedById: ctx.membershipId }] };
  }

  /** Locks the booking row: every money change on one booking runs one at a time. */
  private async lockBooking(tx: Tx, ctx: TenantContext, bookingId: string) {
    const visible = await tx.booking.findFirst({
      where: { AND: [{ id: bookingId }, await this.bookingScope(tx, ctx)] },
      select: { id: true },
    });
    if (!visible) throw notFound('Booking');
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    return tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
  }

  private async lockPlan(tx: Tx, ctx: TenantContext, bookingId: string, expectedVersion?: number) {
    await this.lockBooking(tx, ctx, bookingId);
    const plan = await tx.paymentPlan.findFirst({ where: { organizationId: ctx.organizationId, bookingId } });
    if (!plan) throw businessRule('NO_PLAN', 'The booking has no payment plan yet');
    if (expectedVersion !== undefined && plan.version !== expectedVersion) throw staleVersion();
    return plan;
  }

  private async lockPayment(tx: Tx, ctx: TenantContext, id: string, expectedVersion?: number) {
    const seen = await tx.payment.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!seen) throw notFound('Payment');
    await this.lockBooking(tx, ctx, seen.bookingId).catch(() => {
      throw notFound('Payment');
    });
    const p = await tx.payment.findUniqueOrThrow({ where: { id } });
    if (expectedVersion !== undefined && p.version !== expectedVersion) throw staleVersion();
    return p;
  }

  private async lockRefund(tx: Tx, ctx: TenantContext, id: string, expectedVersion?: number) {
    const seen = await tx.refund.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!seen) throw notFound('Refund');
    await this.lockBooking(tx, ctx, seen.bookingId).catch(() => {
      throw notFound('Refund');
    });
    const r = await tx.refund.findUniqueOrThrow({ where: { id } });
    if (expectedVersion !== undefined && r.version !== expectedVersion) throw staleVersion();
    return r;
  }

  private async activity(
    tx: Tx,
    ctx: TenantContext,
    bookingId: string,
    type: ActivityType,
    body: string | null,
    data: Record<string, unknown>,
  ) {
    const b = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { leadId: true, number: true } });
    await tx.leadActivity.create({
      data: {
        organizationId: ctx.organizationId,
        leadId: b.leadId,
        type,
        actorId: ctx.membershipId,
        body,
        data: { bookingId, number: `BK-${b.number}`, ...data },
      },
    });
  }
}
