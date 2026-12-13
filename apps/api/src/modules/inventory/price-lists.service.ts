import { Injectable } from '@nestjs/common';
import { PriceList, Prisma } from '@reos/db';
import { businessRule, forbidden, notFound } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService, recordMany } from '../audit/audit.service';
import * as D from './inventory.dto';
import { ProjectsService } from './projects.service';

const EDITABLE: PriceList['status'][] = ['DRAFT', 'REJECTED'];

/**
 * Price lists follow maker-checker: one person drafts and submits, a different
 * person with price:approve approves. Only approval changes a unit's list price.
 */
@Injectable()
export class PriceListsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
  ) {}

  list(ctx: TenantContext, projectId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.projects.find(tx, ctx, projectId);
      return tx.priceList.findMany({
        where: { organizationId: ctx.organizationId, projectId },
        orderBy: { id: 'desc' },
        include: { _count: { select: { items: true } } },
      });
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const pl = await tx.priceList.findFirst({
        where: { id, organizationId: ctx.organizationId },
        include: {
          items: {
            include: { unit: { select: { unitNumber: true, listPriceMinor: true, status: true } } },
            orderBy: { unit: { unitNumber: 'asc' } },
          },
        },
      });
      if (!pl) throw notFound('Price list');
      return pl;
    });
  }

  create(ctx: TenantContext, projectId: string, dto: D.CreatePriceListDto) {
    return this.db.tenant(ctx, async (tx) => {
      await this.projects.find(tx, ctx, projectId);
      await this.checkItems(tx, ctx, projectId, dto.items);
      const pl = await tx.priceList.create({
        data: { organizationId: ctx.organizationId, projectId, name: dto.name, createdById: ctx.userId },
      });
      await tx.priceListItem.createMany({ data: this.items(ctx, pl.id, dto.items) });
      await this.audit.record(tx, ctx, {
        action: 'price_list.created',
        entityType: 'price_list',
        entityId: pl.id,
        after: { name: dto.name, items: dto.items.length },
      });
      return pl;
    });
  }

  replaceItems(ctx: TenantContext, id: string, dto: D.ReplacePriceItemsDto) {
    return this.db.tenant(ctx, async (tx) => {
      const pl = await this.lock(tx, ctx, id);
      if (!EDITABLE.includes(pl.status))
        throw businessRule('PRICE_LIST_NOT_EDITABLE', `A ${pl.status.toLowerCase()} price list cannot be changed`);
      await this.checkItems(tx, ctx, pl.projectId, dto.items);
      await tx.priceListItem.deleteMany({ where: { organizationId: ctx.organizationId, priceListId: id } });
      await tx.priceListItem.createMany({ data: this.items(ctx, id, dto.items) });
      const after = await tx.priceList.update({
        where: { id },
        data: { status: 'DRAFT', rejectionReason: null, version: { increment: 1 } },
      });
      await this.audit.record(tx, ctx, {
        action: 'price_list.items_replaced',
        entityType: 'price_list',
        entityId: id,
        after: { items: dto.items.length },
      });
      return after;
    });
  }

  submit(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const pl = await this.lock(tx, ctx, id);
      if (!EDITABLE.includes(pl.status))
        throw businessRule('INVALID_PRICE_LIST_TRANSITION', `A ${pl.status.toLowerCase()} price list cannot be submitted`);
      const count = await tx.priceListItem.count({ where: { organizationId: ctx.organizationId, priceListId: id } });
      if (!count) throw businessRule('PRICE_LIST_EMPTY', 'Add at least one unit price before submitting');
      const after = await tx.priceList.update({
        where: { id },
        data: {
          status: 'PENDING_APPROVAL',
          submittedById: ctx.userId,
          submittedAt: new Date(),
          rejectionReason: null,
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'price_list.submitted',
        entityType: 'price_list',
        entityId: id,
        before: { status: pl.status },
        after: { status: after.status },
      });
      return after;
    });
  }

  approve(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const pl = await this.lock(tx, ctx, id);
      if (pl.status !== 'PENDING_APPROVAL')
        throw businessRule('INVALID_PRICE_LIST_TRANSITION', 'Only a submitted price list can be approved');
      if (pl.submittedById === ctx.userId || pl.createdById === ctx.userId) {
        throw forbidden('A price list must be approved by someone other than the person who prepared or submitted it');
      }
      const items = await tx.priceListItem.findMany({ where: { organizationId: ctx.organizationId, priceListId: id } });
      const unitIds = items.map((i) => i.unitId);
      // Lock the units so a booking cannot start while their prices change.
      const units = await tx.$queryRaw<{ id: string; status: string; list_price_minor: bigint | null }[]>`
        SELECT id, status, list_price_minor FROM units
        WHERE organization_id = ${ctx.organizationId}::uuid AND id = ANY(${unitIds}::uuid[]) ORDER BY id FOR UPDATE`;
      const locked = units.filter((u) => u.status === 'RESERVED' || u.status === 'BOOKED' || u.status === 'SOLD');
      if (locked.length) {
        throw businessRule(
          'UNIT_LOCKED',
          `${locked.length} unit(s) in this list were reserved, booked or sold after it was prepared; update the list first`,
        );
      }
      const old = new Map(units.map((u) => [u.id, u.list_price_minor]));
      await tx.$executeRaw`
        UPDATE units u SET list_price_minor = i.price_minor, version = u.version + 1, updated_at = now()
        FROM price_list_items i
        WHERE i.organization_id = ${ctx.organizationId}::uuid AND i.price_list_id = ${id}::uuid
          AND u.organization_id = i.organization_id AND u.id = i.unit_id`;
      const after = await tx.priceList.update({
        where: { id },
        data: { status: 'APPROVED', decidedById: ctx.userId, decidedAt: new Date(), version: { increment: 1 } },
      });
      await this.audit.record(tx, ctx, {
        action: 'price_list.approved',
        entityType: 'price_list',
        entityId: id,
        before: { status: pl.status },
        after: { status: 'APPROVED', items: items.length },
      });
      await recordMany(
        tx,
        ctx,
        items.map((it) => ({
          action: 'unit.price_changed',
          entityType: 'unit',
          entityId: it.unitId,
          before: { listPriceMinor: old.get(it.unitId) ?? null },
          after: { listPriceMinor: it.priceMinor, priceListId: id },
        })),
      );
      return after;
    });
  }

  reject(ctx: TenantContext, id: string, reason: string) {
    return this.db.tenant(ctx, async (tx) => {
      const pl = await this.lock(tx, ctx, id);
      if (pl.status !== 'PENDING_APPROVAL')
        throw businessRule('INVALID_PRICE_LIST_TRANSITION', 'Only a submitted price list can be rejected');
      const after = await tx.priceList.update({
        where: { id },
        data: { status: 'REJECTED', decidedById: ctx.userId, decidedAt: new Date(), rejectionReason: reason, version: { increment: 1 } },
      });
      await this.audit.record(tx, ctx, {
        action: 'price_list.rejected',
        entityType: 'price_list',
        entityId: id,
        before: { status: pl.status },
        after: { status: 'REJECTED', reason },
      });
      return after;
    });
  }

  private items(ctx: TenantContext, priceListId: string, items: D.PriceItemDto[]): Prisma.PriceListItemCreateManyInput[] {
    return items.map((i) => ({ organizationId: ctx.organizationId, priceListId, unitId: i.unitId, priceMinor: BigInt(i.priceMinor) }));
  }

  private async checkItems(tx: Tx, ctx: TenantContext, projectId: string, items: D.PriceItemDto[]) {
    const ids = items.map((i) => i.unitId);
    if (new Set(ids).size !== ids.length) throw businessRule('DUPLICATE_UNIT', 'Each unit can appear only once in a price list');
    const units = await tx.unit.findMany({
      where: { organizationId: ctx.organizationId, projectId, id: { in: ids } },
      select: { id: true, status: true },
    });
    if (units.length !== ids.length) throw businessRule('UNIT_NOT_IN_PROJECT', 'Every unit must belong to this project');
    if (units.some((u) => u.status === 'RESERVED' || u.status === 'BOOKED' || u.status === 'SOLD'))
      throw businessRule('UNIT_LOCKED', 'Reserved, booked or sold units cannot be repriced');
  }

  private async lock(tx: Tx, ctx: TenantContext, id: string): Promise<PriceList> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM price_lists WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    if (!rows.length) throw notFound('Price list');
    return tx.priceList.findUniqueOrThrow({ where: { id } });
  }
}
