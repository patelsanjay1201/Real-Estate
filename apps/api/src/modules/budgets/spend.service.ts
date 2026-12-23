import { Injectable } from '@nestjs/common';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ymd } from '../campaigns/campaign-rules';
import { BudgetAlertsService } from './budget-alerts.service';
import { BudgetsService } from './budgets.service';
import { currentBudget, daySpend, inForce, loadSettings, lockCampaign, orgToday } from './budget-common';
import { addDays, pacing, spentWithin } from './budget-rules';
import type * as D from './budgets.dto';

const date = (d: string) => new Date(`${d}T00:00:00Z`);

/**
 * Ad spend per campaign and day (ADR 0036), entered by hand until the platforms are synced. A new figure
 * for a day replaces the old one, so a correction is never counted twice; every change is audited.
 * Amounts exclude GST and stay in the currency they were spent in.
 */
@Injectable()
export class SpendService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly budgets: BudgetsService,
    private readonly alerts: BudgetAlertsService,
  ) {}

  list(ctx: TenantContext, campaignId: string, q: D.SpendQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.budgets.visibleCampaign(tx, ctx, campaignId);
      const { today } = await orgToday(tx, ctx.organizationId);
      const to = q.to ?? today;
      const from = q.from ?? addDays(to, -92);
      if (from > to) throw businessRule('INVALID_DATES', 'from must be on or before to');
      if (from < addDays(to, -400)) throw businessRule('RANGE_TOO_LONG', 'Ask for at most 400 days at a time');
      return tx.campaignSpend.findMany({
        where: { organizationId: ctx.organizationId, campaignId, spendDate: { gte: date(from), lte: date(to) } },
        include: { enteredBy: { select: { id: true, user: { select: { fullName: true } } } } },
        orderBy: [{ spendDate: 'desc' }, { source: 'asc' }],
      });
    });
  }

  set(ctx: TenantContext, campaignId: string, dto: D.SetSpendDto, now = new Date()) {
    const dates = dto.entries.map((e) => e.date);
    if (new Set(dates).size !== dates.length) throw businessRule('DUPLICATE_DAY', 'Each day can appear once');
    return this.db.tenant(ctx, async (tx) => {
      await lockCampaign(tx, ctx.organizationId, campaignId);
      const campaign = await this.budgets.visibleCampaign(tx, ctx, campaignId);
      if (campaign.status === 'DRAFT') throw businessRule('CAMPAIGN_NOT_STARTED', 'A draft campaign has no spend yet');
      const { today, currency: orgCurrency } = await orgToday(tx, ctx.organizationId, now);
      if (dates.some((d) => d > today)) throw businessRule('FUTURE_DAY', 'Spend can only be entered for today or earlier');
      const budget = await currentBudget(tx, ctx.organizationId, campaignId);
      const changes: {
        date: string;
        before: { amountMinor: string; currency: string } | null;
        after: { amountMinor: string; currency: string };
      }[] = [];
      for (const e of dto.entries) {
        const currency = e.currency ?? budget?.currency ?? orgCurrency;
        const amount = BigInt(e.amountMinor);
        const old = await tx.campaignSpend.findUnique({
          where: {
            organizationId_campaignId_spendDate_source: {
              organizationId: ctx.organizationId,
              campaignId,
              spendDate: date(e.date),
              source: 'MANUAL',
            },
          },
        });
        if (old) {
          if (old.amountMinor === amount && old.currency === currency && (old.note ?? null) === (e.note ?? null)) continue;
          await tx.campaignSpend.update({
            where: { id: old.id },
            data: { amountMinor: amount, currency, note: e.note ?? null, enteredById: ctx.membershipId, version: { increment: 1 } },
          });
        } else {
          await tx.campaignSpend.create({
            data: {
              organizationId: ctx.organizationId,
              campaignId,
              spendDate: date(e.date),
              source: 'MANUAL',
              amountMinor: amount,
              currency,
              note: e.note ?? null,
              enteredById: ctx.membershipId,
            },
          });
        }
        changes.push({
          date: e.date,
          before: old ? { amountMinor: old.amountMinor.toString(), currency: old.currency } : null,
          after: { amountMinor: amount.toString(), currency },
        });
      }
      if (changes.length) {
        await this.audit.record(tx, ctx, {
          action: 'campaign_spend.updated',
          entityType: 'campaign',
          entityId: campaignId,
          before: changes.map((c) => ({ date: c.date, ...c.before })),
          after: changes.map((c) => ({ date: c.date, ...c.after })),
        });
      }
      const raised = await this.alerts.evaluate(tx, ctx.organizationId, campaignId, now);
      return { changed: changes.length, alertsRaised: raised };
    });
  }

  /** The budget in force, what is waiting, spend so far and pacing, and the latest alerts. */
  summary(ctx: TenantContext, campaignId: string, now = new Date()) {
    return this.db.tenant(ctx, async (tx) => {
      const campaign = await this.budgets.visibleCampaign(tx, ctx, campaignId);
      const { today } = await orgToday(tx, ctx.organizationId, now);
      const settings = await loadSettings(tx, ctx.organizationId);
      const current = await currentBudget(tx, ctx.organizationId, campaignId);
      const waiting = await tx.campaignBudget.findFirst({ where: { organizationId: ctx.organizationId, campaignId, status: 'REQUESTED' } });
      const rows = await daySpend(tx, ctx.organizationId, campaignId);
      const last = await tx.campaignSpend.findFirst({
        where: { organizationId: ctx.organizationId, campaignId },
        orderBy: { updatedAt: 'desc' },
        include: { enteredBy: { select: { id: true, user: { select: { fullName: true } } } } },
      });
      const alerts = await tx.budgetAlert.findMany({
        where: { organizationId: ctx.organizationId, campaignId },
        orderBy: { id: 'desc' },
        take: 20,
      });
      const b = current ? inForce(current) : null;
      const p = b ? pacing(b, rows, today) : null;
      const other = b ? spentWithin(b, rows).otherCurrency : 0;
      return {
        campaign,
        today,
        settings,
        current,
        waiting,
        pacing: p,
        otherCurrencyDays: other,
        lastEntry: last
          ? {
              at: last.updatedAt,
              by: last.enteredBy ? { id: last.enteredBy.id, fullName: last.enteredBy.user.fullName } : null,
              source: last.source,
            }
          : null,
        totalSpend: totalsByCurrency(rows),
        alerts,
        reductionDue:
          current && current.kind === 'REDUCTION' && !current.appliedAt
            ? { applyDueAt: current.applyDueAt, overdue: !!current.applyDueAt && current.applyDueAt <= now }
            : null,
        startDate: current ? ymd(current.startDate) : null,
      };
    });
  }
}

function totalsByCurrency(rows: { amountMinor: bigint; currency: string }[]) {
  const m = new Map<string, bigint>();
  for (const r of rows) m.set(r.currency, (m.get(r.currency) ?? 0n) + r.amountMinor);
  return [...m.entries()].map(([currency, amountMinor]) => ({ currency, amountMinor: amountMinor.toString() }));
}
