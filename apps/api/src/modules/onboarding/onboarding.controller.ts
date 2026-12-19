import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { OnboardingStepTemplate } from '@reos/db';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { piiFor } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './onboarding.dto';
import { type ChecklistRow, OnboardingService } from './onboarding.service';

/** Phone numbers are masked for members without customer:pii:read (common/pii.ts). */
type Pii = ReturnType<typeof piiFor>;

const checklist = (c: ChecklistRow, pii: Pii) => {
  const now = Date.now();
  const required = c.steps.filter((s) => s.required);
  return {
    id: c.id,
    status: c.status,
    booking: {
      id: c.booking.id,
      number: `BK-${c.booking.number}`,
      status: c.booking.status,
      confirmedAt: c.booking.decidedAt,
      project: c.booking.project,
      unit: { id: c.booking.unit.id, unitNumber: c.booking.unit.unitNumber, tower: c.booking.unit.tower?.name ?? null },
    },
    lead: { id: c.booking.lead.id, name: c.booking.lead.contact.fullName, phone: pii.phone(c.booking.lead.contact.phone) },
    progress: {
      requiredDone: required.filter((s) => s.status === 'DONE').length,
      required: required.length,
      overdue: c.status === 'IN_PROGRESS' ? c.steps.filter((s) => s.status === 'PENDING' && s.dueAt.getTime() < now).length : 0,
    },
    steps: c.steps.map((s) => ({
      id: s.id,
      position: s.position,
      name: s.name,
      description: s.description,
      required: s.required,
      requirement: s.requirement,
      dueAt: s.dueAt,
      status: s.status,
      note: s.note,
      doneBy: s.doneBy ? { id: s.doneBy.id, fullName: s.doneBy.user.fullName } : null,
      doneAt: s.doneAt,
      documents: s.documents,
      version: s.version,
    })),
    completedAt: c.completedAt,
    createdAt: c.createdAt,
    version: c.version,
  };
};

const template = (t: OnboardingStepTemplate) => ({
  position: t.position,
  name: t.name,
  description: t.description,
  required: t.required,
  requirement: t.requirement,
  dueDays: t.dueDays,
});

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('onboarding')
@ApiBearerAuth()
@Controller()
export class OnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Get('onboarding')
  @RequirePermissions('onboarding:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.OnboardingQuery) {
    const page = await this.onboarding.list(ctx, q);
    return { data: page.data.map((x) => checklist(x, piiFor(ctx))), page: page.page };
  }

  @Get('onboarding/:id')
  @RequirePermissions('onboarding:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: checklist(await this.onboarding.get(ctx, id), piiFor(ctx)) };
  }

  @Get('bookings/:id/onboarding')
  @RequirePermissions('onboarding:read')
  async forBooking(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.onboarding.forBooking(ctx, id);
    return { data: c ? checklist(c, piiFor(ctx)) : null };
  }

  @Post('onboarding/:id/steps/:stepId/done')
  @HttpCode(200)
  @RequirePermissions('onboarding:manage')
  @ApiHeader({ name: 'If-Match', required: false, description: "The step's version" })
  async done(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('stepId', ParseUUIDPipe) stepId: string,
    @Body() dto: D.StepDoneDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return {
      data: checklist(await this.onboarding.step(ctx, id, stepId, 'done', dto.note || undefined, parseIfMatch(ifMatch)), piiFor(ctx)),
    };
  }

  @Post('onboarding/:id/steps/:stepId/skip')
  @HttpCode(200)
  @RequirePermissions('onboarding:manage')
  @ApiHeader({ name: 'If-Match', required: false, description: "The step's version" })
  async skip(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('stepId', ParseUUIDPipe) stepId: string,
    @Body() dto: D.StepReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: checklist(await this.onboarding.step(ctx, id, stepId, 'skip', dto.reason, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('onboarding/:id/steps/:stepId/reopen')
  @HttpCode(200)
  @RequirePermissions('onboarding:manage')
  @ApiHeader({ name: 'If-Match', required: false, description: "The step's version" })
  async reopen(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('stepId', ParseUUIDPipe) stepId: string,
    @Body() dto: D.StepReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: checklist(await this.onboarding.step(ctx, id, stepId, 'reopen', dto.reason, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Get('onboarding-template')
  @RequirePermissions('onboarding:read')
  async template(@Tenant() ctx: TenantContext) {
    return { data: (await this.onboarding.template(ctx)).map(template) };
  }

  @Put('onboarding-template')
  @RequirePermissions('onboarding:configure')
  async setTemplate(@Tenant() ctx: TenantContext, @Body() dto: D.TemplateDto) {
    return { data: (await this.onboarding.setTemplate(ctx, dto)).map(template) };
  }
}
