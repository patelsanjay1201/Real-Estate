import { Injectable } from '@nestjs/common';
import { Prisma } from '@reos/db';
import type { PageQuery } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { REACHED } from '../analytics/analytics.service';
import { leadScopeWhere } from '../leads/lead-scope';
import type { AttributionModel } from './campaigns.dto';
import { CampaignsService } from './campaigns.service';

export type Money = { currency: string; amountMinor: bigint }[];

/**
 * A campaign's results (ADR 0034), read from lead touches. A lead merged into another counts on the lead
 * it was merged into, with both leads' touches. The models:
 * - first: the person's earliest inquiry came from the campaign;
 * - last: their latest inquiry came from it;
 * - assisted: any inquiry from it before their first booking (or any at all, if not booked).
 * Only leads the member may see are counted.
 */
@Injectable()
export class CampaignResultsService {
  constructor(
    private readonly db: PrismaService,
    private readonly campaigns: CampaignsService,
  ) {}

  results(ctx: TenantContext, id: string, model: AttributionModel) {
    return this.db.tenant(ctx, async (tx) => {
      const campaign = await this.campaigns.visible(tx, ctx, id);
      const ids = await this.visibleLeads(tx, ctx, id, model);
      const leadIn = { organizationId: ctx.organizationId, leadId: { in: ids } };
      const [qualified, visits, booked, cancelled, received, refunded] = await Promise.all([
        tx.lead.count({ where: { AND: [{ id: { in: ids } }, REACHED.qualified] } }),
        tx.siteVisit.count({ where: { ...leadIn, status: 'COMPLETED' } }),
        tx.booking.groupBy({
          by: ['currency'],
          where: { ...leadIn, status: 'CONFIRMED' },
          _count: { _all: true },
          _sum: { agreedPriceMinor: true },
        }),
        tx.booking.count({ where: { ...leadIn, status: 'CANCELLED' } }),
        tx.payment.groupBy({
          by: ['currency'],
          where: { organizationId: ctx.organizationId, status: 'CONFIRMED', booking: leadIn },
          _sum: { amountMinor: true },
        }),
        tx.refund.groupBy({
          by: ['currency'],
          where: { organizationId: ctx.organizationId, status: 'PAID', booking: leadIn },
          _sum: { amountMinor: true },
        }),
      ]);
      const receivedMoney: Money = received.map((r) => ({ currency: r.currency, amountMinor: r._sum.amountMinor ?? 0n }));
      const refundedMoney: Money = refunded.map((r) => ({ currency: r.currency, amountMinor: r._sum.amountMinor ?? 0n }));
      return {
        campaign: { id: campaign.id, code: campaign.code, name: campaign.name },
        model,
        leads: ids.length,
        qualified,
        siteVisitsCompleted: visits,
        bookings: booked.reduce((s, r) => s + r._count._all, 0),
        cancelledBookings: cancelled,
        bookingValue: booked.map((r) => ({ currency: r.currency, amountMinor: r._sum.agreedPriceMinor ?? 0n })),
        received: receivedMoney,
        refunded: refundedMoney,
        collected: net(receivedMoney, refundedMoney),
      };
    });
  }

  leads(ctx: TenantContext, id: string, model: AttributionModel, page: PageQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.campaigns.visible(tx, ctx, id);
      const ids = await this.visibleLeads(tx, ctx, id, model);
      return tx.lead.findMany({
        where: { organizationId: ctx.organizationId, id: { in: ids } },
        select: {
          id: true,
          source: true,
          createdAt: true,
          contact: { select: { fullName: true } },
          stage: { select: { key: true, name: true } },
          owner: { select: { id: true, user: { select: { fullName: true } } } },
          project: { select: { id: true, name: true } },
        },
        take: page.limit + 1,
        ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
        orderBy: { id: 'asc' },
      });
    });
  }

  /** The surviving leads the campaign is credited with under the model, limited to the member's data scope. */
  private async visibleLeads(tx: Tx, ctx: TenantContext, campaignId: string, model: AttributionModel): Promise<string[]> {
    const roots = await attributedLeadIds(tx, ctx.organizationId, campaignId, model);
    if (!roots.length) return [];
    const scope = await leadScopeWhere(tx, ctx);
    const rows = await tx.lead.findMany({
      where: { AND: [{ organizationId: ctx.organizationId, id: { in: roots }, mergedIntoId: null }, scope] },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((r) => r.id);
  }
}

/** Received minus refunded, per currency. */
export function net(received: Money, refunded: Money): Money {
  const out = new Map<string, bigint>();
  for (const r of received) out.set(r.currency, (out.get(r.currency) ?? 0n) + r.amountMinor);
  for (const r of refunded) out.set(r.currency, (out.get(r.currency) ?? 0n) - r.amountMinor);
  return [...out.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amountMinor]) => ({ currency, amountMinor }));
}

/**
 * The leads (as the lead each was merged into, if any) credited to a campaign under a model, from the
 * touches of every lead in the organization. Runs inside the tenant transaction, so RLS applies too.
 */
export async function attributedLeadIds(tx: Tx, organizationId: string, campaignId: string, model: AttributionModel): Promise<string[]> {
  const touched = Prisma.sql`
    WITH t AS (
      SELECT lt.id, lt.campaign_id, lt.occurred_at, COALESCE(l.merged_into_id, l.id) AS root
      FROM lead_touches lt
      JOIN leads l ON l.organization_id = lt.organization_id AND l.id = lt.lead_id
      WHERE lt.organization_id = ${organizationId}::uuid
    ), mine AS (SELECT DISTINCT root FROM t WHERE campaign_id = ${campaignId}::uuid),
    tm AS (SELECT t.* FROM t JOIN mine USING (root))`;
  let rows: { root: string }[];
  if (model === 'assisted') {
    rows = await tx.$queryRaw<{ root: string }[]>`${touched}
      SELECT DISTINCT tm.root::text AS root FROM tm
      LEFT JOIN LATERAL (
        SELECT min(b.decided_at) AS booked_at FROM bookings b
        WHERE b.organization_id = ${organizationId}::uuid AND b.lead_id = tm.root
          AND b.decided_at IS NOT NULL AND b.status IN ('CONFIRMED', 'CANCELLED')
      ) bk ON true
      WHERE tm.campaign_id = ${campaignId}::uuid AND (bk.booked_at IS NULL OR tm.occurred_at <= bk.booked_at)`;
  } else {
    const order = model === 'first' ? Prisma.sql`tm.occurred_at ASC, tm.id ASC` : Prisma.sql`tm.occurred_at DESC, tm.id DESC`;
    rows = await tx.$queryRaw<{ root: string }[]>`${touched}
      SELECT f.root::text AS root FROM (
        SELECT DISTINCT ON (tm.root) tm.root, tm.campaign_id FROM tm ORDER BY tm.root, ${order}
      ) f WHERE f.campaign_id = ${campaignId}::uuid`;
  }
  return rows.map((r) => r.root);
}
