import { Injectable } from '@nestjs/common';
import type { LeadSource } from '@reos/db';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { seedCampaignLists } from './campaign-lists';
import { channelForSource, todayIn, typeForChannel } from './campaign-rules';
import { CampaignsService } from './campaigns.service';

const BATCH = 500;
/** An imported campaign whose leads kept coming in this recently is shown as Active, otherwise Completed. */
const RECENT_DAYS = 30;

export interface CampaignBackfillResult {
  campaignsCreated: number;
  campaignsReused: number;
  touchesLinked: number;
  /** Touches with campaign text whose company could not be told (the organization has no company). */
  touchesSkipped: number;
}

/**
 * Turns old free-text campaign names into campaign records (ADR 0034). For each company and exact old name
 * it finds the campaign with that name, or makes one marked Imported, and links the touches that carry the
 * name and have no campaign yet. It never changes a lead, a lead source or a touch that already has a
 * campaign, so running it again only links what is new. Audited. Run per organization from the CLI.
 */
@Injectable()
export class CampaignBackfillService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly campaigns: CampaignsService,
  ) {}

  async run(organizationId: string): Promise<CampaignBackfillResult> {
    const ctx = { organizationId, userId: '' };
    const result: CampaignBackfillResult = { campaignsCreated: 0, campaignsReused: 0, touchesLinked: 0, touchesSkipped: 0 };
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const more = await this.db.tenant(ctx, async (tx) => {
        const touches = await tx.leadTouch.findMany({
          where: { organizationId, campaignId: null, campaignText: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
          orderBy: { id: 'asc' },
          take: BATCH,
          select: {
            id: true,
            campaignText: true,
            occurredAt: true,
            source: true,
            lead: { select: { project: { select: { companyId: true } }, owner: { select: { branch: { select: { companyId: true } } } } } },
          },
        });
        if (!touches.length) return false;
        cursor = touches[touches.length - 1].id;
        await seedCampaignLists(tx, organizationId);
        const fallback = await this.fallbackCompany(tx, organizationId);
        const groups = new Map<string, { companyId: string; name: string; touches: typeof touches }>();
        for (const t of touches) {
          const name = t.campaignText!.slice(0, 200);
          if (!name.trim()) continue;
          const companyId = t.lead.project?.companyId ?? t.lead.owner?.branch?.companyId ?? fallback;
          if (!companyId) {
            result.touchesSkipped++;
            continue;
          }
          const key = JSON.stringify([companyId, name]);
          const g = groups.get(key) ?? { companyId, name, touches: [] };
          g.touches.push(t);
          groups.set(key, g);
        }
        for (const [key, g] of groups) {
          const campaignId = await this.findOrImport(tx, organizationId, g, seen.has(key) ? null : result);
          seen.add(key);
          const { count } = await tx.leadTouch.updateMany({
            where: { organizationId, id: { in: g.touches.map((t) => t.id) }, campaignId: null },
            data: { campaignId, campaignMatch: 'IMPORTED' },
          });
          result.touchesLinked += count;
        }
        return true;
      });
      if (!more) break;
    }
    await this.db.tenant(ctx, (tx) =>
      this.audit.record(
        tx,
        { organizationId },
        { action: 'campaigns.backfilled', entityType: 'organization', entityId: organizationId, after: { ...result } },
        'SYSTEM',
      ),
    );
    return result;
  }

  /**
   * Old campaign names against campaign records, for the leads the member may see: how many leads the old
   * report counts under each name (by the lead's campaign text) and how many have a first touch from a
   * campaign with that name. Equal counts mean the campaign reports can replace the old one.
   */
  report(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const scope = await leadScopeWhere(tx, ctx);
      const leads = await tx.lead.findMany({
        where: { AND: [{ organizationId: ctx.organizationId, mergedIntoId: null }, scope] },
        select: { id: true, campaign: true },
      });
      const firsts = await tx.$queryRaw<{ root: string; name: string | null }[]>`
        SELECT f.root::text AS root, c.name FROM (
          SELECT DISTINCT ON (COALESCE(l.merged_into_id, l.id)) COALESCE(l.merged_into_id, l.id) AS root, lt.campaign_id
          FROM lead_touches lt JOIN leads l ON l.organization_id = lt.organization_id AND l.id = lt.lead_id
          WHERE lt.organization_id = ${ctx.organizationId}::uuid
          ORDER BY COALESCE(l.merged_into_id, l.id), lt.occurred_at ASC, lt.id ASC
        ) f LEFT JOIN campaigns c ON c.organization_id = ${ctx.organizationId}::uuid AND c.id = f.campaign_id`;
      const firstName = new Map(firsts.map((f) => [f.root, f.name]));
      const rows = new Map<string, { name: string; oldLeads: number; newLeads: number }>();
      const row = (name: string) => rows.get(name) ?? rows.set(name, { name, oldLeads: 0, newLeads: 0 }).get(name)!;
      let notAttributed = 0;
      for (const l of leads) {
        if (l.campaign) row(l.campaign).oldLeads++;
        const n = firstName.get(l.id);
        if (n) row(n).newLeads++;
        else if (l.campaign) notAttributed++;
      }
      const list = [...rows.values()]
        .map((r) => ({ ...r, difference: r.newLeads - r.oldLeads }))
        .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || b.oldLeads - a.oldLeads || a.name.localeCompare(b.name));
      return {
        rows: list,
        matching: list.every((r) => r.difference === 0),
        /** Leads that have old campaign text but no campaign on their first touch. */
        notAttributed,
      };
    });
  }

  private async findOrImport(
    tx: Tx,
    organizationId: string,
    g: { companyId: string; name: string; touches: { occurredAt: Date; source: LeadSource }[] },
    result: CampaignBackfillResult | null,
  ) {
    const existing = await tx.campaign.findUnique({
      where: { organizationId_companyId_name: { organizationId, companyId: g.companyId, name: g.name } },
      select: { id: true },
    });
    if (existing) {
      if (result) result.campaignsReused++;
      return existing.id;
    }
    const counts = new Map<string, number>();
    for (const t of g.touches) counts.set(t.source, (counts.get(t.source) ?? 0) + 1);
    const source = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    const channel = channelForSource(source);
    const times = g.touches.map((t) => t.occurredAt.getTime()).sort((a, b) => a - b);
    const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { timezone: true } });
    const day = (ms: number) => new Date(`${todayIn(org.timezone, new Date(ms))}T00:00:00Z`);
    const recent = Date.now() - times[times.length - 1] < RECENT_DAYS * 86_400_000;
    const c = await tx.campaign.create({
      data: {
        organizationId,
        companyId: g.companyId,
        code: await this.campaigns.freeCode(tx, organizationId, g.name),
        name: g.name,
        description: 'Made from the campaign name on leads entered before campaign records existed.',
        type: typeForChannel(channel),
        channel,
        status: recent ? 'ACTIVE' : 'COMPLETED',
        startDate: day(times[0]),
        endDate: recent ? null : day(times[times.length - 1]),
        imported: true,
      },
      select: { id: true, code: true },
    });
    await this.audit.record(
      tx,
      { organizationId },
      {
        action: 'campaign.imported',
        entityType: 'campaign',
        entityId: c.id,
        after: { name: g.name, code: c.code, companyId: g.companyId },
      },
      'SYSTEM',
    );
    if (result) result.campaignsCreated++;
    return c.id;
  }

  /** Leads with no project and no owner branch belong to the organization's only company, or else its oldest. */
  private async fallbackCompany(tx: Tx, organizationId: string) {
    const co = await tx.company.findFirst({ where: { organizationId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    return co?.id ?? null;
  }
}
