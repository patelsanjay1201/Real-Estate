import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { CampaignExternalRef } from '@reos/db';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { CampaignBackfillService } from './campaign-backfill.service';
import { CampaignResultsService, type Money } from './campaign-results.service';
import { TRANSITIONS, ARCHIVABLE, trackingLink, ymd } from './campaign-rules';
import { ownDraftsOnly } from './campaign-scope';
import * as D from './campaigns.dto';
import { CampaignRow, CampaignsService } from './campaigns.service';
import { MarketingSettingsService, type ListKind } from './marketing-settings.service';

const money = (rows: Money) => rows.map((r) => ({ currency: r.currency, amountMinor: r.amountMinor.toString() }));

const campaign = (ctx: TenantContext) => (c: CampaignRow) => {
  const mine = c.ownerId === ctx.membershipId || c.createdById === ctx.membershipId;
  // What this member may do next, so screens show only buttons that work.
  const editable = c.status !== 'ARCHIVED' && (!ownDraftsOnly(ctx) || (mine && c.status === 'DRAFT'));
  return {
    id: c.id,
    code: c.code,
    name: c.name,
    description: c.description,
    company: c.company,
    project: c.project,
    objective: c.objectiveRef,
    type: c.type,
    channel: c.channelRef,
    owner: c.owner ? { id: c.owner.id, fullName: c.owner.user.fullName, active: c.owner.status === 'ACTIVE' } : null,
    status: c.status,
    startDate: ymd(c.startDate),
    endDate: ymd(c.endDate),
    targetLocation: c.targetLocation,
    targetAudience: c.targetAudience,
    landingPage: c.landingPage,
    utmSource: c.utmSource,
    utmMedium: c.utmMedium,
    /** The landing page with the campaign's UTM tags; utm_campaign is the code. */
    trackingLink: c.landingPage ? trackingLink(c.landingPage, { code: c.code, source: c.utmSource, medium: c.utmMedium }) : null,
    imported: c.imported,
    externalRefCount: c._count.externalRefs,
    statusChangedAt: c.statusChangedAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    version: c.version,
    allowed: {
      edit: editable && ctx.permissions.has('campaign:manage'),
      statuses: ctx.permissions.has('campaign:manage') && !ownDraftsOnly(ctx) ? TRANSITIONS[c.status] : [],
      archive: editable && ctx.permissions.has('campaign:manage') && ARCHIVABLE.includes(c.status),
    },
  };
};

const externalRef = (r: CampaignExternalRef) => ({
  id: r.id,
  platform: r.platform,
  level: r.level,
  externalId: r.externalId,
  label: r.label,
  createdAt: r.createdAt,
});

/** Optional optimistic lock: If-Match: "<version>" (quotes optional). */
function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('campaigns')
@ApiBearerAuth()
@Controller('campaigns')
export class CampaignsController {
  constructor(
    private readonly campaigns: CampaignsService,
    private readonly results: CampaignResultsService,
  ) {}

  @Get()
  @RequirePermissions('campaign:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.CampaignQuery) {
    return toPage(await this.campaigns.list(ctx, q), q.limit, campaign(ctx));
  }

  /** Campaigns to pick from on manual lead entry and lead sources: every campaign not archived. */
  @Get('options')
  async options(@Tenant() ctx: TenantContext, @Query() q: D.CampaignOptionsQuery) {
    return { data: await this.campaigns.options(ctx, q) };
  }

  @Post()
  @RequirePermissions('campaign:manage')
  async create(@Tenant() ctx: TenantContext, @Body() dto: D.CreateCampaignDto) {
    return { data: campaign(ctx)(await this.campaigns.create(ctx, dto)) };
  }

  @Get(':id')
  @RequirePermissions('campaign:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: campaign(ctx)(await this.campaigns.get(ctx, id)) };
  }

