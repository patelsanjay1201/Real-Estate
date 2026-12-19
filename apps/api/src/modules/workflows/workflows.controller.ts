import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { builtInOverlaps, type Definition } from './definition';
import { TRIGGERS, type TriggerType } from './events';
import { CreateWorkflowDto, RunQuery, UpdateWorkflowDto, WorkflowListQuery, WorkflowStatusDto } from './workflows.dto';
import { WorkflowsService, type RunRow, type WorkflowRow } from './workflows.service';

const workflow = (w: WorkflowRow, runs?: Record<string, number>) => ({
  id: w.id,
  name: w.name,
  description: w.description,
  trigger: w.trigger,
  triggerLabel: TRIGGERS[w.trigger as TriggerType] ?? w.trigger,
  status: w.status,
  definition: w.versions[0]?.definition ?? null,
  definitionVersion: w.versions[0]?.number ?? null,
  /** Steps that repeat a built-in automation (F-14); the workflow still runs. */
  warnings: w.versions[0]?.definition ? builtInOverlaps(w.versions[0].definition as unknown as Definition) : [],
  createdBy: { fullName: w.createdBy.user.fullName },
  createdAt: w.createdAt,
  updatedAt: w.updatedAt,
  version: w.version,
  ...(runs ? { runs } : {}),
});

const run = (r: RunRow) => ({
  id: r.id,
  status: r.status,
  definitionVersion: r.wfVersion.number,
  event: { type: r.event.type, occurredAt: r.event.occurredAt },
  lead: r.lead ? { id: r.lead.id, fullName: r.lead.contact.fullName } : null,
  nextStep: r.status === 'RUNNING' ? r.stepIndex + 1 : null,
  resumeAt: r.resumeAt,
  lastError: r.lastError,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
  steps: r.steps.map((s) => ({
    index: s.index,
    step: s.index + 1,
    type: s.type,
    status: s.status,
    attempts: s.attempts,
    detail: s.detail,
    error: s.error,
    startedAt: s.startedAt,
    finishedAt: s.finishedAt,
  })),
});

@ApiTags('workflows')
@ApiBearerAuth()
@Controller()
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @Get('workflows/catalog')
  @RequirePermissions('workflow:manage')
  catalog() {
    return { data: this.workflows.catalog() };
  }

  @Get('workflows')
  @RequirePermissions('workflow:manage')
  async list(@Tenant() ctx: TenantContext, @Query() q: WorkflowListQuery) {
    const rows = await this.workflows.list(ctx, q.archived === 'true');
    return { data: rows.map((r) => workflow(r.row, r.runs)) };
  }

  @Post('workflows')
  @RequirePermissions('workflow:manage')
  async create(@Tenant() ctx: TenantContext, @Body() dto: CreateWorkflowDto) {
    return { data: workflow(await this.workflows.create(ctx, dto)) };
  }

  @Get('workflows/:id')
  @RequirePermissions('workflow:manage')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: workflow(await this.workflows.get(ctx, id)) };
  }

  @Patch('workflows/:id')
  @RequirePermissions('workflow:manage')
  async update(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWorkflowDto) {
    return { data: workflow(await this.workflows.update(ctx, id, dto)) };
  }

  @Post('workflows/:id/status')
  @HttpCode(200)
  @RequirePermissions('workflow:manage')
  async status(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: WorkflowStatusDto) {
    return { data: workflow(await this.workflows.setStatus(ctx, id, dto)) };
  }

  @Get('workflows/:id/runs')
  @RequirePermissions('workflow:manage')
  async runs(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: RunQuery) {
    const page = await this.workflows.runs(ctx, id, q);
    return { data: page.data.map(run), page: page.page };
  }

  @Post('workflow-runs/:id/retry')
  @HttpCode(200)
  @RequirePermissions('workflow:manage')
  async retry(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: run(await this.workflows.retry(ctx, id)) };
  }
}
