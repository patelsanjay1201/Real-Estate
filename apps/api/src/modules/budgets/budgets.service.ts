import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma, type CampaignBudget } from '@reos/db';
import { businessRule, conflict, forbidden, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, type Tx } from '../../infrastructure/prisma/prisma.service';
import { ApprovalLimits, UNLIMITED_ROLE_KEY, type DecisionBasis, type RuleSnapshot } from '../approvals/approval-limits';
import { AuditService } from '../audit/audit.service';
import { ymd } from '../campaigns/campaign-rules';
import { campaignScopeWhere } from '../campaigns/campaign-scope';
import { notify } from '../notifications/notify';
import { membersWith } from '../social/social-common';
import { BudgetAlertsService } from './budget-alerts.service';
import { currentBudget, loadSettings, lockCampaign, orgToday } from './budget-common';
import { exposure, formatMinor, isReduction, splitProblem, type PreviousBudget } from './budget-rules';
import type * as D from './budgets.dto';

export const BUDGET_INCLUDE = {
  requestedBy: { select: { id: true, user: { select: { fullName: true } } } },
  decidedBy: { select: { id: true, user: { select: { fullName: true } } } },
  campaign: { select: { id: true, code: true, name: true, ownerId: true, status: true, company: { select: { id: true, name: true } } } },
} satisfies Prisma.CampaignBudgetInclude;
export type BudgetRow = Prisma.CampaignBudgetGetPayload<{ include: typeof BUDGET_INCLUDE }>;

/** Who a request was sent to, and under which rule each of them could decide it (ADR 0036). */
export interface Routing {
  approvers: { memberId: string; basis: DecisionBasis }[];
  /** True when no limit covered the amount, so it went to the Owner. */
  ownerFallback: boolean;
}

const date = (d: string) => new Date(`${d}T00:00:00Z`);
const limitRefused = (code: string, message: string) => new ForbiddenException({ code, message });

/**
 * Campaign budgets (ADR 0036): versions asked for and decided, with total exposure checked against the
 * approver's role limit, at the stricter of the rules when it was asked and today's. A lower amount or an
 * earlier end applies at once; anything more is a request someone else decides. Budget changes on one
 * campaign run one at a time under the campaign row lock.
 */
