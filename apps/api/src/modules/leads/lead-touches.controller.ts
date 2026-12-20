import { Controller, Get, Injectable, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { LeadTouch } from '@reos/db';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { visibleLead } from './lead-lookup';

type TouchRow = LeadTouch & {
  intakeSource: { id: string; name: string } | null;
  campaign: { id: string; code: string; name: string } | null;
};

/** Where a lead's inquiries came from (ADR 0033): its own touches and those of leads merged into it. */
@Injectable()
export class LeadTouchesService {
  constructor(private readonly db: PrismaService) {}

  touches(ctx: TenantContext, leadId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await visibleLead(tx, ctx, leadId);
      const merged = await tx.lead.findMany({ where: { organizationId: ctx.organizationId, mergedIntoId: leadId }, select: { id: true } });
      const rows: TouchRow[] = await tx.leadTouch.findMany({
        where: { organizationId: ctx.organizationId, leadId: { in: [leadId, ...merged.map((m) => m.id)] } },
        include: { intakeSource: { select: { id: true, name: true } }, campaign: { select: { id: true, code: true, name: true } } },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      });
      const own = rows.filter((r) => r.leadId === leadId);
      return { rows, firstId: own.find((r) => r.isFirst)?.id ?? null, lastId: own.at(-1)?.id ?? null };
    });
  }
}

const touch = (t: TouchRow, leadId: string) => ({
  id: t.id,
  kind: t.kind,
  occurredAt: t.occurredAt,
  source: t.source,
  sourceDetail: t.sourceDetail,
  intakeSource: t.intakeSource,
  campaign: {
    id: t.campaignId,
    code: t.campaign?.code ?? null,
    name: t.campaign?.name ?? null,
    text: t.campaignText,
    match: t.campaignMatch,
  },
  utm: { source: t.utmSource, medium: t.utmMedium, campaign: t.utmCampaign, content: t.utmContent, term: t.utmTerm },
  ad: t.adPlatform
    ? {
        platform: t.adPlatform,
        campaignId: t.externalCampaignId,
        adSetId: t.externalAdSetId,
        adId: t.externalAdId,
        formId: t.externalFormId,
      }
    : null,
  landingPage: t.landingPage,
  isFirst: t.isFirst,
  /** Set when the touch belongs to a lead merged into this one. */
  mergedFromLeadId: t.leadId === leadId ? null : t.leadId,
});

@ApiTags('leads')
@ApiBearerAuth()
@Controller()
export class LeadTouchesController {
  constructor(private readonly touches: LeadTouchesService) {}

  @Get('leads/:id/touches')
  @RequirePermissions('lead:read')
  async list(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.touches.touches(ctx, id);
    return { data: r.rows.map((t) => touch(t, id)), firstTouchId: r.firstId, lastTouchId: r.lastId };
  }
}
