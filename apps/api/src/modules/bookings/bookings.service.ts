import { Injectable } from '@nestjs/common';
import { Prisma, type ActivityType } from '@reos/db';
import { businessRule, conflict, forbidden, notFound, staleVersion } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { UnitsService } from '../inventory/units.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { PipelineService } from '../leads/pipeline.service';
import { cancelOnboarding, startOnboarding } from '../onboarding/onboarding-lifecycle';
import { cancelLeadTasks } from '../tasks/follow-ups';
import * as D from './bookings.dto';
import { today } from '../payments/allocate';
import { setSystemStage, syncDealStage } from './deal-stage';
import { cancelPartnerCommission, createPartnerCommission } from '../partners/partner-lifecycle';
import { emitEvent } from '../workflows/events';

export const BOOKING_INCLUDE = {
  lead: { select: { id: true, ownerId: true, contact: { select: { fullName: true, phone: true } } } },
  unit: {
    select: {
      id: true,
      unitNumber: true,
      floor: true,
      status: true,
      tower: { select: { name: true } },
      unitType: { select: { name: true } },
    },
  },
  project: { select: { id: true, name: true } },
  requestedBy: { select: { id: true, user: { select: { fullName: true } } } },
  decidedBy: { select: { id: true, user: { select: { fullName: true } } } },
  agreementSentBy: { select: { id: true, user: { select: { fullName: true } } } },
  agreementSignedBy: { select: { id: true, user: { select: { fullName: true } } } },
  agreementConfirmedBy: { select: { id: true, user: { select: { fullName: true } } } },
} satisfies Prisma.BookingInclude;
export type BookingRow = Prisma.BookingGetPayload<{ include: typeof BOOKING_INCLUDE }>;

const ACTIVE = ['PENDING_APPROVAL', 'CONFIRMED'] as const;

/**
 * Bookings (Milestone 4.2). A booking reserves one unit for one lead at an agreed price and needs a
 * second person's approval; so does cancelling a confirmed booking. Every step locks the unit row,
 * and a partial unique index allows one pending or confirmed booking per unit, so two people can
 * never book the same unit. The lead moves through the booking stages, which nobody can enter by hand.
 */
