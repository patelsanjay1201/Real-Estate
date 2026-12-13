import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './tasks.dto';
import { TaskRow, TasksService } from './tasks.service';

const task = (t: TaskRow) => ({
  id: t.id,
  title: t.title,
  description: t.description,
  type: t.type,
  priority: t.priority,
  status: t.status,
  dueAt: t.dueAt,
  origin: t.origin,
  assignee: { id: t.assignee.id, fullName: t.assignee.user.fullName },
  lead: t.lead ? { id: t.lead.id, name: t.lead.contact.fullName, phone: t.lead.contact.phone, stage: t.lead.stage.name } : null,
  createdById: t.createdById,
  completedAt: t.completedAt,
  completedById: t.completedById,
  outcome: t.outcome,
  siteVisitId: t.siteVisit?.id ?? null,
  createdAt: t.createdAt,
  version: t.version,
});

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('tasks')
@ApiBearerAuth()
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  @RequirePermissions('task:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.TaskQuery) {
    const page = await this.tasks.list(ctx, q);
    return { data: page.data.map(task), page: page.page };
  }

  @Get('summary')
  @RequirePermissions('task:read')
  async summary(@Tenant() ctx: TenantContext) {
    return { data: await this.tasks.summary(ctx) };
  }

  @Get('assignees')
  @RequirePermissions('task:create')
  async assignees(@Tenant() ctx: TenantContext) {
    return { data: (await this.tasks.assignees(ctx)).map((m) => ({ id: m.id, fullName: m.user.fullName })) };
  }

  @Get(':id')
  @RequirePermissions('task:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: task(await this.tasks.get(ctx, id)) };
  }

  @Post()
  @RequirePermissions('task:create')
  async create(@Tenant() ctx: TenantContext, @Body() dto: D.CreateTaskDto) {
    return { data: task(await this.tasks.create(ctx, dto)) };
  }

  @Patch(':id')
  @ApiHeader({ name: 'If-Match', required: false })
  @RequirePermissions('task:update')
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdateTaskDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: task(await this.tasks.update(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermissions('task:update')
  async complete(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CompleteTaskDto) {
    return { data: task(await this.tasks.complete(ctx, id, dto)) };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions('task:update')
  async cancel(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CancelTaskDto) {
    return { data: task(await this.tasks.cancel(ctx, id, dto)) };
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermissions('task:update')
  async reopen(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: task(await this.tasks.reopen(ctx, id)) };
  }
}
