import { Injectable } from '@nestjs/common';
import { Prisma, ProjectStatus } from '@reos/db';
import { businessRule, notFound } from '../../common/errors';
import { cursorArgs, toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import * as D from './inventory.dto';

const STATUS_ORDER: ProjectStatus[] = ['PLANNED', 'PRE_LAUNCH', 'LAUNCHED', 'READY_TO_MOVE', 'COMPLETED'];

/** Project status only moves forward (a launched project cannot go back to planned). */
export function assertProjectTransition(from: ProjectStatus, to: ProjectStatus) {
  if (STATUS_ORDER.indexOf(to) < STATUS_ORDER.indexOf(from)) {
    throw businessRule('INVALID_PROJECT_TRANSITION', `Project status cannot move from ${from} back to ${to}`);
  }
}

const toDate = (d?: string) => (d ? new Date(`${d}T00:00:00Z`) : undefined);

@Injectable()
export class ProjectsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(ctx: TenantContext, q: D.ProjectQuery) {
    const where: Prisma.ProjectWhereInput = {
      organizationId: ctx.organizationId,
      status: q.status,
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { city: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const rows = await this.db.tenant(ctx, (tx) => tx.project.findMany({ where, ...cursorArgs(q) }));
    return toPage(rows, q.limit, (r) => r);
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.find(tx, ctx, id));
  }

  create(ctx: TenantContext, dto: D.CreateProjectDto) {
    return this.db.tenant(ctx, async (tx) => {
      const p = await tx.project.create({
        data: { ...dto, possessionDate: toDate(dto.possessionDate), organizationId: ctx.organizationId },
      });
      await this.audit.record(tx, ctx, { action: 'project.created', entityType: 'project', entityId: p.id, after: dto });
      return p;
    });
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateProjectDto) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.find(tx, ctx, id);
      if (dto.status) assertProjectTransition(before.status, dto.status);
      const after = await tx.project.update({
        where: { id },
        data: { ...dto, possessionDate: toDate(dto.possessionDate), version: { increment: 1 } },
      });
      await this.audit.record(tx, ctx, {
        action: 'project.updated',
        entityType: 'project',
        entityId: id,
        before: { status: before.status, name: before.name },
        after: dto,
      });
      return after;
    });
  }

  // Towers
  listTowers(ctx: TenantContext, projectId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, projectId);
      return tx.tower.findMany({ where: { organizationId: ctx.organizationId, projectId }, orderBy: { name: 'asc' } });
    });
  }
  createTower(ctx: TenantContext, projectId: string, dto: D.CreateTowerDto) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, projectId);
      const t = await tx.tower.create({ data: { ...dto, projectId, organizationId: ctx.organizationId } });
      await this.audit.record(tx, ctx, { action: 'tower.created', entityType: 'tower', entityId: t.id, after: dto });
      return t;
    });
  }
  updateTower(ctx: TenantContext, id: string, dto: D.UpdateTowerDto) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await tx.tower.findFirst({ where: { id, organizationId: ctx.organizationId } });
      if (!before) throw notFound('Tower');
      const after = await tx.tower.update({ where: { id }, data: { ...dto, version: { increment: 1 } } });
      await this.audit.record(tx, ctx, {
        action: 'tower.updated',
        entityType: 'tower',
        entityId: id,
        before: { name: before.name, floors: before.floors },
        after: dto,
      });
      return after;
    });
  }

  // Unit types
  listUnitTypes(ctx: TenantContext, projectId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, projectId);
      return tx.unitType.findMany({ where: { organizationId: ctx.organizationId, projectId }, orderBy: { name: 'asc' } });
    });
  }
  createUnitType(ctx: TenantContext, projectId: string, dto: D.CreateUnitTypeDto) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, projectId);
      const t = await tx.unitType.create({ data: { ...dto, projectId, organizationId: ctx.organizationId } });
      await this.audit.record(tx, ctx, { action: 'unit_type.created', entityType: 'unit_type', entityId: t.id, after: dto });
      return t;
    });
  }
  updateUnitType(ctx: TenantContext, id: string, dto: D.UpdateUnitTypeDto) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await tx.unitType.findFirst({ where: { id, organizationId: ctx.organizationId } });
      if (!before) throw notFound('Unit type');
      const after = await tx.unitType.update({ where: { id }, data: { ...dto, version: { increment: 1 } } });
      await this.audit.record(tx, ctx, {
        action: 'unit_type.updated',
        entityType: 'unit_type',
        entityId: id,
        before: { name: before.name, category: before.category },
        after: dto,
      });
      return after;
    });
  }

  /** Unit counts by status and by unit type, for the project dashboard. */
  summary(ctx: TenantContext, projectId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, projectId);
      const byStatus = await tx.unit.groupBy({
        by: ['status'],
        where: { organizationId: ctx.organizationId, projectId },
        _count: { _all: true },
      });
      const byType = await tx.unit.groupBy({
        by: ['unitTypeId', 'status'],
        where: { organizationId: ctx.organizationId, projectId },
        _count: { _all: true },
      });
      const types = await tx.unitType.findMany({
        where: { organizationId: ctx.organizationId, projectId },
        select: { id: true, name: true },
      });
      const unpriced = await tx.unit.count({ where: { organizationId: ctx.organizationId, projectId, listPriceMinor: null } });
      const towers = await tx.tower.findMany({
        where: { organizationId: ctx.organizationId, projectId },
        select: { id: true, name: true, floors: true },
        orderBy: { name: 'asc' },
      });
      const byTower = await tx.unit.groupBy({
        by: ['towerId'],
        where: { organizationId: ctx.organizationId, projectId },
        _count: { _all: true },
      });
      const unitsIn = (towerId: string | null) => byTower.find((b) => b.towerId === towerId)?._count._all ?? 0;
      return {
        total: byStatus.reduce((n, s) => n + s._count._all, 0),
        unpriced,
        byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
        byUnitType: types.map((t) => ({
          unitTypeId: t.id,
          name: t.name,
          byStatus: Object.fromEntries(byType.filter((b) => b.unitTypeId === t.id).map((b) => [b.status, b._count._all])),
        })),
        /** Every tower, including ones with no units yet, and how many units each has. */
        towers: towers.map((t) => ({ towerId: t.id, name: t.name, floors: t.floors, units: unitsIn(t.id) })),
        /** Units not placed in any tower (villas, plots). */
        unitsWithoutTower: unitsIn(null),
      };
    });
  }

  async find(tx: Tx, ctx: TenantContext, id: string) {
    const p = await tx.project.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!p) throw notFound('Project');
    return p;
  }
}
