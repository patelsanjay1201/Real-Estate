import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Contact, LeadActivity } from '@reos/db';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule, forbidden } from '../../common/errors';
import { piiFor } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import { toMinorString } from '../inventory/money';
import { LeadMergeService } from './lead-merge.service';
import * as D from './leads.dto';
import { LeadRow, LeadsService } from './leads.service';
import { PipelineService, StageWithNext } from './pipeline.service';

type Pii = ReturnType<typeof piiFor>;

/** Phone numbers and emails are masked for members without customer:pii:read (design section 4). */
const contact = (c: Contact, pii: Pii) => ({
  id: c.id,
  fullName: c.fullName,
  phone: pii.phone(c.phone),
  email: pii.email(c.email),
  altPhone: pii.phone(c.altPhone),
  masked: pii.masked,
  city: c.city,
  consent: {
    call: c.callOptIn,
    whatsapp: c.whatsappOptIn,
    sms: c.smsOptIn,
    email: c.emailOptIn,
    dnd: c.dnd,
    source: c.consentSource,
    at: c.consentAt,
  },
  version: c.version,
});

const lead = (l: LeadRow, pii: Pii) => ({
  id: l.id,
  contact: contact(l.contact, pii),
  source: l.source,
  sourceDetail: l.sourceDetail,
  campaign: l.campaign,
  project: l.project,
  preferredUnitType: l.preferredUnitType,
  budgetMinMinor: toMinorString(l.budgetMinMinor),
  budgetMaxMinor: toMinorString(l.budgetMaxMinor),
  bedrooms: l.bedrooms,
  requirements: l.requirements,
  owner: l.owner ? { id: l.owner.id, fullName: l.owner.user.fullName } : null,
  stage: l.stage,
  qualification: l.qualification,
  score: l.score,
  scoreOrigin: l.scoreOrigin,
  lastInteractionAt: l.lastInteractionAt,
  nextFollowUpAt: l.nextFollowUpAt,
  responseSla: l.responseDueAt
    ? {
        dueAt: l.responseDueAt,
        respondedAt: l.respondedAt,
        level: l.slaLevel,
        overdue: !l.respondedAt && l.responseDueAt <= new Date(),
      }
    : null,
  stageChangedAt: l.stageChangedAt,
  lostReason: l.lostReason,
  closedAt: l.closedAt,
  mergedIntoId: l.mergedIntoId,
  createdAt: l.createdAt,
  version: l.version,
});

const stage = (s: StageWithNext) => ({
  key: s.key,
  name: s.name,
  position: s.position,
  category: s.category,
  systemControlled: s.systemControlled,
  requiredFields: s.requiredFields,
  next: s.next,
  version: s.version,
});

