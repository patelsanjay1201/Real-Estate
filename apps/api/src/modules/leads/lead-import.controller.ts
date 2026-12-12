import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { PageQuery } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { ImportLeadsDto } from './lead-import.dto';
import { LeadImportService } from './lead-import.service';

@ApiTags('leads')
@ApiBearerAuth()
@Controller()
export class LeadImportController {
  constructor(private readonly imports: LeadImportService) {}

  /** Imports up to 2,000 rows. With dryRun, reports what would happen and saves nothing. */
  @Post('leads/import')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('lead:import')
  async import(@Tenant() ctx: TenantContext, @Body() dto: ImportLeadsDto) {
    return { data: await this.imports.import(ctx, dto) };
  }

  @Get('lead-imports')
  @RequirePermissions('lead:import')
  async list(@Tenant() ctx: TenantContext, @Query() q: PageQuery) {
    return this.imports.list(ctx, q);
  }

  /** Members imported leads can go to: active, and able to work leads. */
  @Get('lead-imports/owners')
  @RequirePermissions('lead:import')
  async owners(@Tenant() ctx: TenantContext) {
    return { data: await this.imports.owners(ctx) };
  }

  @Get('lead-imports/:id')
  @RequirePermissions('lead:import')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.imports.get(ctx, id) };
  }
}
