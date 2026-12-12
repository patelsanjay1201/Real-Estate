import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { PriceList, PriceListItem, Project, Tower, Unit, UnitHold, UnitType } from '@reos/db';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './inventory.dto';
import { toMinorString } from './money';
import { PriceListsService } from './price-lists.service';
import { ProjectsService } from './projects.service';
import { UnitsService } from './units.service';

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

const project = (p: Project) => ({
  id: p.id,
  companyId: p.companyId,
  name: p.name,
  city: p.city,
  locality: p.locality,
  address: p.address,
  reraNumber: p.reraNumber,
  status: p.status,
  possessionDate: day(p.possessionDate),
  description: p.description,
  version: p.version,
  createdAt: p.createdAt,
});
const tower = (t: Tower) => ({ id: t.id, projectId: t.projectId, name: t.name, floors: t.floors, version: t.version });
const unitType = (t: UnitType) => ({
  id: t.id,
  projectId: t.projectId,
  name: t.name,
  category: t.category,
  bedrooms: t.bedrooms,
  version: t.version,
});
const hold = (h: UnitHold) => ({
  id: h.id,
  unitId: h.unitId,
  heldById: h.heldById,
  note: h.note,
  status: h.status,
  expiresAt: h.expiresAt,
  createdAt: h.createdAt,
});

/** List price is shown only to members with price:read. */
const unit = (ctx: TenantContext) => (u: Unit & { holds?: UnitHold[] }) => ({
  id: u.id,
  projectId: u.projectId,
  towerId: u.towerId,
  unitTypeId: u.unitTypeId,
  unitNumber: u.unitNumber,
  floor: u.floor,
  carpetAreaSqft: u.carpetAreaSqft.toFixed(2),
  builtUpAreaSqft: u.builtUpAreaSqft ? u.builtUpAreaSqft.toFixed(2) : null,
  facing: u.facing,
  status: u.status,
  blockedReason: u.blockedReason,
  ...(ctx.permissions.has('price:read') ? { listPriceMinor: toMinorString(u.listPriceMinor) } : {}),
  activeHold: u.holds?.[0] ? hold(u.holds[0]) : null,
  version: u.version,
});

const priceList = (p: PriceList & { _count?: { items: number } }) => ({
  id: p.id,
  projectId: p.projectId,
  name: p.name,
  status: p.status,
  createdById: p.createdById,
  submittedById: p.submittedById,
  submittedAt: p.submittedAt,
  decidedById: p.decidedById,
  decidedAt: p.decidedAt,
  rejectionReason: p.rejectionReason,
  itemCount: p._count?.items,
  version: p.version,
  createdAt: p.createdAt,
});
type ItemRow = PriceListItem & { unit: { unitNumber: string; listPriceMinor: bigint | null; status: string } };
const item = (i: ItemRow) => ({
  unitId: i.unitId,
  unitNumber: i.unit.unitNumber,
  unitStatus: i.unit.status,
  priceMinor: i.priceMinor.toString(),
  currentListPriceMinor: toMinorString(i.unit.listPriceMinor),
});

