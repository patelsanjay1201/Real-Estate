import { Injectable } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { dateBounds } from '../../common/zoned-time';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { leadScopeWhere } from '../leads/lead-scope';
import type { AnalyticsQuery } from './analytics.dto';

/** The longest period one report covers. */
export const MAX_DAYS = 366;
/** Response times are measured on at most this many leads (the most recent) per report. */
export const RESPONSE_SAMPLE = 20_000;

const BOOKED: Prisma.BookingWhereInput = { decidedAt: { not: null }, status: { in: ['CONFIRMED', 'CANCELLED'] } };

const reachedBooking: Prisma.LeadWhereInput = { bookings: { some: {} } };
const reachedVisitScheduled: Prisma.LeadWhereInput = { OR: [{ siteVisits: { some: {} } }, reachedBooking] };
const reachedQualified: Prisma.LeadWhereInput = {
  OR: [
    { qualification: 'QUALIFIED' },
    { activities: { some: { type: 'STAGE_CHANGED', data: { path: ['to'], equals: 'qualified' } } } },
    reachedVisitScheduled,
  ],
};
/** A lead counts at a step when it got there or further. */
export const REACHED = {
  contacted: { OR: [{ respondedAt: { not: null } }, { lastInteractionAt: { not: null } }, reachedQualified] },
  qualified: reachedQualified,
  visitScheduled: reachedVisitScheduled,
  visitCompleted: { OR: [{ siteVisits: { some: { status: 'COMPLETED' } } }, reachedBooking] },
  bookingRequested: reachedBooking,
} satisfies Record<string, Prisma.LeadWhereInput>;

/** The value at fraction q (0..1) of sorted numbers, nearest rank. */
export function percentile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

type Money = { currency: string; amountMinor: bigint }[];

/**
 * Sales and marketing reports, computed live from the CRM for the leads the member may see.
 * Lead counts are a cohort: leads created in the period, and how far they have got since.
 * Bookings, visits and money are events that happened in the period.
 */
@Injectable()
export class AnalyticsService {
  constructor(private readonly db: PrismaService) {}

  async overview(ctx: TenantContext, q: AnalyticsQuery) {
    if (q.to < q.from) throw businessRule('INVALID_PERIOD', 'The period must end on or after its first day');
    return this.db.tenant(ctx, async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { timezone: true } });
      const start = dateBounds(org.timezone, q.from).start;
      const end = dateBounds(org.timezone, q.to).end;
      if (end.getTime() - start.getTime() > (MAX_DAYS + 1) * 86_400_000) {
        throw businessRule('PERIOD_TOO_LONG', `A report covers at most ${MAX_DAYS} days`);
      }
      const scope = await leadScopeWhere(tx, ctx);
      // Bookings, visits and money are filtered by their own project; leads by the project they are interested in.
      const visible: Prisma.LeadWhereInput = { AND: [{ organizationId: ctx.organizationId, mergedIntoId: null }, scope] };
      const leads: Prisma.LeadWhereInput = q.projectId ? { AND: [visible, { projectId: q.projectId }] } : visible;
      const cohort: Prisma.LeadWhereInput = { AND: [leads, { createdAt: { gte: start, lt: end } }] };
      // Sources and campaigns count each person once, like the funnel, so their totals add up to it.
      // A lead later merged into another keeps its own source and campaign and is listed under them as
      // `merged` (F-09), not as another lead. It is visible when the lead it was merged into is.
      const survivor: Prisma.LeadWhereInput = { AND: [{ mergedIntoId: null }, scope] };
      const mergedAway: Prisma.LeadWhereInput = {
        AND: [
          { organizationId: ctx.organizationId, createdAt: { gte: start, lt: end } },
          { mergedIntoId: { not: null }, mergedInto: survivor },
          ...(q.projectId ? [{ OR: [{ projectId: q.projectId }, { projectId: null, mergedInto: { projectId: q.projectId } }] }] : []),
        ],
      };
      const inPeriod = { gte: start, lt: end };

