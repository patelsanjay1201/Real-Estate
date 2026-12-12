import { Injectable } from '@nestjs/common';
import { PipelineStage } from '@reos/db';
import { businessRule, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { UpdateStageDto } from './leads.dto';

export type StageWithNext = PipelineStage & { next: string[] };

@Injectable()
export class PipelineService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) => this.stages(tx, ctx));
  }

  /** All stages in order, each with the keys of the stages a lead may be moved to by hand. */
  async stages(tx: Tx, ctx: TenantContext): Promise<StageWithNext[]> {
    const [stages, transitions] = await Promise.all([
      tx.pipelineStage.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { position: 'asc' } }),
      tx.pipelineTransition.findMany({ where: { organizationId: ctx.organizationId } }),
    ]);
    const keyById = new Map(stages.map((s) => [s.id, s.key]));
    return stages.map((s) => ({
      ...s,
      next: transitions.filter((t) => t.fromStageId === s.id).map((t) => keyById.get(t.toStageId)!),
    }));
  }

  /**
   * Renames a stage, changes the fields it requires, or replaces its allowed moves.
   * Stages run by other modules (booking onward) cannot be given manual moves in or out.
   */
  update(ctx: TenantContext, key: string, dto: UpdateStageDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const all = await this.stages(tx, ctx);
      const stage = all.find((s) => s.key === key);
      if (!stage) throw notFound('Pipeline stage');
      if (expectedVersion !== undefined && stage.version !== expectedVersion) throw staleVersion();
      if (dto.next) {
        const byKey = new Map(all.map((s) => [s.key, s]));
        if (stage.systemControlled && dto.next.length) {
          throw businessRule(
            'STAGE_SYSTEM_CONTROLLED',
            `${stage.name} is managed by another module; leads cannot be moved out of it by hand`,
          );
        }
        for (const k of dto.next) {
          const target = byKey.get(k);
          if (!target) throw businessRule('UNKNOWN_STAGE', `There is no stage "${k}"`);
          if (target.id === stage.id) throw businessRule('INVALID_TRANSITION', 'A stage cannot move to itself');
          if (target.systemControlled) {
            throw businessRule(
              'STAGE_SYSTEM_CONTROLLED',
              `${target.name} is managed by another module; leads cannot be moved into it by hand`,
            );
          }
        }
        await tx.pipelineTransition.deleteMany({ where: { organizationId: ctx.organizationId, fromStageId: stage.id } });
        await tx.pipelineTransition.createMany({
          data: [...new Set(dto.next)].map((k) => ({
            organizationId: ctx.organizationId,
            fromStageId: stage.id,
            toStageId: byKey.get(k)!.id,
          })),
        });
      }
      await tx.pipelineStage.update({
        where: { id: stage.id },
        data: {
          name: dto.name,
          requiredFields: dto.requiredFields ? [...new Set(dto.requiredFields)] : undefined,
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'pipeline.stage_updated',
        entityType: 'pipeline_stage',
        entityId: stage.id,
        before: { name: stage.name, requiredFields: stage.requiredFields, next: stage.next },
        after: dto,
      });
      return (await this.stages(tx, ctx)).find((s) => s.key === key)!;
    });
  }
}
