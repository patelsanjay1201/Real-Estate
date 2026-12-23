import type { BudgetSettings, CampaignBudget } from '@reos/db';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { todayIn, ymd } from '../campaigns/campaign-rules';
import type { BudgetInForce, DaySpend } from './budget-rules';

/** The settings an organization starts with (ADR 0036). */
export const DEFAULT_BUDGET_SETTINGS = {
  thresholds: [80, 100],
  dailyOverPlanPercent: 20,
  safetyBufferPercent: 5,
  autoPause: false,
  applyWithinMinutes: 60,
  notifyApprovers: true,
  email: true,
};
export type BudgetSettingsView = typeof DEFAULT_BUDGET_SETTINGS & { version: number; updatedAt: Date | null };

export async function loadSettings(tx: Tx, organizationId: string): Promise<BudgetSettingsView> {
  const s: BudgetSettings | null = await tx.budgetSettings.findUnique({ where: { organizationId } });
  if (!s) return { ...DEFAULT_BUDGET_SETTINGS, version: 0, updatedAt: null };
  return {
    thresholds: s.thresholds,
    dailyOverPlanPercent: s.dailyOverPlanPercent,
    safetyBufferPercent: s.safetyBufferPercent,
    autoPause: s.autoPause,
    applyWithinMinutes: s.applyWithinMinutes,
    notifyApprovers: s.notifyApprovers,
    email: s.email,
    version: s.version,
    updatedAt: s.updatedAt,
  };
}

export async function orgToday(tx: Tx, organizationId: string, now = new Date()) {
  const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { timezone: true, currency: true } });
  return { today: todayIn(org.timezone, now), currency: org.currency, timezone: org.timezone };
}

/** An approved budget row in the shape the pure rules use. */
export function inForce(b: CampaignBudget): BudgetInForce {
  return {
    id: b.id,
    type: b.type,
    currency: b.currency,
    approvedDailyMinor: b.approvedDailyMinor,
    approvedTotalMinor: b.approvedTotalMinor ?? 0n,
    startDate: ymd(b.startDate)!,
    endDate: ymd(b.endDate)!,
  };
}

export async function daySpend(tx: Tx, organizationId: string, campaignId: string): Promise<DaySpend[]> {
  const rows = await tx.campaignSpend.findMany({
    where: { organizationId, campaignId },
    select: { spendDate: true, amountMinor: true, currency: true },
    orderBy: { spendDate: 'asc' },
  });
  // Several sources on one day are added: each source is its own figure, never the same spend twice.
  const byDay = new Map<string, DaySpend>();
  for (const r of rows) {
    const date = ymd(r.spendDate)!;
    const k = `${date}:${r.currency}`;
    const prev = byDay.get(k);
    byDay.set(k, { date, currency: r.currency, amountMinor: (prev?.amountMinor ?? 0n) + r.amountMinor });
  }
  return [...byDay.values()];
}

export const currentBudget = (tx: Tx, organizationId: string, campaignId: string) =>
  tx.campaignBudget.findFirst({ where: { organizationId, campaignId, status: 'APPROVED' } });

/** Locks the campaign row, so budget changes, spend and status changes on one campaign happen one at a time. */
export async function lockCampaign(tx: Tx, organizationId: string, campaignId: string) {
  await tx.$queryRaw`SELECT id FROM campaigns WHERE organization_id = ${organizationId}::uuid AND id = ${campaignId}::uuid FOR UPDATE`;
}

/**
 * Pauses a running campaign in this app, recorded as done by the system. Ad platforms are not connected
 * yet, so the caller's notice must tell people to pause it in Ads Manager too.
 */
export async function pauseCampaign(tx: Tx, audit: AuditService, organizationId: string, campaignId: string, reason: string) {
  const c = await tx.campaign.findFirst({ where: { organizationId, id: campaignId }, select: { status: true } });
  if (!c || c.status !== 'ACTIVE') return false;
  await tx.campaign.update({
    where: { id: campaignId },
    data: { status: 'PAUSED', statusChangedAt: new Date(), version: { increment: 1 } },
  });
  await audit.record(
    tx,
    { organizationId },
    {
      action: 'campaign.auto_paused',
      entityType: 'campaign',
      entityId: campaignId,
      before: { status: 'ACTIVE' },
      after: { status: 'PAUSED', reason },
    },
    'SYSTEM',
  );
  return true;
}
