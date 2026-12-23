import { Injectable } from '@nestjs/common';
import { staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { loadSettings } from './budget-common';
import type { BudgetSettingsDto } from './budgets.dto';

/** Budget alert thresholds, the safety buffer, auto-pause and the deadline for applying a lowered budget (ADR 0036). */
@Injectable()
export class BudgetSettingsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  get(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) => loadSettings(tx, ctx.organizationId));
  }

  set(ctx: TenantContext, dto: BudgetSettingsDto, expectedVersion?: number) {
    const thresholds = [...new Set(dto.thresholds)].sort((a, b) => a - b);
    return this.db.tenant(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM budget_settings WHERE organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const before = await loadSettings(tx, ctx.organizationId);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      const data = {
        thresholds,
        dailyOverPlanPercent: dto.dailyOverPlanPercent,
        safetyBufferPercent: dto.safetyBufferPercent,
        autoPause: dto.autoPause,
        applyWithinMinutes: dto.applyWithinMinutes,
        notifyApprovers: dto.notifyApprovers,
        email: dto.email,
        updatedById: ctx.membershipId,
      };
      await tx.budgetSettings.upsert({
        where: { organizationId: ctx.organizationId },
        create: { organizationId: ctx.organizationId, ...data, version: 1 },
        update: { ...data, version: { increment: 1 } },
      });
      const after = await loadSettings(tx, ctx.organizationId);
      const strip = (v: typeof before) => ({ ...v, version: undefined, updatedAt: undefined });
      await this.audit.record(tx, ctx, {
        action: 'budget_settings.updated',
        entityType: 'budget_settings',
        entityId: ctx.organizationId,
        before: strip(before),
        after: strip(after),
      });
      return after;
    });
  }
}
