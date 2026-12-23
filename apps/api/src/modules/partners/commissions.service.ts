import { Injectable } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { businessRule, forbidden, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { membersWith, notifyMany } from '../social/social-common';
import type * as D from './partners.dto';

const person = { select: { id: true, user: { select: { fullName: true } } } } as const;
export const COMMISSION_INC = {
  partner: { select: { id: true, firmName: true } },
  booking: {
    select: {
      id: true,
      number: true,
      leadId: true,
      lead: { select: { contact: { select: { fullName: true } } } },
      project: { select: { name: true } },
      unit: { select: { unitNumber: true } },
    },
  },
  submittedBy: person,
  decidedBy: person,
  paidBy: person,
} satisfies Prisma.PartnerCommissionInclude;
export type CommissionRow = Prisma.PartnerCommissionGetPayload<{ include: typeof COMMISSION_INC }>;

const LABEL = {
  DRAFT: 'a draft',
  PENDING_APPROVAL: 'waiting for approval',
  APPROVED: 'approved',
  PAID: 'paid',
  CANCELLED: 'cancelled',
} as const;

/**
 * Partner commissions (ADR 0039): drafted by the booking, sent by one person, approved by another, then
 * marked paid with the bank reference. The app keeps the record; it never moves money.
 */
@Injectable()
export class CommissionsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext, q: D.CommissionQuery): Promise<CommissionRow[]> {
    return this.db.tenant(ctx, async (tx) =>
      tx.partnerCommission.findMany({
        where: {
          AND: [
            await this.scope(tx, ctx),
            {
              ...(q.status ? { status: q.status } : {}),
              ...(q.partnerId ? { partnerId: q.partnerId } : {}),
            },
            q.awaitingMyDecision ? { status: 'PENDING_APPROVAL', submittedById: { not: ctx.membershipId } } : {},
            q.toRecover ? { status: 'PAID', bookingCancelledAt: { not: null } } : {},
          ],
        },
        include: COMMISSION_INC,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
    );
  }

  submit(ctx: TenantContext, id: string, dto: D.SubmitCommissionDto, expectedVersion?: number) {
    return this.change(ctx, id, expectedVersion, 'DRAFT', async (tx, c) => {
      const amount = dto.amountMinor === undefined ? c.computedMinor : BigInt(dto.amountMinor);
      if (amount !== c.computedMinor && !dto.adjustReason)
        throw businessRule('ADJUST_REASON_REQUIRED', 'Say why the amount differs from the computed one');
      if (amount > c.basisMinor) throw businessRule('COMMISSION_TOO_LARGE', 'The commission is more than the agreed price');
      if (amount <= 0n) throw businessRule('COMMISSION_ZERO', 'The computed commission is zero; enter the amount and say why');
      const after = await tx.partnerCommission.update({
        where: { id },
        data: {
          status: 'PENDING_APPROVAL',
          amountMinor: amount,
          adjustReason: amount === c.computedMinor ? null : dto.adjustReason,
          submittedById: ctx.membershipId,
          submittedAt: new Date(),
          decidedById: null,
          decidedAt: null,
          version: { increment: 1 },
        },
        include: COMMISSION_INC,
      });
      await this.record(tx, ctx, 'partner.commission_submitted', c, after, { adjustReason: after.adjustReason });
      const approvers = (await membersWith(tx, ctx.organizationId, 'partner:commission:approve')).filter((m) => m !== ctx.membershipId);
      await this.tell(tx, after, approvers, 'waiting', `Commission for ${after.partner.firmName} waits for approval`);
      return after;
    });
  }

  approve(ctx: TenantContext, id: string, expectedVersion?: number) {
    return this.change(ctx, id, expectedVersion, 'PENDING_APPROVAL', async (tx, c) => {
      this.assertChecker(ctx, c.submittedById);
      const after = await tx.partnerCommission.update({
        where: { id },
        data: { status: 'APPROVED', decidedById: ctx.membershipId, decidedAt: new Date(), returnReason: null, version: { increment: 1 } },
        include: COMMISSION_INC,
      });
      await this.record(tx, ctx, 'partner.commission_approved', c, after);
      await this.tell(tx, after, [c.submittedById], 'approved', `Commission for ${after.partner.firmName} is approved and can be paid`);
      return after;
    });
  }

  /** Sends it back to draft with a reason, to be corrected and sent again. */
  sendBack(ctx: TenantContext, id: string, reason: string, expectedVersion?: number) {
    return this.change(ctx, id, expectedVersion, 'PENDING_APPROVAL', async (tx, c) => {
      this.assertChecker(ctx, c.submittedById);
      const after = await tx.partnerCommission.update({
        where: { id },
        data: {
          status: 'DRAFT',
          submittedById: null,
          submittedAt: null,
          decidedById: ctx.membershipId,
          decidedAt: new Date(),
          returnReason: reason,
          version: { increment: 1 },
        },
        include: COMMISSION_INC,
      });
      await this.record(tx, ctx, 'partner.commission_returned', c, after, { reason });
      await this.tell(tx, after, [c.submittedById], 'returned', `Commission for ${after.partner.firmName} was sent back`, reason);
      return after;
    });
  }

  markPaid(ctx: TenantContext, id: string, reference: string, expectedVersion?: number) {
    return this.change(ctx, id, expectedVersion, 'APPROVED', async (tx, c) => {
      const after = await tx.partnerCommission.update({
        where: { id },
        data: { status: 'PAID', paidById: ctx.membershipId, paidAt: new Date(), paidReference: reference, version: { increment: 1 } },
        include: COMMISSION_INC,
      });
      await this.record(tx, ctx, 'partner.commission_paid', c, after, { reference });
      return after;
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private change(
    ctx: TenantContext,
    id: string,
    expectedVersion: number | undefined,
    from: CommissionRow['status'],
    fn: (tx: Tx, c: CommissionRow) => Promise<CommissionRow>,
  ): Promise<CommissionRow> {
    return this.db.tenant(ctx, async (tx) => {
      const seen = await tx.partnerCommission.findFirst({ where: { AND: [{ id }, await this.scope(tx, ctx)] }, select: { id: true } });
      if (!seen) throw notFound('Commission');
      await tx.$queryRaw`SELECT id FROM partner_commissions WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const c = await tx.partnerCommission.findUniqueOrThrow({ where: { id }, include: COMMISSION_INC });
      if (expectedVersion !== undefined && c.version !== expectedVersion) throw staleVersion();
      if (c.status !== from) throw businessRule('COMMISSION_STATUS', `The commission is ${LABEL[c.status]}`);
      return fn(tx, c);
    });
  }

  /** The commissions of bookings the member may see: the same rule as bookings themselves. */
  private async scope(tx: Tx, ctx: TenantContext): Promise<Prisma.PartnerCommissionWhereInput> {
    const leads = await leadScopeWhere(tx, ctx);
    if (Object.keys(leads).length === 0) return { organizationId: ctx.organizationId };
    return { organizationId: ctx.organizationId, booking: { OR: [{ lead: leads }, { requestedById: ctx.membershipId }] } };
  }

  private assertChecker(ctx: TenantContext, makerId: string | null) {
    if (makerId === ctx.membershipId) throw forbidden('Someone other than the person who sent the commission must decide it');
  }

  private record(tx: Tx, ctx: TenantContext, action: string, c: CommissionRow, after: CommissionRow, extra: Record<string, unknown> = {}) {
    return this.audit.record(tx, ctx, {
      action,
      entityType: 'partner_commission',
      entityId: c.id,
      before: { status: c.status, amountMinor: c.amountMinor.toString() },
      after: { status: after.status, amountMinor: after.amountMinor.toString(), ...extra },
    });
  }

  private tell(tx: Tx, c: CommissionRow, to: (string | null)[], what: string, title: string, body?: string) {
    return notifyMany(tx, c.organizationId, to, {
      kind: `partner.commission_${what}`,
      title,
      body: body ?? `Booking BK-${c.booking.number}`,
      link: '/partners/commissions',
      entityType: 'partner_commission',
      entityId: c.id,
      dedupeKey: `partner-commission:${c.id}:${what}:${c.version}`,
    });
  }
}