      const [funnel, sources, campaigns, response, pipeline, team, sales, visits] = await Promise.all([
        this.funnel(tx, cohort),
        this.bySource(tx, cohort, mergedAway),
        this.byCampaign(tx, cohort, mergedAway),
        this.response(tx, cohort),
        this.pipeline(tx, ctx, leads),
        this.team(tx, ctx, cohort),
        this.sales(tx, ctx, visible, inPeriod, q.projectId),
        this.visits(tx, ctx, visible, inPeriod, q.projectId),
      ]);
      const collections = ctx.permissions.has('payment:read') ? await this.collections(tx, ctx, visible, inPeriod, q.projectId) : null;
      return {
        period: { from: q.from, to: q.to, timezone: org.timezone, start, end },
        funnel,
        sources,
        campaigns,
        response,
        pipeline,
        team,
        sales,
        visits,
        collections,
      };
    });
  }

  /**
   * Each step counts the leads that reached it or any later step (F-10), so a lead that was booked
   * without anyone setting its qualification still counts as contacted and qualified.
   */
  private async funnel(tx: Tx, cohort: Prisma.LeadWhereInput) {
    const count = (extra: Prisma.LeadWhereInput) => tx.lead.count({ where: { AND: [cohort, extra] } });
    const [created, contacted, qualified, visitScheduled, visitCompleted, bookingRequested, booked] = await Promise.all([
      count({}),
      count(REACHED.contacted),
      count(REACHED.qualified),
      count(REACHED.visitScheduled),
      count(REACHED.visitCompleted),
      count(REACHED.bookingRequested),
      count({ bookings: { some: BOOKED } }),
    ]);
    return { created, contacted, qualified, visitScheduled, visitCompleted, bookingRequested, booked };
  }

  /**
   * Leads in the period by the source they came from. `leads` counts each person once (the lead that
   * survived a merge), so the rows add up to the funnel's `created`; `merged` counts inquiries from that
   * source that were merged into another lead, so the source that brought them in is still credited.
   */
  private async bySource(tx: Tx, cohort: Prisma.LeadWhereInput, mergedAway: Prisma.LeadWhereInput) {
    const group = (where: Prisma.LeadWhereInput) => tx.lead.groupBy({ by: ['source'], where, _count: { _all: true } });
    const reached = (extra: Prisma.LeadWhereInput) => group({ AND: [cohort, extra] });
    const [all, qualified, visited, booked, merged] = await Promise.all([
      group(cohort),
      reached(REACHED.qualified),
      reached(REACHED.visitCompleted),
      reached({ bookings: { some: BOOKED } }),
      group(mergedAway),
    ]);
    const of = (rows: typeof all, source: string) => rows.find((r) => r.source === source)?._count._all ?? 0;
    const sources = [...new Set([...all, ...merged].map((r) => r.source))];
    return sources
      .map((source) => ({
        source,
        leads: of(all, source),
        qualified: of(qualified, source),
        visited: of(visited, source),
        booked: of(booked, source),
        merged: of(merged, source),
      }))
      .sort((a, b) => b.leads - a.leads || b.merged - a.merged || a.source.localeCompare(b.source));
  }

  /** Top campaigns, counted like sources: `leads` once per person, `merged` for inquiries merged into another lead. */
  private async byCampaign(tx: Tx, cohort: Prisma.LeadWhereInput, mergedAway: Prisma.LeadWhereInput) {
    const withCampaign: Prisma.LeadWhereInput = { campaign: { not: null } };
    const group = (where: Prisma.LeadWhereInput) =>
      tx.lead.groupBy({ by: ['campaign', 'source'], where: { AND: [where, withCampaign] }, _count: { _all: true } });
    const [all, booked, merged] = await Promise.all([
      group(cohort),
      group({ AND: [cohort, { bookings: { some: BOOKED } }] }),
      group(mergedAway),
    ]);
    type Row = (typeof all)[number];
    const key = (r: Row) => JSON.stringify([r.campaign, r.source]);
    const of = (rows: Row[], k: string) => rows.find((r) => key(r) === k)?._count._all ?? 0;
    const rows = new Map<string, Row>();
    for (const r of [...all, ...merged]) if (!rows.has(key(r))) rows.set(key(r), r);
    return [...rows.entries()]
      .map(([k, r]) => ({
        campaign: r.campaign!,
        source: r.source,
        leads: of(all, k),
        booked: of(booked, k),
        merged: of(merged, k),
      }))
      .sort((a, b) => b.leads - a.leads || b.merged - a.merged || a.campaign.localeCompare(b.campaign))
      .slice(0, 20);
  }

  /** First-response times against the response deadline, for cohort leads that had one. */
  private async response(tx: Tx, cohort: Prisma.LeadWhereInput) {
    const withSla: Prisma.LeadWhereInput = { AND: [cohort, { responseDueAt: { not: null } }] };
    const now = new Date();
    const [total, missed, waiting, rows] = await Promise.all([
      tx.lead.count({ where: withSla }),
      tx.lead.count({ where: { AND: [withSla, { respondedAt: null, responseDueAt: { lte: now } }] } }),
      tx.lead.count({ where: { AND: [withSla, { respondedAt: null, responseDueAt: { gt: now } }] } }),
      tx.lead.findMany({
        where: { AND: [withSla, { respondedAt: { not: null } }] },
        select: { createdAt: true, respondedAt: true, responseDueAt: true },
        orderBy: { createdAt: 'desc' },
        take: RESPONSE_SAMPLE,
      }),
    ]);
    const minutes = rows.map((r) => (r.respondedAt!.getTime() - r.createdAt.getTime()) / 60_000).sort((a, b) => a - b);
    const onTime = rows.filter((r) => r.respondedAt! <= r.responseDueAt!).length;
    const round = (v: number | null) => (v === null ? null : Math.round(v));
    return {
      leadsWithDeadline: total,
      responded: rows.length,
      respondedOnTime: onTime,
      respondedLate: rows.length - onTime,
      missed,
      waiting,
      medianMinutes: round(percentile(minutes, 0.5)),
      p90Minutes: round(percentile(minutes, 0.9)),
      sampled: rows.length === RESPONSE_SAMPLE,
    };
  }

  /** Open leads by stage now (not limited to the period). */
  private async pipeline(tx: Tx, ctx: TenantContext, visible: Prisma.LeadWhereInput) {
    const [stages, groups] = await Promise.all([
      tx.pipelineStage.findMany({
        where: { organizationId: ctx.organizationId, category: 'OPEN' },
        select: { id: true, key: true, name: true, position: true },
        orderBy: { position: 'asc' },
      }),
      tx.lead.groupBy({ by: ['stageId'], where: { AND: [visible, { stage: { category: 'OPEN' } }] }, _count: { _all: true } }),
    ]);
    return stages.map((s) => ({ key: s.key, name: s.name, leads: groups.find((g) => g.stageId === s.id)?._count._all ?? 0 }));
  }

  /** Per owner: cohort leads, how many were contacted, visited and booked. */
  private async team(tx: Tx, ctx: TenantContext, cohort: Prisma.LeadWhereInput) {
    const group = (extra: Prisma.LeadWhereInput) =>
      tx.lead.groupBy({ by: ['ownerId'], where: { AND: [cohort, extra] }, _count: { _all: true } });
    const [all, contacted, visited, booked] = await Promise.all([
      group({}),
      group({ OR: [{ respondedAt: { not: null } }, { lastInteractionAt: { not: null } }] }),
      group({ siteVisits: { some: { status: 'COMPLETED' } } }),
      group({ bookings: { some: BOOKED } }),
    ]);
    const ids = all.map((r) => r.ownerId).filter((x): x is string => !!x);
    const people = await tx.membership.findMany({
      where: { organizationId: ctx.organizationId, id: { in: ids } },
      select: { id: true, user: { select: { fullName: true } } },
    });
    const of = (rows: typeof all, id: string | null) => rows.find((r) => r.ownerId === id)?._count._all ?? 0;
    return all
      .map((r) => ({
        owner: r.ownerId ? { id: r.ownerId, fullName: people.find((p) => p.id === r.ownerId)?.user.fullName ?? 'Unknown' } : null,
        leads: r._count._all,
        contacted: of(contacted, r.ownerId),
        visited: of(visited, r.ownerId),
        booked: of(booked, r.ownerId),
      }))
      .sort((a, b) => b.booked - a.booked || b.leads - a.leads);
  }

  private bookingWhere(ctx: TenantContext, visible: Prisma.LeadWhereInput, projectId?: string): Prisma.BookingWhereInput {
    return { organizationId: ctx.organizationId, lead: visible, ...(projectId ? { projectId } : {}) };
  }

  /** Bookings approved and cancellations approved in the period, with their value by currency. */
  private async sales(tx: Tx, ctx: TenantContext, visible: Prisma.LeadWhereInput, inPeriod: Prisma.DateTimeFilter, projectId?: string) {
    const base = this.bookingWhere(ctx, visible, projectId);
    const [booked, cancelled, pending] = await Promise.all([
      tx.booking.groupBy({
        by: ['currency'],
        where: { AND: [base, BOOKED, { decidedAt: inPeriod }] },
        _count: { _all: true },
        _sum: { agreedPriceMinor: true, listPriceMinor: true },
      }),
      tx.booking.groupBy({
        by: ['currency'],
        where: { AND: [base, { status: 'CANCELLED', cancelDecidedAt: inPeriod }] },
        _count: { _all: true },
        _sum: { agreedPriceMinor: true },
      }),
      tx.booking.count({ where: { AND: [base, { status: 'PENDING_APPROVAL' }] } }),
    ]);
    return {
      booked: booked.reduce((s, r) => s + r._count._all, 0),
      bookedValue: booked.map((r) => ({ currency: r.currency, amountMinor: r._sum.agreedPriceMinor ?? 0n })) as Money,
      discounts: booked.map((r) => ({
        currency: r.currency,
        amountMinor: (r._sum.listPriceMinor ?? 0n) - (r._sum.agreedPriceMinor ?? 0n),
      })) as Money,
      cancelled: cancelled.reduce((s, r) => s + r._count._all, 0),
      cancelledValue: cancelled.map((r) => ({ currency: r.currency, amountMinor: r._sum.agreedPriceMinor ?? 0n })) as Money,
      waitingForApproval: pending,
    };
  }

  /** Site visits that took place (or did not) in the period. */
  private async visits(tx: Tx, ctx: TenantContext, visible: Prisma.LeadWhereInput, inPeriod: Prisma.DateTimeFilter, projectId?: string) {
    const base: Prisma.SiteVisitWhereInput = { organizationId: ctx.organizationId, lead: visible, ...(projectId ? { projectId } : {}) };
    const [scheduled, closed] = await Promise.all([
      tx.siteVisit.count({ where: { AND: [base, { scheduledAt: inPeriod }] } }),
      tx.siteVisit.groupBy({ by: ['status'], where: { AND: [base, { scheduledAt: inPeriod }] }, _count: { _all: true } }),
    ]);
    const n = (s: string) => closed.find((c) => c.status === s)?._count._all ?? 0;
    return { scheduled, completed: n('COMPLETED'), noShow: n('NO_SHOW'), cancelled: n('CANCELLED'), upcoming: n('SCHEDULED') };
  }

  /** Money confirmed and refunded in the period, and what is overdue now. Only for members who can see payments. */
  private async collections(
    tx: Tx,
    ctx: TenantContext,
    visible: Prisma.LeadWhereInput,
    inPeriod: Prisma.DateTimeFilter,
    projectId?: string,
  ) {
    const booking = this.bookingWhere(ctx, visible, projectId);
    const [received, refunded, awaiting] = await Promise.all([
      tx.payment.groupBy({
        by: ['currency'],
        where: { organizationId: ctx.organizationId, booking, status: 'CONFIRMED', decidedAt: inPeriod },
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
      tx.refund.groupBy({
        by: ['currency'],
        where: { organizationId: ctx.organizationId, booking, status: 'PAID', paidAt: inPeriod },
        _sum: { amountMinor: true },
      }),
      tx.payment.groupBy({
        by: ['currency'],
        where: { organizationId: ctx.organizationId, booking, status: 'RECORDED' },
        _sum: { amountMinor: true },
      }),
    ]);
    return {
      payments: received.reduce((s, r) => s + r._count._all, 0),
      received: received.map((r) => ({ currency: r.currency, amountMinor: r._sum.amountMinor ?? 0n })) as Money,
      refunded: refunded.map((r) => ({ currency: r.currency, amountMinor: r._sum.amountMinor ?? 0n })) as Money,
      awaitingConfirmation: awaiting.map((r) => ({ currency: r.currency, amountMinor: r._sum.amountMinor ?? 0n })) as Money,
    };
  }
}
