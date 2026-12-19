import { Injectable } from '@nestjs/common';
import { businessRule, notFound } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import * as D from './organization.dto';

/**
 * Organization hierarchy: Organization > Company > Branch > Department > Team.
 * Every query filters by organizationId; RLS enforces the same rule underneath.
 * Composite foreign keys (organization_id, parent_id) stop a child from pointing
 * at a parent in another organization.
 */
@Injectable()
export class OrganizationService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  getOrganization(ctx: TenantContext) {
    return this.db.tenant(
      ctx,
      async (tx) => (await tx.organization.findUnique({ where: { id: ctx.organizationId } })) ?? Promise.reject(notFound('Organization')),
    );
  }

  updateOrganization(ctx: TenantContext, dto: D.UpdateOrganizationDto) {
    if (dto.timezone && !isValidTimezone(dto.timezone)) throw businessRule('INVALID_TIMEZONE', `Unknown timezone ${dto.timezone}`);
    return this.db.tenant(ctx, async (tx) => {
      const before = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId } });
      const start = dto.workdayStartMinute ?? before.workdayStartMinute;
      const end = dto.workdayEndMinute ?? before.workdayEndMinute;
      if (start >= end) throw businessRule('INVALID_WORKDAY', 'The working day must end after it starts');
      const after = await tx.organization.update({ where: { id: ctx.organizationId }, data: dto });
      await this.audit.record(tx, ctx, {
        action: 'organization.updated',
        entityType: 'organization',
        entityId: after.id,
        before: pick(before, dto),
        after: dto,
      });
      return after;
    });
  }

  // Companies
  listCompanies(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) => tx.company.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { name: 'asc' } }));
  }
  createCompany(ctx: TenantContext, dto: D.CreateCompanyDto) {
    return this.created(ctx, 'company', (tx) => tx.company.create({ data: { ...dto, organizationId: ctx.organizationId } }));
  }
  updateCompany(ctx: TenantContext, id: string, dto: D.UpdateCompanyDto) {
    return this.updated(
      ctx,
      'company',
      id,
      (tx) => tx.company.findFirst({ where: { id, organizationId: ctx.organizationId } }),
      (tx) => tx.company.update({ where: { id }, data: { ...dto, version: { increment: 1 } } }),
      dto,
    );
  }

  // Branches
  listBranches(ctx: TenantContext, companyId?: string) {
    return this.db.tenant(ctx, (tx) =>
      tx.branch.findMany({ where: { organizationId: ctx.organizationId, companyId }, orderBy: { name: 'asc' } }),
    );
  }
  createBranch(ctx: TenantContext, dto: D.CreateBranchDto) {
    return this.created(ctx, 'branch', (tx) => tx.branch.create({ data: { ...dto, organizationId: ctx.organizationId } }));
  }
  updateBranch(ctx: TenantContext, id: string, dto: D.UpdateBranchDto) {
    return this.updated(
      ctx,
      'branch',
      id,
      (tx) => tx.branch.findFirst({ where: { id, organizationId: ctx.organizationId } }),
      (tx) => tx.branch.update({ where: { id }, data: { ...dto, version: { increment: 1 } } }),
      dto,
    );
  }

  // Departments
  listDepartments(ctx: TenantContext, branchId?: string) {
    return this.db.tenant(ctx, (tx) =>
      tx.department.findMany({ where: { organizationId: ctx.organizationId, branchId }, orderBy: { name: 'asc' } }),
    );
  }
  createDepartment(ctx: TenantContext, dto: D.CreateDepartmentDto) {
    return this.created(ctx, 'department', (tx) => tx.department.create({ data: { ...dto, organizationId: ctx.organizationId } }));
  }
  updateDepartment(ctx: TenantContext, id: string, dto: D.UpdateDepartmentDto) {
    return this.updated(
      ctx,
      'department',
      id,
      (tx) => tx.department.findFirst({ where: { id, organizationId: ctx.organizationId } }),
      (tx) => tx.department.update({ where: { id }, data: { ...dto, version: { increment: 1 } } }),
      dto,
    );
  }

  // Teams
  listTeams(ctx: TenantContext, departmentId?: string) {
    return this.db.tenant(ctx, (tx) =>
      tx.team.findMany({
        where: { organizationId: ctx.organizationId, departmentId },
        orderBy: { name: 'asc' },
        include: { manager: { select: { user: { select: { fullName: true } } } } },
      }),
    );
  }
  createTeam(ctx: TenantContext, dto: D.CreateTeamDto) {
    return this.created(ctx, 'team', async (tx) => {
      if (dto.managerId) await this.assertMember(tx, ctx, dto.managerId);
      return tx.team.create({ data: { ...dto, organizationId: ctx.organizationId } });
    });
  }
  updateTeam(ctx: TenantContext, id: string, dto: D.UpdateTeamDto) {
    return this.updated(
      ctx,
      'team',
      id,
      (tx) => tx.team.findFirst({ where: { id, organizationId: ctx.organizationId } }),
      async (tx) => {
        if (dto.managerId) await this.assertMember(tx, ctx, dto.managerId);
        return tx.team.update({ where: { id }, data: { ...dto, version: { increment: 1 } } });
      },
      dto,
    );
  }

  /** Team membership drives TEAM data scope: a manager sees the leads of their team's members. */
  listTeamMembers(ctx: TenantContext, teamId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.findTeam(tx, ctx, teamId);
      return tx.teamMember.findMany({
        where: { organizationId: ctx.organizationId, teamId },
        select: { membershipId: true, membership: { select: { user: { select: { fullName: true, email: true } } } } },
      });
    });
  }
  addTeamMember(ctx: TenantContext, teamId: string, membershipId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.findTeam(tx, ctx, teamId);
      const m = await tx.membership.findFirst({ where: { id: membershipId, organizationId: ctx.organizationId, status: 'ACTIVE' } });
      if (!m) throw businessRule('INVALID_MEMBER', 'Only an active member of this organization can join a team');
      await tx.teamMember.upsert({
        where: { organizationId_teamId_membershipId: { organizationId: ctx.organizationId, teamId, membershipId } },
        create: { organizationId: ctx.organizationId, teamId, membershipId },
        update: {},
      });
      await this.audit.record(tx, ctx, { action: 'team.member_added', entityType: 'team', entityId: teamId, after: { membershipId } });
    });
  }
  removeTeamMember(ctx: TenantContext, teamId: string, membershipId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.findTeam(tx, ctx, teamId);
      const { count } = await tx.teamMember.deleteMany({ where: { organizationId: ctx.organizationId, teamId, membershipId } });
      if (!count) throw notFound('Team member');
      await this.audit.record(tx, ctx, { action: 'team.member_removed', entityType: 'team', entityId: teamId, before: { membershipId } });
    });
  }
  private async findTeam(tx: Tx, ctx: TenantContext, id: string) {
    const t = await tx.team.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!t) throw notFound('Team');
    return t;
  }

  private async assertMember(tx: Tx, ctx: TenantContext, membershipId: string) {
    const m = await tx.membership.findFirst({ where: { id: membershipId, organizationId: ctx.organizationId, status: 'ACTIVE' } });
    if (!m) throw businessRule('INVALID_MANAGER', 'Manager must be an active member of this organization');
  }

  private created<T extends { id: string }>(ctx: TenantContext, entityType: string, create: (tx: Tx) => Promise<T>) {
    return this.db.tenant(ctx, async (tx) => {
      const row = await create(tx);
      await this.audit.record(tx, ctx, { action: `${entityType}.created`, entityType, entityId: row.id, after: row });
      return row;
    });
  }

  private updated<T extends { id: string }>(
    ctx: TenantContext,
    entityType: string,
    id: string,
    find: (tx: Tx) => Promise<T | null>,
    update: (tx: Tx) => Promise<T>,
    dto: object,
  ) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await find(tx);
      if (!before) throw notFound(entityType);
      const after = await update(tx);
      await this.audit.record(tx, ctx, {
        action: `${entityType}.updated`,
        entityType,
        entityId: id,
        before: pick(before, dto),
        after: dto,
      });
      return after;
    });
  }
}

function pick(row: object, dto: object) {
  const r = row as Record<string, unknown>;
  return Object.fromEntries(Object.keys(dto).map((k) => [k, r[k]]));
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
