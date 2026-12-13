import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, Unit, UnitHold } from '@reos/db';
import { businessRule, conflict, forbidden, notFound, staleVersion } from '../../common/errors';
import { cursorArgs, toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService, recordMany } from '../audit/audit.service';
import * as D from './inventory.dto';
import { ProjectsService } from './projects.service';

const LOCKED: Unit['status'][] = ['RESERVED', 'BOOKED', 'SOLD'];
const AREA = /^\d{1,8}(\.\d{1,2})?$/;

export interface ImportRowError {
  row: number;
  field: string;
  message: string;
}

@Injectable()
export class UnitsService {
  private readonly maxHoldHours: number;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
    config: ConfigService,
  ) {
    this.maxHoldHours = Number(config.get('HOLD_MAX_HOURS') ?? 48);
  }

  /**
   * Holds expire lazily: before any read or hold attempt, active holds past their
   * expiry are closed and their units return to AVAILABLE. A background worker
   * will do the same on a schedule once BullMQ lands (see known issues).
   */
  async expireHolds(tx: Tx, ctx: TenantContext, unitIds?: string[]) {
    const due = await tx.$queryRaw<{ id: string; unit_id: string }[]>`
      SELECT id, unit_id FROM unit_holds
      WHERE organization_id = ${ctx.organizationId}::uuid AND status = 'ACTIVE' AND expires_at <= now()
      ${unitIds ? Prisma.sql`AND unit_id = ANY(${unitIds}::uuid[])` : Prisma.empty}
      FOR UPDATE SKIP LOCKED`;
    if (!due.length) return;
    const now = new Date();
    await tx.unitHold.updateMany({ where: { id: { in: due.map((d) => d.id) } }, data: { status: 'EXPIRED', releasedAt: now } });
    await tx.unit.updateMany({
      where: { organizationId: ctx.organizationId, id: { in: due.map((d) => d.unit_id) }, status: 'HELD' },
      data: { status: 'AVAILABLE', version: { increment: 1 } },
    });
    await recordMany(
      tx,
      { organizationId: ctx.organizationId, requestId: ctx.requestId },
      due.map((d) => ({ action: 'unit.hold_expired', entityType: 'unit', entityId: d.unit_id, after: { holdId: d.id } })),
      'SYSTEM',
    );
  }

  list(ctx: TenantContext, q: D.UnitQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.expireHolds(tx, ctx);
      const area: Prisma.DecimalFilter = {};
      if (q.minCarpetAreaSqft) area.gte = new Prisma.Decimal(q.minCarpetAreaSqft);
      if (q.maxCarpetAreaSqft) area.lte = new Prisma.Decimal(q.maxCarpetAreaSqft);
      const where: Prisma.UnitWhereInput = {
        organizationId: ctx.organizationId,
        projectId: q.projectId,
        towerId: q.towerId,
        unitTypeId: q.unitTypeId,
        status: q.status,
        floor: q.floor,
        ...(Object.keys(area).length ? { carpetAreaSqft: area } : {}),
        ...(q.q ? { unitNumber: { contains: q.q, mode: 'insensitive' } } : {}),
      };
      const rows = await tx.unit.findMany({ where, ...cursorArgs(q), include: { holds: { where: { status: 'ACTIVE' } } } });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.expireHolds(tx, ctx, [id]);
      const u = await tx.unit.findFirst({
        where: { id, organizationId: ctx.organizationId },
        include: { holds: { where: { status: 'ACTIVE' } } },
      });
      if (!u) throw notFound('Unit');
      return u;
    });
  }

  create(ctx: TenantContext, projectId: string, dto: D.CreateUnitDto) {
    return this.db.tenant(ctx, async (tx) => {
      await this.projects.find(tx, ctx, projectId);
      await this.assertBelongs(tx, ctx, projectId, dto.unitTypeId, dto.towerId);
      const u = await tx.unit.create({
        data: {
          organizationId: ctx.organizationId,
          projectId,
          unitTypeId: dto.unitTypeId,
          towerId: dto.towerId,
          unitNumber: dto.unitNumber,
          floor: dto.floor,
          carpetAreaSqft: new Prisma.Decimal(dto.carpetAreaSqft),
          builtUpAreaSqft: dto.builtUpAreaSqft ? new Prisma.Decimal(dto.builtUpAreaSqft) : undefined,
          facing: dto.facing,
        },
        include: { holds: { where: { status: 'ACTIVE' } } },
      });
      await this.audit.record(tx, ctx, { action: 'unit.created', entityType: 'unit', entityId: u.id, after: dto });
      return u;
    });
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateUnitDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      if (LOCKED.includes(before.status)) throw businessRule('UNIT_LOCKED', `A ${before.status.toLowerCase()} unit cannot be edited`);
      await this.assertBelongs(tx, ctx, before.projectId, dto.unitTypeId, dto.towerId);
      const after = await tx.unit.update({
        where: { id },
        data: {
          unitNumber: dto.unitNumber,
          unitTypeId: dto.unitTypeId,
          towerId: dto.towerId,
          floor: dto.floor,
          carpetAreaSqft: dto.carpetAreaSqft ? new Prisma.Decimal(dto.carpetAreaSqft) : undefined,
          builtUpAreaSqft: dto.builtUpAreaSqft ? new Prisma.Decimal(dto.builtUpAreaSqft) : undefined,
          facing: dto.facing,
          version: { increment: 1 },
        },
        include: { holds: { where: { status: 'ACTIVE' } } },
      });
      await this.audit.record(tx, ctx, {
        action: 'unit.updated',
        entityType: 'unit',
        entityId: id,
        before: {
          unitNumber: before.unitNumber,
          unitTypeId: before.unitTypeId,
          towerId: before.towerId,
          floor: before.floor,
          carpetAreaSqft: before.carpetAreaSqft.toString(),
        },
        after: dto,
      });
      return after;
    });
  }

  block(ctx: TenantContext, id: string, reason: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.expireHolds(tx, ctx, [id]);
      const u = await this.lock(tx, ctx, id);
      if (u.status !== 'AVAILABLE') throw conflict('UNIT_NOT_AVAILABLE', `Only an available unit can be blocked (it is ${u.status})`);
      const after = await tx.unit.update({
        where: { id },
        data: { status: 'BLOCKED', blockedReason: reason, version: { increment: 1 } },
        include: { holds: { where: { status: 'ACTIVE' } } },
      });
      await this.audit.record(tx, ctx, {
        action: 'unit.blocked',
        entityType: 'unit',
        entityId: id,
        before: { status: u.status },
        after: { status: 'BLOCKED', reason },
      });
      return after;
    });
  }

  unblock(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const u = await this.lock(tx, ctx, id);
      if (u.status !== 'BLOCKED') throw businessRule('UNIT_NOT_BLOCKED', 'The unit is not blocked');
      const after = await tx.unit.update({
        where: { id },
        data: { status: 'AVAILABLE', blockedReason: null, version: { increment: 1 } },
        include: { holds: { where: { status: 'ACTIVE' } } },
      });
      await this.audit.record(tx, ctx, {
        action: 'unit.unblocked',
        entityType: 'unit',
        entityId: id,
        before: { status: 'BLOCKED', reason: u.blockedReason },
        after: { status: 'AVAILABLE' },
      });
      return after;
    });
  }

  /**
   * Places a time-limited hold. The unit row is locked, so two people holding the
   * same unit at once are serialised: one gets the hold, the other a 409. The
   * partial unique index on active holds is a second line of defence.
   */
  async hold(ctx: TenantContext, unitId: string, dto: D.CreateHoldDto): Promise<UnitHold> {
    const hours = dto.hours ?? this.maxHoldHours;
    if (hours > this.maxHoldHours) throw businessRule('HOLD_TOO_LONG', `A hold can last at most ${this.maxHoldHours} hours`);
    try {
      return await this.db.tenant(ctx, async (tx) => {
        await this.expireHolds(tx, ctx, [unitId]);
        const u = await this.lock(tx, ctx, unitId);
        if (u.status !== 'AVAILABLE') throw conflict('UNIT_NOT_AVAILABLE', `The unit is ${u.status.toLowerCase()}, not available`);
        const hold = await tx.unitHold.create({
          data: {
            organizationId: ctx.organizationId,
            unitId,
            heldById: ctx.userId,
            note: dto.note,
            expiresAt: new Date(Date.now() + hours * 3_600_000),
          },
        });
        await tx.unit.update({ where: { id: unitId }, data: { status: 'HELD', version: { increment: 1 } } });
        await this.audit.record(tx, ctx, {
          action: 'unit.held',
          entityType: 'unit',
          entityId: unitId,
          after: { holdId: hold.id, expiresAt: hold.expiresAt, hours },
        });
        return hold;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('UNIT_NOT_AVAILABLE', 'The unit already has an active hold');
      }
      throw e;
    }
  }

  /** The person who placed a hold can release it; so can anyone who manages units. */
  release(ctx: TenantContext, unitId: string, holdId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.lock(tx, ctx, unitId);
      const hold = await tx.unitHold.findFirst({ where: { id: holdId, unitId, organizationId: ctx.organizationId } });
      if (!hold) throw notFound('Hold');
      if (hold.status !== 'ACTIVE') throw businessRule('HOLD_NOT_ACTIVE', `The hold is already ${hold.status.toLowerCase()}`);
      if (hold.heldById !== ctx.userId && !ctx.permissions.has('unit:manage'))
        throw forbidden('Only the holder or an inventory manager can release this hold');
      const released = await tx.unitHold.update({
        where: { id: holdId },
        data: { status: 'RELEASED', releasedAt: new Date(), releasedById: ctx.userId },
      });
      await tx.unit.update({ where: { id: unitId }, data: { status: 'AVAILABLE', version: { increment: 1 } } });
      await this.audit.record(tx, ctx, { action: 'unit.hold_released', entityType: 'unit', entityId: unitId, after: { holdId } });
      return released;
    });
  }

  /**
   * Bulk import. All rows are checked first; if any row is wrong nothing is
   * written and every problem is returned, so the file can be fixed in one pass.
   */
  importUnits(ctx: TenantContext, projectId: string, dto: D.ImportUnitsDto) {
    return this.db.tenant(ctx, async (tx) => {
      await this.projects.find(tx, ctx, projectId);
      const [types, towers, existing] = await Promise.all([
        tx.unitType.findMany({ where: { organizationId: ctx.organizationId, projectId }, select: { id: true, name: true } }),
        tx.tower.findMany({ where: { organizationId: ctx.organizationId, projectId }, select: { id: true, name: true } }),
        tx.unit.findMany({ where: { organizationId: ctx.organizationId, projectId }, select: { unitNumber: true } }),
      ]);
      const typeByName = new Map(types.map((t) => [t.name.trim().toLowerCase(), t.id]));
      const towerByName = new Map(towers.map((t) => [t.name.trim().toLowerCase(), t.id]));
      const taken = new Set(existing.map((u) => u.unitNumber.toLowerCase()));
      const seen = new Set<string>();
      const errors: ImportRowError[] = [];
      const data: Prisma.UnitCreateManyInput[] = [];

      dto.rows.forEach((r, i) => {
        const row = i + 1;
        const err = (field: string, message: string) => errors.push({ row, field, message });
        const unitNumber = r.unitNumber?.trim() ?? '';
        if (!unitNumber || unitNumber.length > 30) err('unitNumber', 'Unit number is required (at most 30 characters)');
        const key = unitNumber.toLowerCase();
        if (taken.has(key)) err('unitNumber', `Unit ${unitNumber} already exists in this project`);
        else if (seen.has(key)) err('unitNumber', `Unit ${unitNumber} appears more than once in the file`);
        seen.add(key);
        const unitTypeId = typeByName.get(r.unitType?.trim().toLowerCase() ?? '');
        if (!unitTypeId) err('unitType', `Unknown unit type "${r.unitType}"`);
        let towerId: string | undefined;
        if (r.tower?.trim()) {
          towerId = towerByName.get(r.tower.trim().toLowerCase());
          if (!towerId) err('tower', `Unknown tower "${r.tower}"`);
        }
        let floor: number | undefined;
        if (r.floor?.trim()) {
          floor = Number(r.floor);
          if (!Number.isInteger(floor) || floor < -5 || floor > 300) err('floor', 'Floor must be a whole number from -5 to 300');
        }
        const carpet = r.carpetAreaSqft?.trim() ?? '';
        if (!AREA.test(carpet) || Number(carpet) <= 0)
          err('carpetAreaSqft', 'Carpet area must be a positive number with at most 2 decimals');
        const builtUp = r.builtUpAreaSqft?.trim();
        if (builtUp && (!AREA.test(builtUp) || Number(builtUp) <= 0))
          err('builtUpAreaSqft', 'Built-up area must be a positive number with at most 2 decimals');
        if (r.facing && r.facing.length > 30) err('facing', 'Facing is at most 30 characters');
        if (unitTypeId) {
          data.push({
            organizationId: ctx.organizationId,
            projectId,
            unitTypeId,
            towerId,
            unitNumber,
            floor,
            carpetAreaSqft: AREA.test(carpet) ? new Prisma.Decimal(carpet) : new Prisma.Decimal(0),
            builtUpAreaSqft: builtUp && AREA.test(builtUp) ? new Prisma.Decimal(builtUp) : undefined,
            facing: r.facing?.trim() || undefined,
          });
        }
      });

      if (errors.length) {
        throw businessRule('IMPORT_INVALID', `${errors.length} problem(s) found; nothing was imported`, { errors: errors.slice(0, 500) });
      }
      const { count } = await tx.unit.createMany({ data });
      await this.audit.record(tx, ctx, { action: 'unit.imported', entityType: 'project', entityId: projectId, after: { count } });
      return { imported: count };
    });
  }

  async lock(tx: Tx, ctx: TenantContext, id: string): Promise<Unit> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM units WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    if (!rows.length) throw notFound('Unit');
    return tx.unit.findUniqueOrThrow({ where: { id } });
  }

  private async assertBelongs(tx: Tx, ctx: TenantContext, projectId: string, unitTypeId?: string, towerId?: string) {
    if (unitTypeId) {
      const t = await tx.unitType.findFirst({ where: { id: unitTypeId, organizationId: ctx.organizationId, projectId } });
      if (!t) throw businessRule('UNIT_TYPE_NOT_IN_PROJECT', 'The unit type does not belong to this project');
    }
    if (towerId) {
      const t = await tx.tower.findFirst({ where: { id: towerId, organizationId: ctx.organizationId, projectId } });
      if (!t) throw businessRule('TOWER_NOT_IN_PROJECT', 'The tower does not belong to this project');
    }
  }
}
