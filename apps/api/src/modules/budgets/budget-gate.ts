import type { CampaignType } from '@reos/db';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { currentBudget, daySpend, inForce, loadSettings } from './budget-common';
import { spentWithin } from './budget-rules';

/**
 * Whether a campaign may be started or resumed, as far as its budget goes (ADR 0036). Null when it may,
 * otherwise the problem. Called by the campaign service under the campaign row lock.
 *
 * - A paid campaign needs an approved budget.
 * - A lowered budget past its deadline must first be confirmed as applied in Ads Manager.
 * - With auto-pause on, a campaign whose spend reached the safety buffer needs a larger approved budget.
 */
export async function activationProblem(
  tx: Tx,
  c: { organizationId: string; campaignId: string; type: CampaignType },
  now = new Date(),
): Promise<{ code: string; message: string } | null> {
  const budget = await currentBudget(tx, c.organizationId, c.campaignId);
  if (!budget) {
    return c.type === 'PAID' ? { code: 'BUDGET_REQUIRED', message: 'A paid campaign needs an approved budget before it starts' } : null;
  }
  const missed =
    budget.kind === 'REDUCTION' &&
    !budget.appliedAt &&
    ((!!budget.applyDueAt && budget.applyDueAt <= now) ||
      (await tx.budgetAlert.count({ where: { organizationId: c.organizationId, budgetId: budget.id, key: 'not_applied' } })) > 0);
  if (missed) {
    return {
      code: 'LOWER_BUDGET_NOT_APPLIED',
      message: 'Lower the budget in Ads Manager and confirm it on the Budget card before starting the campaign again',
    };
  }
  const settings = await loadSettings(tx, c.organizationId);
  if (settings.autoPause) {
    const b = inForce(budget);
    const { spent } = spentWithin(b, await daySpend(tx, c.organizationId, c.campaignId));
    const limit = (b.approvedTotalMinor * BigInt(100 - settings.safetyBufferPercent)) / 100n;
    if (spent >= limit) {
      return {
        code: 'BUDGET_USED_UP',
        message: 'Spend has reached the safety buffer of the approved budget; get a larger budget approved first',
      };
    }
  }
  return null;
}