const activity = (a: LeadActivity & { actorName: string | null }) => ({
  id: a.id,
  /** The lead the entry was written on: this lead, or one merged into it. */
  leadId: a.leadId,
  type: a.type,
  origin: a.origin,
  body: a.body,
  data: a.data,
  actor: a.actorId ? { id: a.actorId, fullName: a.actorName } : null,
  createdAt: a.createdAt,
});

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('leads')
@ApiBearerAuth()
@Controller()
export class LeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly pipeline: PipelineService,
    private readonly merges: LeadMergeService,
  ) {}

  /** Open leads that look like the same person (same email, a shared phone number, or same name plus project or city). */
  @Get('leads/:id/duplicates')
  @RequirePermissions('lead:merge')
  async duplicates(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const found = await this.merges.duplicates(ctx, id);
    return { data: found.map((d) => ({ lead: lead(d.lead, piiFor(ctx)), reasons: d.reasons })) };
  }

  /** Merges another lead into this one. This lead keeps its source, owner and stage; the other is closed and kept. */
  @Post('leads/:id/merge')
  @HttpCode(200)
  @RequirePermissions('lead:merge')
  @ApiHeader({ name: 'If-Match', required: false, description: 'The version of this lead you read' })
  async merge(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.MergeLeadDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: lead(await this.merges.merge(ctx, id, dto.otherLeadId, parseIfMatch(ifMatch), dto.ownerId), piiFor(ctx)) };
  }

  @Get('pipeline/stages')
  @RequirePermissions('lead:read')
  async stages(@Tenant() ctx: TenantContext) {
    return { data: (await this.pipeline.list(ctx)).map(stage) };
  }

  @Patch('pipeline/stages/:key')
  @ApiHeader({ name: 'If-Match', required: false })
  @RequirePermissions('pipeline:manage')
  async updateStage(
    @Tenant() ctx: TenantContext,
    @Param('key') key: string,
    @Body() dto: D.UpdateStageDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: stage(await this.pipeline.update(ctx, key, dto, parseIfMatch(ifMatch))) };
  }

  @Get('leads')
  @RequirePermissions('lead:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.LeadQuery) {
    const page = await this.leads.list(ctx, q);
    return { data: page.data.map((l) => lead(l, piiFor(ctx))), page: page.page };
  }

  @Get('leads/board')
  @RequirePermissions('lead:read')
  async board(@Tenant() ctx: TenantContext, @Query() q: D.BoardQuery) {
    const cols = await this.leads.board(ctx, q);
    return { data: cols.map((c) => ({ stage: stage(c.stage), count: c.count, leads: c.leads.map((l) => lead(l, piiFor(ctx))) })) };
  }

  @Get('leads/assignees')
  @RequirePermissions('lead:assign')
  async assignees(@Tenant() ctx: TenantContext) {
    const rows = await this.leads.assignees(ctx);
    return { data: rows.map((m) => ({ id: m.id, fullName: m.user.fullName, email: m.user.email })) };
  }

  @Post('leads')
  @RequirePermissions('lead:create')
  async create(@Tenant() ctx: TenantContext, @Body() dto: D.CreateLeadDto) {
    return { data: lead(await this.leads.create(ctx, dto), piiFor(ctx)) };
  }

  @Get('leads/:id')
  @RequirePermissions('lead:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.leads.get(ctx, id);
    return {
      data: {
        ...lead(r.lead, piiFor(ctx)),
        allowedNext: r.stage.next
          .map((k) => r.stages.find((s) => s.key === k)!)
          .filter((s) => s.active && !s.systemControlled)
          .map((s) => ({ key: s.key, name: s.name, category: s.category, requiredFields: s.requiredFields })),
        otherInquiries: r.others.map((o) => ({ id: o.id, project: o.project, stage: o.stage, source: o.source, createdAt: o.createdAt })),
      },
    };
  }

  @Get('leads/:id/activities')
  @RequirePermissions('lead:read')
  async activities(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.ActivityQuery) {
    const page = await this.leads.activities(ctx, id, q.cursor, q.limit, q.kind);
    return { data: page.data.map(activity), page: page.page };
  }

  @Patch('leads/:id')
  @ApiHeader({ name: 'If-Match', required: false, description: 'Record version; the update fails with 412 if it changed' })
  @RequirePermissions('lead:update')
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdateLeadDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: lead(await this.leads.update(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Patch('leads/:id/contact')
  @RequirePermissions('lead:update')
  async updateContact(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdateContactDto) {
    // Someone who sees masked values must not overwrite the real ones with them.
    if (!piiFor(ctx).masked || (dto.phone === undefined && dto.email === undefined && dto.altPhone === undefined)) {
      return { data: contact(await this.leads.updateContact(ctx, id, dto), piiFor(ctx)) };
    }
    throw forbidden('You cannot change phone numbers or emails you cannot see');
  }

  @Post('leads/:id/stage')
  @HttpCode(200)
  @RequirePermissions('lead:update')
  async move(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.MoveStageDto) {
    return { data: lead(await this.leads.moveStage(ctx, id, dto), piiFor(ctx)) };
  }

  @Post('leads/:id/assign')
  @HttpCode(200)
  @RequirePermissions('lead:assign')
  async assign(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.AssignLeadDto) {
    return { data: lead(await this.leads.assign(ctx, id, dto), piiFor(ctx)) };
  }

  @Post('leads/:id/activities')
  @RequirePermissions('lead:update')
  async log(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.LogActivityDto) {
    const a = await this.leads.logActivity(ctx, id, dto);
    return { data: activity({ ...a, actorName: null }) };
  }
}