@Injectable()
export class BookingsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly units: UnitsService,
    private readonly pipeline: PipelineService,
  ) {}

  list(ctx: TenantContext, q: D.BookingQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const and: Prisma.BookingWhereInput[] = [await this.scope(tx, ctx)];
      if (q.status) and.push({ status: q.status });
      if (q.projectId) and.push({ projectId: q.projectId });
      if (q.awaitingMyDecision) {
        and.push({
          OR: [
            { status: 'PENDING_APPROVAL', requestedById: { not: ctx.membershipId } },
            {
              status: 'CONFIRMED',
              cancelRequestedAt: { not: null },
              cancelDecidedAt: null,
              cancelRequestedById: { not: ctx.membershipId },
            },
            // A recorded agreement signing waiting for a second person.
            {
              status: 'CONFIRMED',
              agreementSignedAt: { not: null },
              agreementConfirmedAt: null,
              agreementSignedById: { not: ctx.membershipId },
            },
          ],
        });
      }
      const rows = await tx.booking.findMany({
        where: { AND: and },
        include: BOOKING_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  forLead(ctx: TenantContext, leadId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.visibleLead(tx, ctx, leadId);
      return tx.booking.findMany({
        where: { organizationId: ctx.organizationId, leadId },
        include: BOOKING_INCLUDE,
        orderBy: { id: 'desc' },
        take: 100,
      });
    });
  }

  /** Requests a booking. The unit must be available, or held by you; it becomes RESERVED until a decision. */
  async request(ctx: TenantContext, leadId: string, dto: D.RequestBookingDto): Promise<BookingRow> {
    const agreed = BigInt(dto.agreedPriceMinor);
    try {
      return await this.db.tenant(ctx, async (tx) => {
        const lead = await this.lockLead(tx, ctx, leadId);
        if (lead.stage.category !== 'OPEN') throw businessRule('LEAD_CLOSED', 'The lead is closed; reopen it before booking');
        if (lead.mergedIntoId) throw businessRule('LEAD_MERGED', 'This lead was merged into another; book from that lead');
        await this.units.expireHolds(tx, ctx, [dto.unitId]);
        const unit = await this.lockUnit(tx, ctx, dto.unitId, 'business');
        if (unit.status === 'HELD') {
          const hold = await tx.unitHold.findFirst({ where: { organizationId: ctx.organizationId, unitId: unit.id, status: 'ACTIVE' } });
          if (!hold || hold.heldById !== ctx.userId) throw conflict('UNIT_HELD', 'Someone else is holding this unit');
        } else if (unit.status !== 'AVAILABLE') {
          throw conflict('UNIT_NOT_AVAILABLE', `The unit is ${unit.status.toLowerCase()}, not available`);
        }
        if (unit.listPriceMinor === null)
          throw businessRule('NO_APPROVED_PRICE', 'The unit has no approved price yet; approve a price list first');
        if (agreed > unit.listPriceMinor)
          throw businessRule('ABOVE_LIST_PRICE', 'The agreed price cannot be above the approved list price');

        const hold = await tx.unitHold.findFirst({ where: { organizationId: ctx.organizationId, unitId: unit.id, status: 'ACTIVE' } });
        if (hold) await tx.unitHold.update({ where: { id: hold.id }, data: { status: 'CONVERTED', releasedAt: new Date() } });
        await tx.unit.update({ where: { id: unit.id }, data: { status: 'RESERVED', version: { increment: 1 } } });

        const org = await this.lockOrganization(tx, ctx);
        const last = await tx.booking.aggregate({ where: { organizationId: ctx.organizationId }, _max: { number: true } });
        const stages = await this.pipeline.stages(tx, ctx);
        const current = stages.find((s) => s.id === lead.stageId)!;
        const booking = await tx.booking.create({
          data: {
            organizationId: ctx.organizationId,
            number: (last._max.number ?? 0) + 1,
            leadId,
            unitId: unit.id,
            projectId: unit.projectId,
            listPriceMinor: unit.listPriceMinor,
            agreedPriceMinor: agreed,
            currency: org.currency,
            notes: dto.notes ?? null,
            previousStageKey: current.systemControlled ? null : current.key,
            holdId: hold?.id ?? null,
            requestedById: ctx.membershipId,
          },
          include: BOOKING_INCLUDE,
        });
        await this.activity(tx, ctx, leadId, 'BOOKING_REQUESTED', dto.notes ?? null, booking);
        await this.audit.record(tx, ctx, {
          action: 'booking.requested',
          entityType: 'booking',
          entityId: booking.id,
          after: {
            number: booking.number,
            leadId,
            unitId: unit.id,
            listPriceMinor: unit.listPriceMinor.toString(),
            agreedPriceMinor: agreed.toString(),
            holdId: hold?.id ?? null,
          },
        });
        if (!current.systemControlled) await this.setStage(tx, ctx, leadId, 'booking_initiated', `Booking BK-${booking.number} requested`);
        return booking;
      });
    } catch (e) {
      // The partial unique index: someone else's booking of this unit committed first.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
        throw conflict('UNIT_NOT_AVAILABLE', 'The unit has just been booked by someone else');
      throw e;
    }
  }

  /** A second person approves: the unit is BOOKED and the lead moves to Booked. */
  approve(ctx: TenantContext, id: string, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      if (b.status !== 'PENDING_APPROVAL') throw businessRule('BOOKING_NOT_PENDING', `The booking is ${label(b.status)}`);
      this.assertChecker(ctx, b.requestedById, 'booking');
      await tx.unit.update({ where: { id: b.unitId }, data: { status: 'BOOKED', version: { increment: 1 } } });
      const now = new Date();
      const after = await tx.booking.update({
        where: { id },
        data: { status: 'CONFIRMED', decidedById: ctx.membershipId, decidedAt: now, version: { increment: 1 } },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'BOOKING_APPROVED', null, after);
      await startOnboarding(tx, ctx, this.audit, after, now);
      await createPartnerCommission(tx, ctx, this.audit, after);
      await this.audit.record(tx, ctx, {
        action: 'booking.approved',
        entityType: 'booking',
        entityId: id,
        before: { status: b.status },
        after: { status: 'CONFIRMED' },
      });
      await this.settleStage(tx, ctx, b.leadId, b.previousStageKey, `Booking BK-${b.number} approved`);
      await emitEvent(tx, {
        organizationId: ctx.organizationId,
        type: 'booking.confirmed',
        leadId: b.leadId,
        entityType: 'booking',
        entityId: id,
        data: { projectId: b.projectId, unitId: b.unitId, agreedPriceMinor: b.agreedPriceMinor.toString(), currency: b.currency },
        actorId: ctx.membershipId,
      });
      return after;
    });
  }

  reject(ctx: TenantContext, id: string, dto: D.ReasonDto, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      if (b.status !== 'PENDING_APPROVAL') throw businessRule('BOOKING_NOT_PENDING', `The booking is ${label(b.status)}`);
      this.assertChecker(ctx, b.requestedById, 'booking');
      await this.freeUnit(tx, b.unitId);
      const after = await tx.booking.update({
        where: { id },
        data: {
          status: 'REJECTED',
          rejectionReason: dto.reason,
          decidedById: ctx.membershipId,
          decidedAt: new Date(),
          version: { increment: 1 },
        },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'BOOKING_REJECTED', dto.reason, after);
      await this.audit.record(tx, ctx, { action: 'booking.rejected', entityType: 'booking', entityId: id, after: { reason: dto.reason } });
      await this.settleStage(tx, ctx, b.leadId, b.previousStageKey, `Booking BK-${b.number} rejected`);
      return after;
    });
  }

  /** The requester takes back a booking nobody has decided yet. */
  withdraw(ctx: TenantContext, id: string, dto: D.ReasonDto, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      if (b.status !== 'PENDING_APPROVAL') throw businessRule('BOOKING_NOT_PENDING', `The booking is ${label(b.status)}`);
      if (b.requestedById !== ctx.membershipId) throw forbidden('Only the person who requested the booking can withdraw it');
      await this.freeUnit(tx, b.unitId);
      const after = await tx.booking.update({
        where: { id },
        data: { status: 'WITHDRAWN', cancelReason: dto.reason, version: { increment: 1 } },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'BOOKING_WITHDRAWN', dto.reason, after);
      await this.audit.record(tx, ctx, { action: 'booking.withdrawn', entityType: 'booking', entityId: id, after: { reason: dto.reason } });
      await this.settleStage(tx, ctx, b.leadId, b.previousStageKey, `Booking BK-${b.number} withdrawn`);
      return after;
    });
  }

  /** Asks to cancel a confirmed booking. Nothing changes until someone else approves the cancellation. */
  requestCancellation(ctx: TenantContext, id: string, dto: D.ReasonDto, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      if (b.status !== 'CONFIRMED')
        throw businessRule('BOOKING_NOT_CONFIRMED', 'Only a confirmed booking can be cancelled; withdraw or reject a pending one');
      if (b.cancelRequestedAt && !b.cancelDecidedAt)
        throw businessRule('CANCELLATION_PENDING', 'A cancellation is already waiting for a decision');
      const after = await tx.booking.update({
        where: { id },
        data: {
          cancelRequestedById: ctx.membershipId,
          cancelRequestedAt: new Date(),
          cancelReason: dto.reason,
          cancelDecidedById: null,
          cancelDecidedAt: null,
          cancelRejectionReason: null,
          version: { increment: 1 },
        },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'BOOKING_CANCELLATION_REQUESTED', dto.reason, after);
      await this.audit.record(tx, ctx, {
        action: 'booking.cancellation_requested',
        entityType: 'booking',
        entityId: id,
        after: { reason: dto.reason },
      });
      return after;
    });
  }

  /**
   * A second person approves the cancellation: the unit is available again. If the lead has no other
   * pending or confirmed booking, it closes as Cancelled and its open tasks and visits are cancelled.
   * Refunds are recorded with payments (Milestone 4.5).
   */
  approveCancellation(ctx: TenantContext, id: string, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      this.assertCancellationPending(b);
      this.assertChecker(ctx, b.cancelRequestedById!, 'cancellation');
      await this.freeUnit(tx, b.unitId);
      const after = await tx.booking.update({
        where: { id },
        data: { status: 'CANCELLED', cancelDecidedById: ctx.membershipId, cancelDecidedAt: new Date(), version: { increment: 1 } },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'BOOKING_CANCELLED', b.cancelReason, after);
      await cancelOnboarding(tx, ctx, this.audit, id);
      await cancelPartnerCommission(tx, ctx, this.audit, id);
      await emitEvent(tx, {
        organizationId: ctx.organizationId,
        type: 'booking.cancelled',
        leadId: b.leadId,
        entityType: 'booking',
        entityId: id,
        data: { projectId: b.projectId, unitId: b.unitId, agreedPriceMinor: b.agreedPriceMinor.toString(), currency: b.currency },
        actorId: ctx.membershipId,
      });
      await this.audit.record(tx, ctx, {
        action: 'booking.cancelled',
        entityType: 'booking',
        entityId: id,
        before: { status: 'CONFIRMED' },
        after: { status: 'CANCELLED', reason: b.cancelReason, requestedById: b.cancelRequestedById },
      });
      const others = await tx.booking.count({
        where: { organizationId: ctx.organizationId, leadId: b.leadId, status: { in: [...ACTIVE] }, id: { not: id } },
      });
      if (!others) {
        const reason = `Booking BK-${b.number} cancelled: ${b.cancelReason}`;
        await this.setStage(tx, ctx, b.leadId, 'cancelled', reason, reason);
        await cancelLeadTasks(tx, ctx, b.leadId, 'Booking cancelled');
      }
      return after;
    });
  }

  // ─── Agreement for sale (F-02) ─────────────────────────────────────────────

  /** The agreement for sale went to the customer: the lead moves to Agreement pending. */
  agreementSent(ctx: TenantContext, id: string, dto: D.AgreementSentDto, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      this.assertAgreementOpen(b);
      if (b.agreementSentAt) throw businessRule('AGREEMENT_ALREADY_SENT', 'The agreement is already marked as sent');
      const after = await tx.booking.update({
        where: { id },
        data: { agreementSentAt: new Date(), agreementSentById: ctx.membershipId, version: { increment: 1 } },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'AGREEMENT_SENT', dto.note || null, after);
      await this.audit.record(tx, ctx, {
        action: 'booking.agreement_sent',
        entityType: 'booking',
        entityId: id,
        after: { note: dto.note ?? null },
      });
      await syncDealStage(tx, ctx, this.audit, b.leadId, `Agreement for BK-${b.number} sent to the customer`);
      return after;
    });
  }

  /** Records the signing. It counts only once someone else with approval rights confirms it. */
  agreementSigned(ctx: TenantContext, id: string, dto: D.AgreementSignedDto, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      this.assertAgreementOpen(b);
      if (!b.agreementSentAt) throw businessRule('AGREEMENT_NOT_SENT', 'Mark the agreement as sent to the customer first');
      if (b.agreementSignedAt)
        throw businessRule('AGREEMENT_SIGNING_RECORDED', 'The signing is already recorded and waiting for confirmation');
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { timezone: true } });
      if (dto.signedOn > today(org.timezone)) throw businessRule('SIGNED_IN_FUTURE', 'The signing date cannot be in the future');
      if (b.decidedAt && dto.signedOn < today(org.timezone, b.decidedAt))
        throw businessRule('SIGNED_BEFORE_BOOKING', 'The signing date is before the booking was confirmed');
      const after = await tx.booking.update({
        where: { id },
        data: {
          agreementSignedOn: new Date(`${dto.signedOn}T00:00:00Z`),
          agreementRegistrationRef: dto.registrationRef || null,
          agreementSignedById: ctx.membershipId,
          agreementSignedAt: new Date(),
          agreementReturnReason: null,
          version: { increment: 1 },
        },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'AGREEMENT_SIGNED', null, after, {
        signedOn: dto.signedOn,
        registrationRef: dto.registrationRef ?? null,
      });
      await this.audit.record(tx, ctx, {
        action: 'booking.agreement_signed',
        entityType: 'booking',
        entityId: id,
        after: { signedOn: dto.signedOn, registrationRef: dto.registrationRef ?? null },
      });
      return after;
    });
  }

  /** A second person confirms the signed agreement: the lead moves to Agreement completed, then on by payments. */
  agreementConfirm(ctx: TenantContext, id: string, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      this.assertAgreementOpen(b);
      if (!b.agreementSignedAt || !b.agreementSignedById)
        throw businessRule('AGREEMENT_NOT_SIGNED', 'No signing is waiting for confirmation');
      if (b.agreementSignedById === ctx.membershipId)
        throw forbidden('Someone other than the person who recorded the signing must confirm it');
      const after = await tx.booking.update({
        where: { id },
        data: { agreementConfirmedById: ctx.membershipId, agreementConfirmedAt: new Date(), version: { increment: 1 } },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'AGREEMENT_CONFIRMED', null, after);
      await this.audit.record(tx, ctx, {
        action: 'booking.agreement_confirmed',
        entityType: 'booking',
        entityId: id,
        before: { signedById: b.agreementSignedById },
        after: { confirmed: true },
      });
      await syncDealStage(tx, ctx, this.audit, b.leadId, `Agreement for BK-${b.number} signed`);
      return after;
    });
  }

  /** The checker sends a recorded signing back (wrong date, unsigned page): the agreement is sent but not signed again. */
  agreementReturn(ctx: TenantContext, id: string, dto: D.ReasonDto, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      this.assertAgreementOpen(b);
      if (!b.agreementSignedAt || !b.agreementSignedById)
        throw businessRule('AGREEMENT_NOT_SIGNED', 'No signing is waiting for confirmation');
      if (b.agreementSignedById === ctx.membershipId) throw forbidden('Someone other than the person who recorded the signing must decide');
      const after = await tx.booking.update({
        where: { id },
        data: {
          agreementSignedOn: null,
          agreementRegistrationRef: null,
          agreementSignedById: null,
          agreementSignedAt: null,
          agreementReturnReason: dto.reason,
          version: { increment: 1 },
        },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'AGREEMENT_RETURNED', dto.reason, after);
      await this.audit.record(tx, ctx, {
        action: 'booking.agreement_returned',
        entityType: 'booking',
        entityId: id,
        before: { signedOn: b.agreementSignedOn?.toISOString().slice(0, 10) ?? null, registrationRef: b.agreementRegistrationRef },
        after: { reason: dto.reason },
      });
      return after;
    });
  }

  private assertAgreementOpen(b: { status: string; agreementConfirmedAt: Date | null }) {
    if (b.status !== 'CONFIRMED') throw businessRule('BOOKING_NOT_CONFIRMED', 'The agreement follows a confirmed booking');
    if (b.agreementConfirmedAt) throw businessRule('AGREEMENT_CONFIRMED', 'The signed agreement is already confirmed');
  }

  rejectCancellation(ctx: TenantContext, id: string, dto: D.ReasonDto, expectedVersion?: number): Promise<BookingRow> {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockBooking(tx, ctx, id, expectedVersion);
      this.assertCancellationPending(b);
      this.assertChecker(ctx, b.cancelRequestedById!, 'cancellation');
      const after = await tx.booking.update({
        where: { id },
        data: {
          cancelDecidedById: ctx.membershipId,
          cancelDecidedAt: new Date(),
          cancelRejectionReason: dto.reason,
          version: { increment: 1 },
        },
        include: BOOKING_INCLUDE,
      });
      await this.activity(tx, ctx, b.leadId, 'BOOKING_CANCELLATION_REJECTED', dto.reason, after);
      await this.audit.record(tx, ctx, {
        action: 'booking.cancellation_rejected',
        entityType: 'booking',
        entityId: id,
        after: { reason: dto.reason },
      });
      return after;
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async scope(tx: Tx, ctx: TenantContext): Promise<Prisma.BookingWhereInput> {
    const leads = await leadScopeWhere(tx, ctx);
    // An empty lead filter means every lead; Prisma does not read `lead: {}` that way, so say it plainly.
    if (Object.keys(leads).length === 0) return { organizationId: ctx.organizationId };
    return { organizationId: ctx.organizationId, OR: [{ lead: leads }, { requestedById: ctx.membershipId }] };
  }

  private async visible(tx: Tx, ctx: TenantContext, id: string): Promise<BookingRow> {
    const b = await tx.booking.findFirst({ where: { AND: [{ id }, await this.scope(tx, ctx)] }, include: BOOKING_INCLUDE });
    if (!b) throw notFound('Booking');
    return b;
  }

  private async visibleLead(tx: Tx, ctx: TenantContext, leadId: string) {
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
      include: { stage: true },
    });
    if (!lead) throw notFound('Lead');
    return lead;
  }

  private async lockLead(tx: Tx, ctx: TenantContext, leadId: string) {
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${leadId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    return this.visibleLead(tx, ctx, leadId);
  }

  /** Locks the unit row; an unknown unit is a business error when booking, a 404 elsewhere. */
  private async lockUnit(tx: Tx, ctx: TenantContext, unitId: string, missing: 'business' | 'notFound') {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM units WHERE id = ${unitId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    if (!rows.length) throw missing === 'business' ? businessRule('UNKNOWN_UNIT', 'The unit does not exist') : notFound('Unit');
    return tx.unit.findUniqueOrThrow({ where: { id: unitId } });
  }

  private async lockOrganization(tx: Tx, ctx: TenantContext) {
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${ctx.organizationId}::uuid FOR UPDATE`;
    return tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { currency: true } });
  }

  /** Locks the lead, then the unit, then the booking (always in that order, so two decisions cannot deadlock). */
  private async lockBooking(tx: Tx, ctx: TenantContext, id: string, expectedVersion?: number) {
    const seen = await this.visible(tx, ctx, id);
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${seen.leadId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    await this.lockUnit(tx, ctx, seen.unitId, 'notFound');
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const b = await tx.booking.findUniqueOrThrow({ where: { id } });
    if (expectedVersion !== undefined && b.version !== expectedVersion) throw staleVersion();
    return b;
  }

  private assertChecker(ctx: TenantContext, makerId: string, what: 'booking' | 'cancellation') {
    if (!ctx.permissions.has('booking:approve')) throw forbidden('You cannot approve or reject bookings');
    if (makerId === ctx.membershipId) {
      throw forbidden(`A ${what} must be decided by someone other than the person who requested it`);
    }
  }

  private assertCancellationPending(b: { status: string; cancelRequestedAt: Date | null; cancelDecidedAt: Date | null }) {
    if (b.status !== 'CONFIRMED' || !b.cancelRequestedAt || b.cancelDecidedAt) {
      throw businessRule('NO_CANCELLATION_PENDING', 'There is no cancellation waiting for a decision on this booking');
    }
  }

  private async freeUnit(tx: Tx, unitId: string) {
    await tx.unit.update({ where: { id: unitId }, data: { status: 'AVAILABLE', version: { increment: 1 } } });
  }

  private activity(
    tx: Tx,
    ctx: TenantContext,
    leadId: string,
    type: ActivityType,
    body: string | null,
    b: BookingRow,
    extra: Record<string, unknown> = {},
  ) {
    return tx.leadActivity.create({
      data: {
        organizationId: ctx.organizationId,
        leadId,
        type,
        actorId: ctx.membershipId,
        body,
        data: {
          bookingId: b.id,
          number: `BK-${b.number}`,
          unit: b.unit.unitNumber,
          project: b.project.name,
          agreedPriceMinor: b.agreedPriceMinor.toString(),
          currency: b.currency,
          ...extra,
        },
      },
    });
  }

  /**
   * After a decision: Booked if the lead has a confirmed booking, still Booking initiated if another
   * waits, otherwise back to the stage it was in before booking (when that stage still exists).
   */
  private async settleStage(tx: Tx, ctx: TenantContext, leadId: string, previousKey: string | null, note: string) {
    const lead = await tx.lead.findFirstOrThrow({ where: { id: leadId, organizationId: ctx.organizationId }, include: { stage: true } });
    if (lead.stage.category !== 'OPEN' || !['booking_initiated', 'booked'].includes(lead.stage.key)) return;
    const active = await tx.booking.findMany({
      where: { organizationId: ctx.organizationId, leadId, status: { in: [...ACTIVE] } },
      select: { status: true },
    });
    if (active.some((a) => a.status === 'CONFIRMED')) return this.setStage(tx, ctx, leadId, 'booked', note);
    if (active.length) return this.setStage(tx, ctx, leadId, 'booking_initiated', note);
    const back = previousKey ?? 'negotiation';
    return this.setStage(tx, ctx, leadId, back, note);
  }

  /** Moves a lead into a stage this module controls (no manual transition rules apply), with timeline and audit. */
  private async setStage(tx: Tx, ctx: TenantContext, leadId: string, key: string, note: string, lostReason?: string) {
    await setSystemStage(tx, ctx, this.audit, leadId, key, note, lostReason);
  }
}

function label(s: string) {
  return (
    {
      PENDING_APPROVAL: 'waiting for approval',
      CONFIRMED: 'confirmed',
      REJECTED: 'rejected',
      WITHDRAWN: 'withdrawn',
      CANCELLED: 'cancelled',
    }[s] ?? s
  );
}