  @Patch(':id')
  @RequirePermissions('campaign:manage')
  @ApiHeader({ name: 'If-Match', required: false, description: 'Record version; the update fails with 412 if it changed' })
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdateCampaignDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: campaign(ctx)(await this.campaigns.update(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermissions('campaign:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async archive(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: campaign(ctx)(await this.campaigns.archive(ctx, id, parseIfMatch(ifMatch))) };
  }

  @Get(':id/external-refs')
  @RequirePermissions('campaign:read')
  async refs(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: (await this.campaigns.externalRefs(ctx, id)).map(externalRef) };
  }

  @Post(':id/external-refs')
  @RequirePermissions('campaign:manage')
  async addRef(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CreateExternalRefDto) {
    return { data: externalRef(await this.campaigns.addExternalRef(ctx, id, dto)) };
  }

  @Delete(':id/external-refs/:refId')
  @HttpCode(204)
  @RequirePermissions('campaign:manage')
  async removeRef(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Param('refId', ParseUUIDPipe) refId: string) {
    await this.campaigns.removeExternalRef(ctx, id, refId);
  }

  /** Leads, qualified leads, completed site visits, bookings and money, under one attribution model. */
  @Get(':id/results')
  @RequirePermissions('campaign:read', 'marketing_reports:read')
  async resultsOf(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.ResultsQuery) {
    const r = await this.results.results(ctx, id, q.model);
    return {
      data: {
        ...r,
        bookingValue: money(r.bookingValue),
        received: money(r.received),
        refunded: money(r.refunded),
        collected: money(r.collected),
      },
    };
  }

  @Get(':id/leads')
  @RequirePermissions('campaign:read', 'lead:read')
  async leads(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.CampaignLeadsQuery) {
    const rows = await this.results.leads(ctx, id, q.model, q);
    return toPage(rows, q.limit, (l) => ({
      id: l.id,
      fullName: l.contact.fullName,
      source: l.source,
      stage: l.stage,
      owner: l.owner ? { id: l.owner.id, fullName: l.owner.user.fullName } : null,
      project: l.project,
      createdAt: l.createdAt,
    }));
  }
}

@ApiTags('campaigns')
@ApiBearerAuth()
@Controller('marketing')
export class MarketingController {
  constructor(
    private readonly settings: MarketingSettingsService,
    private readonly backfill: CampaignBackfillService,
  ) {}

  @Get('settings')
  @RequirePermissions('campaign:read')
  async getSettings(@Tenant() ctx: TenantContext) {
    return { data: await this.settings.settings(ctx) };
  }

  @Put('settings')
  @RequirePermissions('campaign:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async putSettings(@Tenant() ctx: TenantContext, @Body() dto: D.MarketingSettingsDto, @Headers('if-match') ifMatch?: string) {
    return { data: await this.settings.saveSettings(ctx, dto, parseIfMatch(ifMatch)) };
  }

  @Get('channels')
  @RequirePermissions('campaign:read')
  getChannels(@Tenant() ctx: TenantContext) {
    return this.getList(ctx, 'channels');
  }

  /** The whole list in order; entries left out are switched off, never deleted. */
  @Put('channels')
  @RequirePermissions('campaign:manage')
  putChannels(@Tenant() ctx: TenantContext, @Body() dto: D.ListDto) {
    return this.putList(ctx, 'channels', dto);
  }

  @Get('objectives')
  @RequirePermissions('campaign:read')
  getObjectives(@Tenant() ctx: TenantContext) {
    return this.getList(ctx, 'objectives');
  }

  @Put('objectives')
  @RequirePermissions('campaign:manage')
  putObjectives(@Tenant() ctx: TenantContext, @Body() dto: D.ListDto) {
    return this.putList(ctx, 'objectives', dto);
  }

  private async getList(ctx: TenantContext, list: ListKind) {
    return { data: (await this.settings.list(ctx, list)).map(listItem) };
  }

  private async putList(ctx: TenantContext, list: ListKind, dto: D.ListDto) {
    return { data: (await this.settings.saveList(ctx, list, dto)).map(listItem) };
  }

  /** Old campaign names against campaign records, lead by lead, before the campaign reports replace the old one. */
  @Get('backfill-report')
  @RequirePermissions('campaign:read', 'marketing_reports:read')
  async report(@Tenant() ctx: TenantContext) {
    return { data: await this.backfill.report(ctx) };
  }
}

const listItem = (r: { key: string; label: string; active: boolean; position: number }) => ({
  key: r.key,
  label: r.label,
  active: r.active,
  position: r.position,
});
