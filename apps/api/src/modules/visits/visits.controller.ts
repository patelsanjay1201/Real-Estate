import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { businessRule } from '../../common/errors';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { piiFor } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './visits.dto';
import { VisitsService, type VisitRow } from './visits.service';

/** Phone numbers are masked for members without customer:pii:read (common/pii.ts). */
type Pii = ReturnType<typeof piiFor>;

const visit = (v: VisitRow, pii: Pii) => ({
  id: v.id,
  lead: { id: v.lead.id, name: v.lead.contact.fullName, phone: pii.phone(v.lead.contact.phone) },
  project: v.project,
  host: { id: v.host.id, fullName: v.host.user.fullName },
  status: v.status,
  scheduledAt: v.scheduledAt,
  durationMinutes: v.durationMinutes,
  notes: v.notes,
  rescheduleCount: v.rescheduleCount,
  interest: v.interest,
  feedback: v.feedback,
  nextStep: v.nextStep,
  closedAt: v.closedAt,
  closedById: v.closedById,
  closeReason: v.closeReason,
  taskId: v.taskId,
  createdAt: v.createdAt,
  version: v.version,
});

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('site-visits')
@ApiBearerAuth()
@Controller()
export class VisitsController {
  constructor(private readonly visits: VisitsService) {}

  @Get('site-visits')
  @RequirePermissions('visit:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.VisitQuery) {
    const page = await this.visits.list(ctx, q);
    return { data: page.data.map((x) => visit(x, piiFor(ctx))), page: page.page };
  }

  @Get('site-visits/:id')
  @RequirePermissions('visit:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: visit(await this.visits.get(ctx, id), piiFor(ctx)) };
  }

  @Get('leads/:id/site-visits')
  @RequirePermissions('visit:read')
  async forLead(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: (await this.visits.forLead(ctx, id)).map((x) => visit(x, piiFor(ctx))) };
  }

  @Post('leads/:id/site-visits')
  @RequirePermissions('visit:manage')
  async schedule(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.ScheduleVisitDto) {
    return { data: visit(await this.visits.schedule(ctx, id, dto), piiFor(ctx)) };
  }

  @Post('site-visits/:id/reschedule')
  @HttpCode(200)
  @RequirePermissions('visit:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async reschedule(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.RescheduleVisitDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: visit(await this.visits.reschedule(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('site-visits/:id/complete')
  @HttpCode(200)
  @RequirePermissions('visit:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async complete(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.CompleteVisitDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: visit(await this.visits.complete(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('site-visits/:id/no-show')
  @HttpCode(200)
  @RequirePermissions('visit:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async noShow(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.NoShowDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: visit(await this.visits.noShow(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('site-visits/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('visit:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async cancel(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.CancelVisitDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: visit(await this.visits.cancel(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }
}
