import { Injectable } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { businessRule, conflict, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { assignableMemberIds } from '../leads/lead-scope';
import { eligibleMemberWhere } from './assignment-engine';
import * as D from './assignment.dto';

const RULE_INCLUDE = {
  project: { select: { id: true, name: true } },
  members: {
    orderBy: { position: 'asc' },
    select: { membership: { select: { id: true, status: true, user: { select: { fullName: true } } } } },
  },
} satisfies Prisma.AssignmentRuleInclude;
type RuleRow = Prisma.AssignmentRuleGetPayload<{ include: typeof RULE_INCLUDE }>;

export interface RuleView {
  id: string;
  name: string;
  position: number;
  active: boolean;
  sources: string[];
  project: { id: string; name: string } | null;
  method: string;
  members: { id: string; fullName: string; eligible: boolean }[];
  assignedCount: number;
  lastAssignedAt: Date | null;
  lastMemberId: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const uniqueName = (e: unknown): never => {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    throw conflict('NAME_TAKEN', 'Another assignment rule already has this name');
  }
  throw e;
};

@Injectable()
export class AssignmentService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext): Promise<RuleView[]> {
    return this.db.tenant(ctx, async (tx) => {
      const rules = await tx.assignmentRule.findMany({
        where: { organizationId: ctx.organizationId },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        include: RULE_INCLUDE,
      });
      return this.views(tx, ctx, rules);
    });
  }

  get(ctx: TenantContext, id: string): Promise<RuleView> {
    return this.db.tenant(ctx, async (tx) => (await this.views(tx, ctx, [await this.find(tx, ctx, id)]))[0]);
  }

  /** Members the caller may put in a pool: active, able to work leads, within the caller's scope. */
  eligibleMembers(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const scope = await assignableMemberIds(tx, ctx);
      const rows = await tx.membership.findMany({
        where: {
          ...eligibleMemberWhere(ctx.organizationId, []),
          id: scope === 'any' ? undefined : { in: scope },
        },
        select: { id: true, user: { select: { fullName: true, email: true } } },
        orderBy: { user: { fullName: 'asc' } },
      });
      return rows.map((m) => ({ id: m.id, fullName: m.user.fullName, email: m.user.email }));
    });
  }

  create(ctx: TenantContext, dto: D.CreateAssignmentRuleDto): Promise<RuleView> {
    return this.db.tenant(ctx, async (tx) => {
      await this.checkProject(tx, ctx, dto.projectId);
      await this.checkMembers(tx, ctx, dto.memberIds);
      // Serialise rule creation per organization so two new rules never share a position.
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${'assignment_rules:' + ctx.organizationId}, 0))`;
      const last = await tx.assignmentRule.aggregate({ where: { organizationId: ctx.organizationId }, _max: { position: true } });
      const created = await tx.assignmentRule
        .create({
          data: {
            organizationId: ctx.organizationId,
            name: dto.name,
            position: (last._max.position ?? -1) + 1,
            active: dto.active ?? true,
            sources: dto.sources ?? [],
            projectId: dto.projectId ?? null,
            method: dto.method,
            createdById: ctx.membershipId,
          },
        })
        .catch(uniqueName);
      await tx.assignmentRuleMember.createMany({
        data: dto.memberIds.map((membershipId, position) => ({
          organizationId: ctx.organizationId,
          ruleId: created.id,
          membershipId,
          position,
        })),
      });
      const rule = await this.find(tx, ctx, created.id);
      await this.audit.record(tx, ctx, {
        action: 'assignment_rule.created',
        entityType: 'assignment_rule',
        entityId: rule.id,
        after: { ...dto },
      });
      return (await this.views(tx, ctx, [rule]))[0];
    });
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateAssignmentRuleDto, expectedVersion?: number): Promise<RuleView> {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      if (dto.projectId) await this.checkProject(tx, ctx, dto.projectId);
      if (dto.memberIds) {
        await this.checkMembers(tx, ctx, dto.memberIds);
        await tx.assignmentRuleMember.deleteMany({ where: { organizationId: ctx.organizationId, ruleId: id } });
        await tx.assignmentRuleMember.createMany({
          data: dto.memberIds.map((membershipId, position) => ({ organizationId: ctx.organizationId, ruleId: id, membershipId, position })),
        });
      }
      const after = await tx.assignmentRule
        .update({
          where: { id },
          data: {
            name: dto.name,
            sources: dto.sources,
            projectId: dto.projectId,
            method: dto.method,
            active: dto.active,
            version: { increment: 1 },
          },
          include: RULE_INCLUDE,
        })
        .catch(uniqueName);
      await this.audit.record(tx, ctx, {
        action:
          dto.active === false ? 'assignment_rule.disabled' : dto.active === true ? 'assignment_rule.enabled' : 'assignment_rule.updated',
        entityType: 'assignment_rule',
        entityId: id,
        before: {
          name: before.name,
          sources: before.sources,
          projectId: before.projectId,
          method: before.method,
          active: before.active,
          memberIds: before.members.map((m) => m.membership.id),
        },
        after: { ...dto },
      });
      return (await this.views(tx, ctx, [after]))[0];
    });
  }

  /** Sets the order rules are tried in. The list must name every rule exactly once. */
  reorder(ctx: TenantContext, dto: D.ReorderAssignmentRulesDto): Promise<RuleView[]> {
    return this.db.tenant(ctx, async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${'assignment_rules:' + ctx.organizationId}, 0))`;
      const rules = await tx.assignmentRule.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true } });
      const known = new Set(rules.map((r) => r.id));
      if (dto.ids.length !== known.size || dto.ids.some((i) => !known.has(i))) {
        throw businessRule('ORDER_MISMATCH', 'The new order must list every assignment rule exactly once; reload and try again');
      }
      for (const [position, ruleId] of dto.ids.entries()) {
        await tx.assignmentRule.update({ where: { id: ruleId }, data: { position, version: { increment: 1 } } });
      }
      await this.audit.record(tx, ctx, {
        action: 'assignment_rule.reordered',
        entityType: 'organization',
        entityId: ctx.organizationId,
        after: { ids: dto.ids },
      });
      const all = await tx.assignmentRule.findMany({
        where: { organizationId: ctx.organizationId },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        include: RULE_INCLUDE,
      });
      return this.views(tx, ctx, all);
    });
  }

  remove(ctx: TenantContext, id: string, expectedVersion?: number): Promise<void> {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      await tx.assignmentRule.delete({ where: { id } });
      await this.audit.record(tx, ctx, {
        action: 'assignment_rule.deleted',
        entityType: 'assignment_rule',
        entityId: id,
        before: { name: before.name, sources: before.sources, projectId: before.projectId, method: before.method },
      });
    });
  }

  private async views(tx: Tx, ctx: TenantContext, rules: RuleRow[]): Promise<RuleView[]> {
    const ids = [...new Set(rules.flatMap((r) => r.members.map((m) => m.membership.id)))];
    const eligible = new Set(
      (await tx.membership.findMany({ where: eligibleMemberWhere(ctx.organizationId, ids), select: { id: true } })).map((m) => m.id),
    );
    return rules.map((r) => ({
      id: r.id,
      name: r.name,
      position: r.position,
      active: r.active,
      sources: r.sources,
      project: r.project,
      method: r.method,
      members: r.members.map((m) => ({
        id: m.membership.id,
        fullName: m.membership.user.fullName,
        eligible: eligible.has(m.membership.id),
      })),
      assignedCount: r.assignedCount,
      lastAssignedAt: r.lastAssignedAt,
      lastMemberId: r.lastMemberId,
      version: r.version,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  private async find(tx: Tx, ctx: TenantContext, id: string): Promise<RuleRow> {
    const rule = await tx.assignmentRule.findFirst({ where: { id, organizationId: ctx.organizationId }, include: RULE_INCLUDE });
    if (!rule) throw notFound('Assignment rule');
    return rule;
  }

  private async lock(tx: Tx, ctx: TenantContext, id: string): Promise<RuleRow> {
    await tx.$queryRaw`SELECT id FROM assignment_rules WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    return this.find(tx, ctx, id);
  }

  private async checkProject(tx: Tx, ctx: TenantContext, projectId?: string | null) {
    if (!projectId) return;
    const p = await tx.project.findFirst({ where: { id: projectId, organizationId: ctx.organizationId }, select: { id: true } });
    if (!p) throw businessRule('UNKNOWN_PROJECT', 'The project does not exist');
  }

  /** Everyone in a pool must be able to take leads now, and be within the editor's own scope. */
  private async checkMembers(tx: Tx, ctx: TenantContext, ids: string[]) {
    const scope = await assignableMemberIds(tx, ctx);
    const ok = new Set(
      (await tx.membership.findMany({ where: eligibleMemberWhere(ctx.organizationId, ids), select: { id: true } })).map((m) => m.id),
    );
    const bad = ids.filter((i) => !ok.has(i) || (scope !== 'any' && !scope.includes(i)));
    if (bad.length) {
      throw businessRule('INVALID_ASSIGNEE', 'Everyone in the pool must be an active member within your scope who can work leads', {
        errors: bad.map((i) => `memberIds: ${i} cannot take leads`),
      });
    }
  }
}