@Injectable()
export class BudgetsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly limits: ApprovalLimits,
    private readonly alerts: BudgetAlertsService,
  ) {}

  list(ctx: TenantContext, campaignId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.visibleCampaign(tx, ctx, campaignId);
      return tx.campaignBudget.findMany({
        where: { organizationId: ctx.organizationId, campaignId },
        include: BUDGET_INCLUDE,
        orderBy: { number: 'desc' },
      });
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  /** Requests waiting that this member may decide now: within their limit, and not their own. */
  waitingForMe(ctx: TenantContext) {
    if (!ctx.permissions.has('budget:approve')) return Promise.resolve([] as BudgetRow[]);
    return this.db.tenant(ctx, async (tx) => {
      const scope = await campaignScopeWhere(tx, ctx);
      const rows = await tx.campaignBudget.findMany({
        where: { organizationId: ctx.organizationId, status: 'REQUESTED', requestedById: { not: ctx.membershipId }, campaign: scope },
        include: BUDGET_INCLUDE,
        orderBy: { requestedAt: 'asc' },
        take: 200,
      });
      const out: BudgetRow[] = [];
      for (const r of rows) if ((await this.canDecide(tx, ctx, r)).allowed) out.push(r);
      return out;
    });
  }

  /** The ids among these that this member may decide now. */
  decidable(ctx: TenantContext, rows: CampaignBudget[]) {
    const waiting = rows.filter((r) => r.status === 'REQUESTED');
    if (!waiting.length || !ctx.permissions.has('budget:approve')) return Promise.resolve(new Set<string>());
    return this.db.tenant(ctx, async (tx) => {
      const out = new Set<string>();
      for (const r of waiting) if ((await this.canDecide(tx, ctx, r)).allowed) out.add(r.id);
      return out;
    });
  }

  /** Whether this member may decide the request now, for screens to show only buttons that work. */
  async canDecide(tx: Tx, ctx: TenantContext, b: CampaignBudget) {
    if (b.status !== 'REQUESTED' || !ctx.permissions.has('budget:approve')) return { allowed: false as const };
    return this.limits.check(tx, {
      organizationId: ctx.organizationId,
      action: 'budget',
      memberId: ctx.membershipId,
      amountMinor: b.requestedTotalMinor,
      currency: b.currency,
      requestedById: b.requestedById,
      snapshot: b.ruleSnapshot as unknown as RuleSnapshot,
    });
  }

  /**
   * Asks for a budget, or a change to the one in force. A change that gives the campaign less of
   * everything applies at once for someone who may change budgets; anything else waits for approval.
   */
  request(ctx: TenantContext, campaignId: string, dto: D.RequestBudgetDto, now = new Date()) {
    if (!ctx.permissions.has('budget:request') && !ctx.permissions.has('budget:change')) throw forbidden();
    return this.db.tenant(ctx, async (tx) => {
      await lockCampaign(tx, ctx.organizationId, campaignId);
      const campaign = await this.visibleCampaign(tx, ctx, campaignId);
      if (campaign.status === 'ARCHIVED' || campaign.status === 'COMPLETED') {
        throw businessRule('CAMPAIGN_CLOSED', 'A completed or archived campaign cannot get a budget');
      }
      const { today, currency: orgCurrency } = await orgToday(tx, ctx.organizationId, now);
      if (dto.endDate < dto.startDate) throw businessRule('INVALID_DATES', 'The end date must be on or after the start date');
      if (dto.endDate < today) throw businessRule('BUDGET_ENDED', 'The end date has passed; a budget is for days still to come');
      const waiting = await tx.campaignBudget.findFirst({ where: { organizationId: ctx.organizationId, campaignId, status: 'REQUESTED' } });
      if (waiting) throw conflict('BUDGET_REQUEST_WAITING', 'A budget request is already waiting for a decision; withdraw it first');
      const current = await currentBudget(tx, ctx.organizationId, campaignId);
      const currency = dto.currency ?? current?.currency ?? orgCurrency;
      const daily = dto.type === 'DAILY' ? BigInt(dto.dailyMinor!) : null;
      const previous: PreviousBudget | null = current
        ? {
            type: current.type,
            approvedDailyMinor: current.approvedDailyMinor,
            approvedTotalMinor: current.approvedTotalMinor!,
            startDate: ymd(current.startDate)!,
            endDate: ymd(current.endDate)!,
          }
        : null;
      const ex = exposure({
        type: dto.type,
        dailyMinor: daily,
        lifetimeMinor: dto.type === 'LIFETIME' ? BigInt(dto.lifetimeMinor!) : null,
        startDate: dto.startDate,
        endDate: dto.endDate,
        today,
        previous,
      });
      if (ex.totalMinor <= 0n) throw businessRule('INVALID_AMOUNT', 'The budget must be more than zero');
      const split = (dto.split ?? []).map((l) => ({ dimension: l.dimension, key: l.key, amountMinor: BigInt(l.amountMinor) }));
      const splitError = splitProblem(split, ex.totalMinor);
      if (splitError) throw businessRule('INVALID_SPLIT', splitError);

      const next = {
        type: dto.type,
        currency,
        dailyMinor: daily,
        totalMinor: ex.totalMinor,
        startDate: dto.startDate,
        endDate: dto.endDate,
      };
      const reduction =
        !!current &&
        isReduction(
          {
            type: current.type,
            currency: current.currency,
            dailyMinor: current.approvedDailyMinor,
            totalMinor: current.approvedTotalMinor!,
            startDate: ymd(current.startDate)!,
            endDate: ymd(current.endDate)!,
          },
          next,
        );
      if (
        reduction ? !ctx.permissions.has('budget:change') && !ctx.permissions.has('budget:request') : !ctx.permissions.has('budget:request')
      ) {
        throw forbidden();
      }
      if (!reduction && current?.kind === 'REDUCTION' && !current.appliedAt) {
        throw businessRule(
          'LOWER_BUDGET_NOT_APPLIED',
          'The last lowered budget has not been confirmed as applied in Ads Manager; confirm it before asking for more',
        );
      }
      const last = await tx.campaignBudget.aggregate({ where: { organizationId: ctx.organizationId, campaignId }, _max: { number: true } });
      const number = (last._max.number ?? 0) + 1;
      const base = {
        organizationId: ctx.organizationId,
        campaignId,
        number,
        type: dto.type,
        currency,
        requestedDailyMinor: daily,
        requestedTotalMinor: ex.totalMinor,
        carriedMinor: ex.carriedMinor,
        startDate: date(dto.startDate),
        endDate: date(dto.endDate),
        split: split.length
          ? (split.map((l) => ({ ...l, amountMinor: l.amountMinor.toString() })) as Prisma.InputJsonValue)
          : Prisma.DbNull,
        requestNote: dto.note ?? null,
        requestedById: ctx.membershipId,
      };

      if (reduction && ctx.permissions.has('budget:change')) {
        const settings = await loadSettings(tx, ctx.organizationId);
        await this.supersede(tx, current, now);
        const row = await tx.campaignBudget.create({
          data: {
            ...base,
            kind: 'REDUCTION',
            status: 'APPROVED',
            approvedDailyMinor: daily,
            approvedTotalMinor: ex.totalMinor,
            applyDueAt: new Date(now.getTime() + settings.applyWithinMinutes * 60_000),
          },
          include: BUDGET_INCLUDE,
        });
        await this.audit.record(tx, ctx, {
          action: 'budget.reduced',
          entityType: 'campaign_budget',
          entityId: row.id,
          before: summary(current),
          after: summary(row),
        });
        await notifyOne(tx, ctx, campaign.ownerId, {
          kind: 'budget.reduced',
          title: `${campaign.code}: budget lowered to ${formatMinor(ex.totalMinor, currency)}`,
          body: `Change it in Ads Manager within ${settings.applyWithinMinutes} minutes and confirm it on the Budget card, or the campaign will be paused.`,
          budget: row,
        });
        await this.alerts.evaluate(tx, ctx.organizationId, campaignId, now);
        return row;
      }

      const snapshot = await this.limits.snapshot(tx, ctx.organizationId, 'budget', now);
      const routing = await this.route(tx, ctx, ex.totalMinor, currency, snapshot);
      const row = await tx.campaignBudget.create({
        data: { ...base, kind: 'REQUEST', status: 'REQUESTED', ruleSnapshot: snapshot as never, routing: routing as never },
        include: BUDGET_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'budget.requested',
        entityType: 'campaign_budget',
        entityId: row.id,
        after: { ...summary(row), routedTo: routing.approvers.map((a) => a.memberId), ownerFallback: routing.ownerFallback },
      });
      for (const a of routing.approvers) {
        await notify(tx, {
          organizationId: ctx.organizationId,
          memberId: a.memberId,
          kind: 'budget.approval_requested',
          title: `${campaign.code}: a budget of ${formatMinor(ex.totalMinor, currency)} needs your approval`,
          body: dto.note ?? null,
          link: `/campaigns/${campaignId}`,
          entityType: 'campaign',
          entityId: campaignId,
          dedupeKey: `budget:${row.id}:requested`,
        });
      }
      return row;
    });
  }

  approve(ctx: TenantContext, id: string, dto: D.ApproveBudgetDto, expectedVersion?: number, now = new Date()) {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockedRequest(tx, ctx, id, expectedVersion);
      let approvedDaily: bigint | null = null;
      let approvedTotal: bigint;
      if (b.type === 'DAILY') {
        approvedDaily = dto.approvedDailyMinor ? BigInt(dto.approvedDailyMinor) : b.requestedDailyMinor!;
        if (approvedDaily > b.requestedDailyMinor!) throw businessRule('OVER_REQUESTED', 'You can approve at most what was asked for');
        // The days left when it was asked are fixed, so a lower daily amount lowers the total exactly.
        const days = (b.requestedTotalMinor - b.carriedMinor) / b.requestedDailyMinor!;
        approvedTotal = b.carriedMinor + approvedDaily * days;
      } else {
        if (dto.approvedDailyMinor) throw businessRule('NOT_DAILY', 'This is a lifetime budget; approve a total instead');
        approvedTotal = dto.approvedTotalMinor ? BigInt(dto.approvedTotalMinor) : b.requestedTotalMinor;
        if (approvedTotal > b.requestedTotalMinor) throw businessRule('OVER_REQUESTED', 'You can approve at most what was asked for');
      }
      const check = await this.limits.check(tx, {
        organizationId: ctx.organizationId,
        action: 'budget',
        memberId: ctx.membershipId,
        amountMinor: approvedTotal,
        currency: b.currency,
        requestedById: b.requestedById,
        snapshot: b.ruleSnapshot as unknown as RuleSnapshot,
      });
      if (!check.allowed) throw limitRefused(check.code, check.reason);
      const current = await currentBudget(tx, ctx.organizationId, b.campaignId);
      if (current) await this.supersede(tx, current, now);
      const row = await tx.campaignBudget.update({
        where: { id: b.id },
        data: {
          status: 'APPROVED',
          approvedDailyMinor: approvedDaily,
          approvedTotalMinor: approvedTotal,
          decidedById: ctx.membershipId,
          decidedAt: now,
          decisionNote: dto.note ?? null,
          decisionBasis: { basis: check.basis, atRequest: check.atRequest } as never,
          version: { increment: 1 },
        },
        include: BUDGET_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'budget.approved',
        entityType: 'campaign_budget',
        entityId: b.id,
        before: { status: 'REQUESTED' },
        after: { ...summary(row), basis: check.basis, atRequest: check.atRequest, superseded: current?.id ?? null },
      });
      await notifyOne(tx, ctx, b.requestedById, {
        kind: 'budget.approved',
        title: `${row.campaign.code}: budget of ${formatMinor(approvedTotal, b.currency)} approved`,
        body:
          approvedTotal < b.requestedTotalMinor
            ? `Less than the ${formatMinor(b.requestedTotalMinor, b.currency)} asked for. ${dto.note ?? ''}`.trim()
            : (dto.note ?? null),
        budget: row,
      });
      await this.alerts.evaluate(tx, ctx.organizationId, b.campaignId, now);
      return row;
    });
  }

  reject(ctx: TenantContext, id: string, dto: D.DecisionNoteDto, expectedVersion?: number) {
    return this.decline(ctx, id, dto, 'REJECTED', expectedVersion);
  }

  sendBack(ctx: TenantContext, id: string, dto: D.DecisionNoteDto, expectedVersion?: number) {
    return this.decline(ctx, id, dto, 'SENT_BACK', expectedVersion);
  }

  /** The requester takes back their own request before anyone decides it. */
  withdraw(ctx: TenantContext, id: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockedRequest(tx, ctx, id, expectedVersion, false);
      if (b.requestedById !== ctx.membershipId) throw forbidden('Only the person who asked can withdraw a request');
      const row = await tx.campaignBudget.update({
        where: { id: b.id },
        data: { status: 'WITHDRAWN', version: { increment: 1 } },
        include: BUDGET_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'budget.withdrawn',
        entityType: 'campaign_budget',
        entityId: b.id,
        before: { status: 'REQUESTED' },
        after: { status: 'WITHDRAWN' },
      });
      return row;
    });
  }

  /** Someone confirms the lowered budget was changed in Ads Manager too. */
  confirmApplied(ctx: TenantContext, id: string, now = new Date()) {
    return this.db.tenant(ctx, async (tx) => {
      const found = await this.visible(tx, ctx, id);
      await lockCampaign(tx, ctx.organizationId, found.campaignId);
      const b = await tx.campaignBudget.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId } });
      if (b.kind !== 'REDUCTION' || b.status !== 'APPROVED') {
        throw businessRule('NOT_A_REDUCTION', 'Only the lowered budget in force needs confirming');
      }
      if (b.appliedAt) return this.visible(tx, ctx, id);
      const row = await tx.campaignBudget.update({
        where: { id },
        data: { appliedAt: now, appliedById: ctx.membershipId, version: { increment: 1 } },
        include: BUDGET_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'budget.applied_confirmed',
        entityType: 'campaign_budget',
        entityId: id,
        after: { appliedAt: now.toISOString(), late: !!b.applyDueAt && b.applyDueAt < now },
      });
      return row;
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private decline(ctx: TenantContext, id: string, dto: D.DecisionNoteDto, status: 'REJECTED' | 'SENT_BACK', expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const b = await this.lockedRequest(tx, ctx, id, expectedVersion);
      // Turning a request down needs the same standing as approving it: someone else, within the limit.
      const check = await this.canDecide(tx, ctx, b);
      if (!check.allowed) throw 'code' in check ? limitRefused(check.code, check.reason) : forbidden();
      const row = await tx.campaignBudget.update({
        where: { id: b.id },
        data: { status, decidedById: ctx.membershipId, decidedAt: new Date(), decisionNote: dto.note, version: { increment: 1 } },
        include: BUDGET_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: status === 'REJECTED' ? 'budget.rejected' : 'budget.sent_back',
        entityType: 'campaign_budget',
        entityId: b.id,
        before: { status: 'REQUESTED' },
        after: { status, note: dto.note },
      });
      await notifyOne(tx, ctx, b.requestedById, {
        kind: status === 'REJECTED' ? 'budget.rejected' : 'budget.sent_back',
        title: `${row.campaign.code}: budget request ${status === 'REJECTED' ? 'rejected' : 'sent back for changes'}`,
        body: dto.note,
        budget: row,
      });
      return row;
    });
  }

  /** The request locked with its campaign, still waiting; another tenant's or an out-of-scope one is not found. */
  private async lockedRequest(tx: Tx, ctx: TenantContext, id: string, expectedVersion?: number, needsApprove = true) {
    if (needsApprove && !ctx.permissions.has('budget:approve')) throw forbidden();
    const found = await this.visible(tx, ctx, id);
    await lockCampaign(tx, ctx.organizationId, found.campaignId);
    const b = await tx.campaignBudget.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId } });
    if (expectedVersion !== undefined && b.version !== expectedVersion) throw staleVersion();
    if (b.status !== 'REQUESTED') throw conflict('BUDGET_ALREADY_DECIDED', 'This request has already been decided or withdrawn');
    return b;
  }

  private async supersede(tx: Tx, b: CampaignBudget, now: Date) {
    await tx.campaignBudget.update({ where: { id: b.id }, data: { status: 'SUPERSEDED', supersededAt: now, version: { increment: 1 } } });
  }

  /** Members who may approve the amount (other than the requester), or the Owner when nobody's limit covers it. */
  private async route(tx: Tx, ctx: TenantContext, amount: bigint, currency: string, snapshot: RuleSnapshot): Promise<Routing> {
    const approvers: Routing['approvers'] = [];
    for (const memberId of await membersWith(tx, ctx.organizationId, 'budget:approve')) {
      if (memberId === ctx.membershipId) continue;
      const check = await this.limits.check(tx, {
        organizationId: ctx.organizationId,
        action: 'budget',
        memberId,
        amountMinor: amount,
        currency,
        requestedById: ctx.membershipId,
        snapshot,
      });
      if (check.allowed && check.basis.roleKey !== UNLIMITED_ROLE_KEY) approvers.push({ memberId, basis: check.basis });
    }
    if (approvers.length) return { approvers, ownerFallback: false };
    const owners = await tx.membership.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        id: { not: ctx.membershipId },
        roles: { some: { role: { key: UNLIMITED_ROLE_KEY } } },
      },
      select: { id: true, roles: { where: { role: { key: UNLIMITED_ROLE_KEY } }, select: { role: { select: { id: true } } } } },
    });
    return {
      approvers: owners.map((o) => ({
        memberId: o.id,
        basis: { roleId: o.roles[0].role.id, roleKey: UNLIMITED_ROLE_KEY, ruleId: null, version: 0, maxAmountMinor: null, currency },
      })),
      ownerFallback: true,
    };
  }

  async visible(tx: Tx, ctx: TenantContext, id: string): Promise<BudgetRow> {
    const scope = await campaignScopeWhere(tx, ctx);
    const b = await tx.campaignBudget.findFirst({
      where: { organizationId: ctx.organizationId, id, campaign: scope },
      include: BUDGET_INCLUDE,
    });
    if (!b) throw notFound('Budget');
    return b;
  }

  async visibleCampaign(tx: Tx, ctx: TenantContext, campaignId: string) {
    const scope = await campaignScopeWhere(tx, ctx);
    const c = await tx.campaign.findFirst({
      where: { AND: [{ organizationId: ctx.organizationId, id: campaignId }, scope] },
      select: { id: true, code: true, status: true, ownerId: true, type: true },
    });
    if (!c) throw notFound('Campaign');
    return c;
  }
}

/** The figures recorded in the audit log. */
function summary(b: CampaignBudget) {
  return {
    number: b.number,
    kind: b.kind,
    type: b.type,
    currency: b.currency,
    requestedDailyMinor: b.requestedDailyMinor?.toString() ?? null,
    requestedTotalMinor: b.requestedTotalMinor.toString(),
    approvedDailyMinor: b.approvedDailyMinor?.toString() ?? null,
    approvedTotalMinor: b.approvedTotalMinor?.toString() ?? null,
    startDate: ymd(b.startDate),
    endDate: ymd(b.endDate),
    status: b.status,
  };
}

async function notifyOne(
  tx: Tx,
  ctx: TenantContext,
  memberId: string | null,
  n: { kind: string; title: string; body: string | null; budget: CampaignBudget },
) {
  if (!memberId || memberId === ctx.membershipId) return;
  await notify(tx, {
    organizationId: ctx.organizationId,
    memberId,
    kind: n.kind,
    title: n.title,
    body: n.body,
    link: `/campaigns/${n.budget.campaignId}`,
    entityType: 'campaign',
    entityId: n.budget.campaignId,
    dedupeKey: `budget:${n.budget.id}:${n.kind}`,
  });
}
