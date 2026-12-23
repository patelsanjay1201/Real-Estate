import { Injectable, Logger } from '@nestjs/common';
import type { CampaignBudget } from '@reos/db';
import { uuidv7 } from '../../common/uuid';
import { PrismaService, type Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { notify } from '../notifications/notify';
import { currentBudget, daySpend, inForce, loadSettings, pauseCampaign } from './budget-common';
import { dueAlerts, formatMinor } from './budget-rules';

const NOT_CONNECTED = 'Ad platforms are not connected to this app yet, so pause or change the campaign in Ads Manager too.';

/**
 * Budget alerts (ADR 0036). Each alert is raised once per budget version (a unique key per version) and
 * goes to the campaign owner, the requester and, if set, the approver, in the same transaction as the
 * spend or decision that caused it. The buffer and over-limit alerts pause the campaign here when the
 * organization switched auto-pause on; a lowered budget not confirmed as applied in time always pauses it.
 */
@Injectable()
export class BudgetAlertsService {
  private readonly logger = new Logger('BudgetAlerts');

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Raises the alerts the campaign's spend calls for. Returns the keys raised now. */
  async evaluate(tx: Tx, organizationId: string, campaignId: string, now = new Date()): Promise<string[]> {
    const budget = await currentBudget(tx, organizationId, campaignId);
    if (!budget) return [];
    const settings = await loadSettings(tx, organizationId);
    const raised: string[] = [];
    const rows = await daySpend(tx, organizationId, campaignId);
    for (const a of dueAlerts(inForce(budget), rows, settings)) {
      let action: string | null = null;
      if (a.pause && settings.autoPause) {
        if (!(await this.isNew(tx, budget, a.key))) continue;
        action = (await pauseCampaign(tx, this.audit, organizationId, campaignId, a.key)) ? 'paused' : null;
      } else if (!(await this.isNew(tx, budget, a.key))) continue;
      await this.record(tx, budget, a.key, a.title, { ...a.details, ...(action ? { action } : {}) });
      const body =
        a.kind === 'daily'
          ? `Spent ${formatMinor(a.details.dayMinor as string, budget.currency)} against a plan of ${formatMinor(a.details.planMinor as string, budget.currency)}.`
          : `Spent ${formatMinor(a.details.spentMinor as string, budget.currency)} of ${formatMinor(a.details.approvedTotalMinor as string, budget.currency)} approved.` +
            (action === 'paused' ? ` The campaign is now paused here. ${NOT_CONNECTED}` : '');
      await this.tell(tx, budget, settings, `budget.${a.kind}`, a.title, body, a.key);
      raised.push(a.key);
    }
    if (budget.kind === 'REDUCTION' && !budget.appliedAt && budget.applyDueAt && budget.applyDueAt <= now) {
      if (await this.isNew(tx, budget, 'not_applied')) {
        const paused = await pauseCampaign(tx, this.audit, organizationId, campaignId, 'not_applied');
        const title = 'The lowered budget was not confirmed as applied in time';
        await this.record(tx, budget, 'not_applied', title, {
          applyDueAt: budget.applyDueAt.toISOString(),
          ...(paused ? { action: 'paused' } : {}),
        });
        await this.tell(
          tx,
          budget,
          settings,
          'budget.not_applied',
          title,
          `${paused ? 'The campaign is now paused here. ' : ''}${NOT_CONNECTED} Then confirm the lower budget on the campaign's Budget card.`,
          'not_applied',
        );
        raised.push('not_applied');
      }
    }
    return raised;
  }

  /** The job: every organization with a budget in force or a lowered budget past its deadline. */
  async runAll(now = new Date()) {
    const orgs = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string }[]>`SELECT * FROM organizations_with_budget_work(${now})`,
    );
    let raised = 0;
    for (const { organization_id: organizationId } of orgs) {
      try {
        raised += await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
          const budgets = await tx.campaignBudget.findMany({ where: { organizationId, status: 'APPROVED' }, select: { campaignId: true } });
          let n = 0;
          for (const { campaignId } of budgets) {
            // One campaign at a time with spend entry and decisions; a campaign busy right now is checked next run.
            const locked = await tx.$queryRaw<{ id: string }[]>`
              SELECT id FROM campaigns WHERE organization_id = ${organizationId}::uuid AND id = ${campaignId}::uuid FOR UPDATE SKIP LOCKED`;
            if (!locked.length) continue;
            n += (await this.evaluate(tx, organizationId, campaignId, now)).length;
          }
          return n;
        });
      } catch (e) {
        this.logger.error(`Budget alerts failed for an organization: ${(e as Error).message}`);
      }
    }
    return { organizations: orgs.length, raised };
  }

  private async isNew(tx: Tx, b: CampaignBudget, key: string) {
    return !(await tx.budgetAlert.count({ where: { organizationId: b.organizationId, budgetId: b.id, key } }));
  }

  private async record(tx: Tx, b: CampaignBudget, key: string, title: string, details: Record<string, unknown>) {
    await tx.budgetAlert.createMany({
      data: {
        id: uuidv7(),
        organizationId: b.organizationId,
        campaignId: b.campaignId,
        budgetId: b.id,
        key,
        title,
        details: details as never,
      },
      skipDuplicates: true,
    });
  }

  private async tell(
    tx: Tx,
    b: CampaignBudget,
    settings: { notifyApprovers: boolean; email: boolean },
    kind: string,
    title: string,
    body: string,
    key: string,
  ) {
    const campaign = await tx.campaign.findFirstOrThrow({
      where: { organizationId: b.organizationId, id: b.campaignId },
      select: { ownerId: true, code: true },
    });
    const people = new Set(
      [campaign.ownerId, b.requestedById, settings.notifyApprovers ? b.decidedById : null].filter((m): m is string => !!m),
    );
    for (const memberId of people) {
      await notify(tx, {
        organizationId: b.organizationId,
        memberId,
        kind,
        title: `${campaign.code}: ${title}`,
        body,
        link: `/campaigns/${b.campaignId}`,
        entityType: 'campaign',
        entityId: b.campaignId,
        dedupeKey: `budget:${b.id}:${key}`,
        email: settings.email,
      });
    }
  }
}
