import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './assignment.dto';
import { AssignmentService } from './assignment.service';

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

/** Rules that share out leads arriving without an owner (lead sources without one, CSV imports). */
@ApiTags('assignment rules')
@ApiBearerAuth()
@Controller('assignment-rules')
export class AssignmentController {
  constructor(private readonly rules: AssignmentService) {}

  @Get()
  @RequirePermissions('assignment:read')
  async list(@Tenant() ctx: TenantContext) {
    return { data: await this.rules.list(ctx) };
  }

  @Get('eligible-members')
  @RequirePermissions('assignment:manage')
  async eligible(@Tenant() ctx: TenantContext) {
    return { data: await this.rules.eligibleMembers(ctx) };
  }

  @Put('order')
  @RequirePermissions('assignment:manage')
  async reorder(@Tenant() ctx: TenantContext, @Body() dto: D.ReorderAssignmentRulesDto) {
    return { data: await this.rules.reorder(ctx, dto) };
  }

  @Get(':id')
  @RequirePermissions('assignment:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.rules.get(ctx, id) };
  }

  @Post()
  @RequirePermissions('assignment:manage')
  async create(@Tenant() ctx: TenantContext, @Body() dto: D.CreateAssignmentRuleDto) {
    return { data: await this.rules.create(ctx, dto) };
  }

  @Patch(':id')
  @RequirePermissions('assignment:manage')
  @ApiHeader({ name: 'If-Match', required: false, description: 'The version you read' })
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdateAssignmentRuleDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: await this.rules.update(ctx, id, dto, parseIfMatch(ifMatch)) };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('assignment:manage')
  async remove(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    await this.rules.remove(ctx, id, parseIfMatch(ifMatch));
  }
}