/** Optional optimistic lock: If-Match: "<version>" (quotes optional). */
function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('inventory')
@ApiBearerAuth()
@Controller()
export class InventoryController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly units: UnitsService,
    private readonly prices: PriceListsService,
  ) {}

  // Projects
  @Get('projects')
  @RequirePermissions('project:read')
  async listProjects(@Tenant() ctx: TenantContext, @Query() q: D.ProjectQuery) {
    const page = await this.projects.list(ctx, q);
    return { data: page.data.map(project), page: page.page };
  }

  @Post('projects')
  @RequirePermissions('project:manage')
  async createProject(@Tenant() ctx: TenantContext, @Body() dto: D.CreateProjectDto) {
    return { data: project(await this.projects.create(ctx, dto)) };
  }

  @Get('projects/:id')
  @RequirePermissions('project:read')
  async getProject(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: project(await this.projects.get(ctx, id)) };
  }

  @Patch('projects/:id')
  @RequirePermissions('project:manage')
  async updateProject(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdateProjectDto) {
    return { data: project(await this.projects.update(ctx, id, dto)) };
  }

  @Get('projects/:id/inventory-summary')
  @RequirePermissions('project:read', 'unit:read')
  async summary(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.projects.summary(ctx, id) };
  }

  // Towers
  @Get('projects/:id/towers')
  @RequirePermissions('project:read')
  async listTowers(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: (await this.projects.listTowers(ctx, id)).map(tower) };
  }

  @Post('projects/:id/towers')
  @RequirePermissions('project:manage')
  async createTower(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CreateTowerDto) {
    return { data: tower(await this.projects.createTower(ctx, id, dto)) };
  }

  @Patch('towers/:id')
  @RequirePermissions('project:manage')
  async updateTower(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdateTowerDto) {
    return { data: tower(await this.projects.updateTower(ctx, id, dto)) };
  }

  // Unit types
  @Get('projects/:id/unit-types')
  @RequirePermissions('project:read')
  async listUnitTypes(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: (await this.projects.listUnitTypes(ctx, id)).map(unitType) };
  }

  @Post('projects/:id/unit-types')
  @RequirePermissions('project:manage')
  async createUnitType(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CreateUnitTypeDto) {
    return { data: unitType(await this.projects.createUnitType(ctx, id, dto)) };
  }

  @Patch('unit-types/:id')
  @RequirePermissions('project:manage')
  async updateUnitType(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdateUnitTypeDto) {
    return { data: unitType(await this.projects.updateUnitType(ctx, id, dto)) };
  }

  // Units
  @Get('units')
  @RequirePermissions('unit:read')
  async listUnits(@Tenant() ctx: TenantContext, @Query() q: D.UnitQuery) {
    const page = await this.units.list(ctx, q);
    return { data: page.data.map(unit(ctx)), page: page.page };
  }

  @Get('units/:id')
  @RequirePermissions('unit:read')
  async getUnit(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: unit(ctx)(await this.units.get(ctx, id)) };
  }

  @Post('projects/:id/units')
  @RequirePermissions('unit:manage')
  async createUnit(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CreateUnitDto) {
    return { data: unit(ctx)(await this.units.create(ctx, id, dto)) };
  }

  @Post('projects/:id/units/import')
  @HttpCode(200)
  @RequirePermissions('unit:manage')
  async importUnits(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.ImportUnitsDto) {
    return { data: await this.units.importUnits(ctx, id, dto) };
  }

  @Patch('units/:id')
  @ApiHeader({ name: 'If-Match', required: false, description: 'Record version; the update fails with 412 if it changed' })
  @RequirePermissions('unit:manage')
  async updateUnit(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdateUnitDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: unit(ctx)(await this.units.update(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post('units/:id/block')
  @HttpCode(200)
  @RequirePermissions('unit:manage')
  async block(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.BlockUnitDto) {
    return { data: unit(ctx)(await this.units.block(ctx, id, dto.reason)) };
  }

  @Post('units/:id/unblock')
  @HttpCode(200)
  @RequirePermissions('unit:manage')
  async unblock(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: unit(ctx)(await this.units.unblock(ctx, id)) };
  }

  @Post('units/:id/holds')
  @RequirePermissions('unit:hold')
  async hold(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CreateHoldDto) {
    return { data: hold(await this.units.hold(ctx, id, dto)) };
  }

  @Delete('units/:id/holds/:holdId')
  @RequirePermissions('unit:hold')
  async release(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Param('holdId', ParseUUIDPipe) holdId: string) {
    return { data: hold(await this.units.release(ctx, id, holdId)) };
  }

  // Price lists
  @Get('projects/:id/price-lists')
  @RequirePermissions('price:read')
  async listPriceLists(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: (await this.prices.list(ctx, id)).map(priceList) };
  }

  @Post('projects/:id/price-lists')
  @RequirePermissions('price:manage')
  async createPriceList(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CreatePriceListDto) {
    return { data: priceList(await this.prices.create(ctx, id, dto)) };
  }

  @Get('price-lists/:id')
  @RequirePermissions('price:read')
  async getPriceList(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const pl = await this.prices.get(ctx, id);
    return { data: { ...priceList(pl), itemCount: pl.items.length, items: pl.items.map(item) } };
  }

  @Patch('price-lists/:id/items')
  @RequirePermissions('price:manage')
  async replaceItems(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.ReplacePriceItemsDto) {
    return { data: priceList(await this.prices.replaceItems(ctx, id, dto)) };
  }

  @Post('price-lists/:id/submit')
  @HttpCode(200)
  @RequirePermissions('price:manage')
  async submit(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: priceList(await this.prices.submit(ctx, id)) };
  }

  @Post('price-lists/:id/approve')
  @HttpCode(200)
  @RequirePermissions('price:approve')
  async approve(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: priceList(await this.prices.approve(ctx, id)) };
  }

  @Post('price-lists/:id/reject')
  @HttpCode(200)
  @RequirePermissions('price:approve')
  async reject(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.RejectPriceListDto) {
    return { data: priceList(await this.prices.reject(ctx, id, dto.reason)) };
  }
}
