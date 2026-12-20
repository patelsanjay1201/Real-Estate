import { Injectable } from '@nestjs/common';
import type { Tx } from '../../infrastructure/prisma/prisma.service';

/** What can need an approval limit. Budgets arrive with Milestone M3; the limits can be set before that. */
export const APPROVAL_ACTIONS = {
  budget: 'Campaign budgets',
} as const;
export type ApprovalAction = keyof typeof APPROVAL_ACTIONS;
export const isApprovalAction = (a: string): a is ApprovalAction => Object.prototype.hasOwnProperty.call(APPROVAL_ACTIONS, a);

/** The Owner role may always approve any amount; no rule is needed or allowed for it. */
export const UNLIMITED_ROLE_KEY = 'org_owner';

export interface SnapshotRule {
  ruleId: string;
  roleId: string;
  roleKey: string;
  version: number;
  /** Minor units as a string; null means no limit. */
  maxAmountMinor: string | null;
  currency: string;
}

/** The rules in force when a request was made, stored on the request (ADR 0032). */
export interface RuleSnapshot {
  action: string;
  takenAt: string;
  rules: SnapshotRule[];
}

/** The rule a decision relied on, stored on the decision. */
export interface DecisionBasis {
  roleId: string;
  roleKey: string;
  /** Null for the Owner, who needs no rule. */
  ruleId: string | null;
  version: number;
  maxAmountMinor: string | null;
  currency: string;
}

export type LimitCheck =
  | { allowed: true; basis: DecisionBasis; atRequest: DecisionBasis | null }
  | { allowed: false; code: 'SELF_APPROVAL' | 'MEMBER_INACTIVE' | 'NO_LIMIT' | 'OVER_LIMIT' | 'OVER_LIMIT_AT_REQUEST'; reason: string };

export interface CheckInput {
  organizationId: string;
  action: ApprovalAction;
  /** Who would decide. */
  memberId: string;
  amountMinor: bigint;
  currency: string;
  /** Who asked; the decider must be someone else. */
  requestedById?: string | null;
  /** The rules in force when the request was made. The decider must be within both those and today's. */
  snapshot?: RuleSnapshot | null;
}

const covers = (limit: string | null, amount: bigint) => limit === null || BigInt(limit) >= amount;
/** The widest of a member's limits: no limit beats any amount. */
const widest = (a: DecisionBasis | null, b: DecisionBasis): DecisionBasis =>
  !a ? b : a.maxAmountMinor === null ? a : b.maxAmountMinor === null ? b : BigInt(b.maxAmountMinor) > BigInt(a.maxAmountMinor) ? b : a;

/**
 * Approval limits by role (ADR 0032). check() answers whether a member may decide a request of a given
 * amount and returns the rule it relied on, to store with the decision. A member's limit is the widest
 * of their roles' limits in the same currency; the Owner has no limit. When the request carries a
 * snapshot of the rules from when it was made, the stricter of then and now applies, so lowering a
 * limit takes effect on requests already waiting and raising one does not widen what they were sent for.
 */
@Injectable()
export class ApprovalLimits {
  async snapshot(tx: Tx, organizationId: string, action: ApprovalAction, now = new Date()): Promise<RuleSnapshot> {
    const rules = await tx.approvalRule.findMany({
      where: { organizationId, action, active: true },
      include: { role: { select: { key: true } } },
      orderBy: { roleId: 'asc' },
    });
    return {
      action,
      takenAt: now.toISOString(),
      rules: rules.map((r) => ({
        ruleId: r.id,
        roleId: r.roleId,
        roleKey: r.role.key,
        version: r.version,
        maxAmountMinor: r.maxAmountMinor === null ? null : r.maxAmountMinor.toString(),
        currency: r.currency,
      })),
    };
  }

  async check(tx: Tx, c: CheckInput): Promise<LimitCheck> {
    if (c.requestedById && c.requestedById === c.memberId) {
      return { allowed: false, code: 'SELF_APPROVAL', reason: 'Someone other than the person who asked must decide' };
    }
    const member = await tx.membership.findFirst({
      where: { id: c.memberId, organizationId: c.organizationId },
      select: { status: true, roles: { select: { role: { select: { id: true, key: true } } } } },
    });
    if (!member || member.status !== 'ACTIVE') return { allowed: false, code: 'MEMBER_INACTIVE', reason: 'The member is not active' };
    const roles = member.roles.map((r) => r.role);
    const owner = roles.find((r) => r.key === UNLIMITED_ROLE_KEY);
    const ownerBasis = owner
      ? { roleId: owner.id, roleKey: owner.key, ruleId: null, version: 0, maxAmountMinor: null, currency: c.currency }
      : null;

    const now = await this.snapshot(tx, c.organizationId, c.action);
    const current = ownerBasis ?? this.best(now.rules, roles, c.currency);
    if (!current) return { allowed: false, code: 'NO_LIMIT', reason: 'None of your roles may approve this' };
    if (!covers(current.maxAmountMinor, c.amountMinor)) {
      return { allowed: false, code: 'OVER_LIMIT', reason: 'The amount is above what your role may approve' };
    }
    let atRequest: DecisionBasis | null = null;
    if (c.snapshot) {
      atRequest = ownerBasis ?? this.best(c.snapshot.rules, roles, c.currency);
      if (!atRequest || !covers(atRequest.maxAmountMinor, c.amountMinor)) {
        return {
          allowed: false,
          code: 'OVER_LIMIT_AT_REQUEST',
          reason: 'The amount is above what your role could approve when this was requested',
        };
      }
    }
    return { allowed: true, basis: current, atRequest };
  }

  private best(rules: SnapshotRule[], roles: { id: string; key: string }[], currency: string): DecisionBasis | null {
    let out: DecisionBasis | null = null;
    for (const r of rules) {
      if (r.currency !== currency || !roles.some((x) => x.id === r.roleId)) continue;
      out = widest(out, {
        roleId: r.roleId,
        roleKey: r.roleKey,
        ruleId: r.ruleId,
        version: r.version,
        maxAmountMinor: r.maxAmountMinor,
        currency: r.currency,
      });
    }
    return out;
  }
}
