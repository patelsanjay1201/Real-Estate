import { Injectable } from '@nestjs/common';
import { businessRule, notFound } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, type Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { APPROVAL_ACTIONS, isApprovalAction, UNLIMITED_ROLE_KEY, type ApprovalAction } from './approval-limits';
import type { SetApprovalRulesDto } from './approvals.dto';

const RULE_INCLUDE = { role: { select: { id: true, key: true, name: true } } } as const;

/** Setting approval limits (ADR 0032). A change is a new version of the role's rule; old versions stay. */
@Injectable()
export class ApprovalRulesService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { currency: true } });
      const out = [];
      for (const action of Object.keys(APPROVAL_ACTIONS) as ApprovalAction[]) out.push(await this.view(tx, ctx, action, org.currency));
      return out;
    });
  }

  set(ctx: TenantContext, action: string, dto: SetApprovalRulesDto) {
    if (!isApprovalAction(action)) throw notFound('Approval action');
    const ids = dto.limits.map((l) => l.roleId);
    if (new Set(ids).size !== ids.length) throw businessRule('DUPLICATE_ROLE', 'Each role can have only one limit');
    return this.db.tenant(ctx, async (tx) => {
      // One change at a time per organization, so versions never collide.
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { currency: true } });
      const roles = await tx.role.findMany({
        where: { organizationId: ctx.organizationId, id: { in: ids } },
        select: { id: true, key: true },
      });
      if (roles.length !== ids.length) throw businessRule('UNKNOWN_ROLE', 'One of the roles does not exist in this organization');
      if (roles.some((r) => r.key === UNLIMITED_ROLE_KEY)) {
        throw businessRule('OWNER_ALWAYS_UNLIMITED', 'The Owner may always approve any amount; it needs no limit');
      }
      const active = await tx.approvalRule.findMany({ where: { organizationId: ctx.organizationId, action, active: true } });
      const now = new Date();
      const before = active.map((r) => ({ roleId: r.roleId, maxAmountMinor: r.maxAmountMinor?.toString() ?? null, version: r.version }));
      let changed = 0;
      // Roles left out lose their limit.
      for (const r of active.filter((r) => !ids.includes(r.roleId))) {
        await tx.approvalRule.update({ where: { id: r.id }, data: { active: false, retiredAt: now } });
        changed++;
      }
      for (const l of dto.limits) {
        const max = l.maxAmountMinor === null ? null : BigInt(l.maxAmountMinor);
        const old = active.find((r) => r.roleId === l.roleId);
        if (old && old.maxAmountMinor === max && old.currency === org.currency) continue;
        if (old) await tx.approvalRule.update({ where: { id: old.id }, data: { active: false, retiredAt: now } });
        const last = await tx.approvalRule.aggregate({
          where: { organizationId: ctx.organizationId, action, roleId: l.roleId },
          _max: { version: true },
        });
        await tx.approvalRule.create({
          data: {
            organizationId: ctx.organizationId,
            action,
            roleId: l.roleId,
            maxAmountMinor: max,
            currency: org.currency,
            version: (last._max.version ?? 0) + 1,
            createdById: ctx.membershipId,
          },
        });
        changed++;
      }
      const view = await this.view(tx, ctx, action, org.currency);
      if (changed) {
        await this.audit.record(tx, ctx, {
          action: 'approval_rules.updated',
          entityType: 'approval_rules',
          entityId: ctx.organizationId,
          before: { action, rules: before },
          after: {
            action,
            rules: view.rules.map((r) => ({ roleId: r.role.id, maxAmountMinor: r.maxAmountMinor, version: r.version })),
          },
        });
      }
      return view;
    });
  }

  private async view(tx: Tx, ctx: TenantContext, action: ApprovalAction, currency: string) {
    const rules = await tx.approvalRule.findMany({
      where: { organizationId: ctx.organizationId, action, active: true },
      include: RULE_INCLUDE,
      orderBy: { roleId: 'asc' },
    });
    return {
      action,
      label: APPROVAL_ACTIONS[action],
      currency,
      ownerUnlimited: true,
      rules: rules.map((r) => ({
        id: r.id,
        role: r.role,
        maxAmountMinor: r.maxAmountMinor === null ? null : r.maxAmountMinor.toString(),
        currency: r.currency,
        version: r.version,
        createdAt: r.createdAt,
      })),
    };
  }
}
