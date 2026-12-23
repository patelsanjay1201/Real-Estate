import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { membersWith, notifyMany } from '../social/social-common';
import { emitEvent } from '../workflows/events';
import { computeCommission } from './partner-rules';

/**
 * What happens to partner registrations and commissions when a booking or a lead changes (ADR 0039).
 * Called by the bookings and lead merge services inside their transactions, so a commission exists
 * exactly when its confirmed booking does.
 */

interface ConfirmedBooking {
  id: string;
  number: number;
  leadId: string;
  agreedPriceMinor: bigint;
  currency: string;
  /** When the booking was requested: the partner must have been protected then, however long approval took. */
  createdAt: Date;
}

/** Drafts the partner's commission for a confirmed booking whose customer was protected when it was requested. */
export async function createPartnerCommission(tx: Tx, ctx: TenantContext, audit: AuditService, b: ConfirmedBooking) {
  const org = ctx.organizationId;
  const lead = await tx.lead.findFirstOrThrow({ where: { id: b.leadId, organizationId: org }, select: { contactId: true } });
  const reg = await tx.partnerLeadRegistration.findFirst({
    where: {
      organizationId: org,
      contactId: lead.contactId,
      // EXPIRED counts too: it may have run out between the request and this approval.
      status: { in: ['PROTECTED', 'EXPIRED'] },
      registeredAt: { lte: b.createdAt },
      protectedUntil: { gt: b.createdAt },
    },
    orderBy: { registeredAt: 'asc' },
    include: { partner: { select: { id: true, firmName: true } } },
  });
  if (!reg) return null;
  const computed = computeCommission(reg, b.agreedPriceMinor);
  const c = await tx.partnerCommission.create({
    data: {
      organizationId: org,
      partnerId: reg.partnerId,
      registrationId: reg.id,
      bookingId: b.id,
      basisMinor: b.agreedPriceMinor,
      commissionType: reg.commissionType,
      rateBps: reg.commissionRateBps,
      computedMinor: computed,
      amountMinor: computed,
      currency: b.currency,
    },
  });
  await audit.record(
    tx,
    ctx,
    {
      action: 'partner.commission_created',
      entityType: 'partner_commission',
      entityId: c.id,
      after: { partnerId: reg.partnerId, bookingId: b.id, basisMinor: b.agreedPriceMinor.toString(), amountMinor: computed.toString() },
    },
    'SYSTEM',
  );
  await emitEvent(tx, {
    organizationId: org,
    type: 'partner.commission_created',
    leadId: b.leadId,
    entityType: 'partner_commission',
    entityId: c.id,
    data: { partnerId: reg.partnerId, bookingId: b.id, amountMinor: computed.toString(), currency: b.currency },
    actorId: ctx.membershipId,
  });
  await notifyMany(tx, org, await membersWith(tx, org, 'partner:commission:manage'), {
    kind: 'partner.commission_created',
    title: `Commission to check for ${reg.partner.firmName}`,
    body: `Booking BK-${b.number} is confirmed and its customer came from this partner. Check the amount and send it for approval.`,
    link: '/partners/commissions',
    entityType: 'partner_commission',
    entityId: c.id,
    dedupeKey: `partner-commission:${c.id}:created`,
  });
  return c;
}

/** The booking was cancelled: an unpaid commission is cancelled; a paid one is marked as money to get back. */
export async function cancelPartnerCommission(tx: Tx, ctx: TenantContext, audit: AuditService, bookingId: string) {
  const org = ctx.organizationId;
  // Wait for anyone paying or deciding it right now.
  await tx.$queryRaw`SELECT id FROM partner_commissions WHERE organization_id = ${org}::uuid AND booking_id = ${bookingId}::uuid FOR UPDATE`;
  const c = await tx.partnerCommission.findFirst({
    where: { organizationId: org, bookingId },
    include: { partner: { select: { firmName: true } }, booking: { select: { number: true } } },
  });
  if (!c) return;
  const paid = c.status === 'PAID';
  await tx.partnerCommission.update({
    where: { id: c.id },
    data: { status: paid ? 'PAID' : 'CANCELLED', bookingCancelledAt: new Date(), version: { increment: 1 } },
  });
  await audit.record(
    tx,
    ctx,
    {
      action: paid ? 'partner.commission_to_recover' : 'partner.commission_cancelled',
      entityType: 'partner_commission',
      entityId: c.id,
      before: { status: c.status },
      after: { status: paid ? 'PAID' : 'CANCELLED', bookingId },
    },
    'SYSTEM',
  );
  // A draft nobody acted on just goes; the others were already in someone's hands.
  if (c.status === 'DRAFT') return;
  await notifyMany(tx, org, await membersWith(tx, org, 'partner:commission:manage'), {
    kind: 'partner.commission_cancelled',
    title: paid
      ? `Commission already paid to ${c.partner.firmName} on a cancelled booking`
      : `Commission for ${c.partner.firmName} cancelled`,
    body: paid
      ? `Booking BK-${c.booking.number} was cancelled after the commission was paid. Agree with the partner how it comes back.`
      : `Booking BK-${c.booking.number} was cancelled, so this commission will not be paid.`,
    link: '/partners/commissions',
    entityType: 'partner_commission',
    entityId: c.id,
    dedupeKey: `partner-commission:${c.id}:booking-cancelled`,
  });
}

interface MergeSide {
  id: string;
  contactId: string;
}

/**
 * Partner protection follows the person when their leads are merged. If two partners each protect one of
 * the two records, only a person can say who keeps the credit, so the merge waits until one is released.
 */
export async function movePartnerRegistrations(tx: Tx, ctx: TenantContext, keep: MergeSide, other: MergeSide) {
  const org = ctx.organizationId;
  const now = new Date();
  const moving = await tx.partnerLeadRegistration.findMany({
    where: {
      organizationId: org,
      OR: [
        { leadId: other.id },
        ...(keep.contactId !== other.contactId ? [{ contactId: other.contactId, status: 'PROTECTED' as const }] : []),
      ],
    },
  });
  if (!moving.length) return;
  if (keep.contactId !== other.contactId) {
    const live = moving.find((r) => r.status === 'PROTECTED' && r.protectedUntil! > now);
    const kept = await tx.partnerLeadRegistration.findFirst({
      where: { organizationId: org, contactId: keep.contactId, status: 'PROTECTED' },
    });
    const keptLive = !!kept && kept.protectedUntil! > now;
    if (live && keptLive && kept.partnerId !== live.partnerId) {
      throw businessRule(
        'TWO_PARTNERS',
        'Two channel partners each protect one of these customers. Release one of the protections first, then merge.',
      );
    }
    // The unique index allows one protected row per customer: the one that stopped counting steps aside.
    if (kept && !keptLive) await tx.partnerLeadRegistration.update({ where: { id: kept.id }, data: { status: 'EXPIRED' } });
    for (const r of moving) {
      if (r.status !== 'PROTECTED') continue;
      if (r.protectedUntil! <= now) await tx.partnerLeadRegistration.update({ where: { id: r.id }, data: { status: 'EXPIRED' } });
      // The same partner registered both: the registration on the surviving record stands.
      else if (keptLive) await tx.partnerLeadRegistration.update({ where: { id: r.id }, data: { status: 'DUPLICATE' } });
    }
  }
  await tx.partnerLeadRegistration.updateMany({
    where: { organizationId: org, id: { in: moving.map((r) => r.id) } },
    data: { contactId: keep.contactId },
  });
  await tx.partnerLeadRegistration.updateMany({ where: { organizationId: org, leadId: other.id }, data: { leadId: keep.id } });
}
