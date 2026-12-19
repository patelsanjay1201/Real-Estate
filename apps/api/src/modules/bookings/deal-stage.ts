import type { TenantContext } from '../../common/tenant-context';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { allocate, today } from '../payments/allocate';
import { emitEvent } from '../workflows/events';

/**
 * The stages after Booked (fix list F-02, review G-20 and G-50). Nobody moves a lead into them by
 * hand; they follow the deal's records. Rules (ADR 0028):
 *
 *   Booked              a confirmed booking, agreement not yet sent
 *   Agreement pending   the agreement for sale was sent to the customer
 *   Agreement completed signing recorded by one person and confirmed by another, but no approved payment plan yet
 *   Payment pending     signed, approved plan, and an installment due today or earlier is not fully paid
 *   Closed won          signed, approved plan, and every installment due so far is paid
 *
 * With two confirmed bookings on one lead the least advanced one decides. Once Closed won the lead
 * stays won (later installments are followed on the Payments page); only a cancellation moves it.
 */
export const DEAL_STAGES = ['booked', 'agreement_pending', 'agreement_completed', 'payment_pending', 'closed_won'] as const;
export type DealStage = (typeof DEAL_STAGES)[number];

export interface DealFacts {
  agreementSent: boolean;
  agreementConfirmed: boolean;
  plan: { approved: boolean; installments: { id: string; dueDate: Date; position: number; amountMinor: bigint }[] } | null;
  confirmedMinor: bigint;
}

/** The stage one confirmed booking has reached. Pure, so the rules are unit tested on their own. */
export function dealStageFor(f: DealFacts, todayYmd: string): DealStage {
  if (!f.agreementSent) return 'booked';
  if (!f.agreementConfirmed) return 'agreement_pending';
  if (!f.plan?.approved) return 'agreement_completed';
  const allocation = allocate(f.plan.installments, f.confirmedMinor, todayYmd);
  const due = new Map(f.plan.installments.map((i) => [i.id, i.dueDate.toISOString().slice(0, 10)]));
  const unpaidDue = allocation.some((a) => a.outstandingMinor > 0n && due.get(a.id)! <= todayYmd);
  return unpaidDue ? 'payment_pending' : 'closed_won';
}

/** Moves a lead into a stage the system controls (no manual transition rules apply), with timeline, audit and event. */
export async function setSystemStage(
  tx: Tx,
  ctx: TenantContext,
  audit: AuditService,
  leadId: string,
  key: string,
  note: string,
  lostReason?: string,
) {
  const stages = await tx.pipelineStage.findMany({ where: { organizationId: ctx.organizationId } });
  const lead = await tx.lead.findFirstOrThrow({ where: { id: leadId, organizationId: ctx.organizationId } });
  const from = stages.find((s) => s.id === lead.stageId)!;
  const to = stages.find((s) => s.key === key && s.active);
  if (!to || to.id === from.id) return false;
  const closing = to.category !== 'OPEN';
  await tx.lead.update({
    where: { id: leadId },
    data: {
      stageId: to.id,
      stageChangedAt: new Date(),
      closedAt: closing ? new Date() : null,
      lostReason: to.category === 'LOST' ? (lostReason ?? note) : null,
      version: { increment: 1 },
    },
  });
  await tx.leadActivity.create({
    data: {
      organizationId: ctx.organizationId,
      leadId,
      type: 'STAGE_CHANGED',
      actorId: ctx.membershipId,
      body: note,
      data: { from: from.key, to: to.key, fromName: from.name, toName: to.name, lostReason: lostReason ?? null, byBooking: true },
    },
  });
  await audit.record(tx, ctx, {
    action: 'lead.stage_changed',
    entityType: 'lead',
    entityId: leadId,
    before: { stage: from.key },
    after: { stage: to.key, byBooking: true },
  });
  await emitEvent(tx, {
    organizationId: ctx.organizationId,
    type: 'lead.stage_changed',
    leadId,
    entityType: 'lead',
    entityId: leadId,
    data: { from: from.key, to: to.key },
    actorId: ctx.membershipId,
  });
  return true;
}

/**
 * Puts the lead in the stage its confirmed bookings have reached. Called in the same transaction as
 * every change that can move a deal on: agreement sent, signing confirmed or returned, payment plan
 * approved, payment confirmed or bounced. Leaves leads outside the deal stages alone.
 */
export async function syncDealStage(tx: Tx, ctx: TenantContext, audit: AuditService, leadId: string, note: string) {
  const lead = await tx.lead.findFirstOrThrow({ where: { id: leadId, organizationId: ctx.organizationId }, include: { stage: true } });
  if (lead.stage.category !== 'OPEN' || !(DEAL_STAGES as readonly string[]).includes(lead.stage.key)) return;
  const bookings = await tx.booking.findMany({
    where: { organizationId: ctx.organizationId, leadId, status: 'CONFIRMED' },
    include: { paymentPlan: { include: { installments: true } } },
  });
  if (!bookings.length) return;
  const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { timezone: true } });
  const now = today(org.timezone);
  let least: DealStage = 'closed_won';
  for (const b of bookings) {
    const paid = await tx.payment.aggregate({
      where: { organizationId: ctx.organizationId, bookingId: b.id, status: 'CONFIRMED' },
      _sum: { amountMinor: true },
    });
    const stage = dealStageFor(
      {
        agreementSent: !!b.agreementSentAt,
        agreementConfirmed: !!b.agreementConfirmedAt,
        plan: b.paymentPlan ? { approved: b.paymentPlan.status === 'APPROVED', installments: b.paymentPlan.installments } : null,
        confirmedMinor: paid._sum.amountMinor ?? 0n,
      },
      now,
    );
    if (DEAL_STAGES.indexOf(stage) < DEAL_STAGES.indexOf(least)) least = stage;
  }
  // Agreement completed is recorded on the way to Payment pending or Closed won, so the timeline shows the signing.
  if (DEAL_STAGES.indexOf(least) > DEAL_STAGES.indexOf('agreement_completed') && DEAL_STAGES.indexOf(lead.stage.key as DealStage) < 2) {
    await setSystemStage(tx, ctx, audit, leadId, 'agreement_completed', note);
  }
  await setSystemStage(tx, ctx, audit, leadId, least, note);
}
