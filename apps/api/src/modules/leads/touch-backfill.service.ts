import { Injectable } from '@nestjs/common';
import { LeadSource as LeadSourceEnum, type LeadSource } from '@reos/db';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { recordTouch } from './lead-touches';

const BATCH = 200;
const SOURCES = new Set<string>(Object.values(LeadSourceEnum));

export interface BackfillResult {
  leads: number;
  touchesAdded: number;
}

/**
 * Gives leads that existed before touches their attribution history (ADR 0033): one IMPORTED touch per
 * CREATED and REPEAT_INQUIRY timeline entry, keyed by the entry's id, so running it again adds nothing.
 * It only adds touches; it never changes a lead, its campaign text or its timeline. Leads entered after
 * touches existed are skipped entry by entry, because their touches already name their timeline entries.
 */
@Injectable()
export class TouchBackfillService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async run(organizationId: string): Promise<BackfillResult> {
    const ctx = { organizationId, userId: '' };
    const result: BackfillResult = { leads: 0, touchesAdded: 0 };
    const sources = await this.db.tenant(ctx, (tx) =>
      tx.intakeSource.findMany({ where: { organizationId }, select: { id: true, name: true } }),
    );
    const sourceByName = new Map(sources.map((s) => [s.name, s.id]));
    let cursor: string | undefined;
    for (;;) {
      const added = await this.db.tenant(ctx, async (tx) => {
        const leads = await tx.lead.findMany({
          where: { organizationId, ...(cursor ? { id: { gt: cursor } } : {}) },
          orderBy: { id: 'asc' },
          take: BATCH,
          select: { id: true, contactId: true, source: true, sourceDetail: true, campaign: true, createdAt: true },
        });
        if (!leads.length) return null;
        cursor = leads[leads.length - 1].id;
        const ids = leads.map((l) => l.id);
        const activities = await tx.leadActivity.findMany({
          where: { organizationId, leadId: { in: ids }, type: { in: ['CREATED', 'REPEAT_INQUIRY'] } },
          orderBy: { createdAt: 'asc' },
          select: { id: true, leadId: true, type: true, data: true, createdAt: true },
        });
        const covered = new Set(
          (
            await tx.leadTouch.findMany({
              where: { organizationId, activityId: { in: activities.map((a) => a.id) } },
              select: { activityId: true },
            })
          ).map((t) => t.activityId),
        );
        const withTouches = new Set(
          (await tx.leadTouch.groupBy({ by: ['leadId'], where: { organizationId, leadId: { in: ids } } })).map((g) => g.leadId),
        );
        let n = 0;
        for (const lead of leads) {
          const own = activities.filter((a) => a.leadId === lead.id);
          for (const a of own) {
            if (covered.has(a.id)) continue;
            const d = (a.data ?? {}) as Record<string, unknown>;
            const created = a.type === 'CREATED';
            const source = typeof d.source === 'string' && SOURCES.has(d.source) ? (d.source as LeadSource) : lead.source;
            const r = await recordTouch(tx, {
              organizationId,
              leadId: lead.id,
              contactId: lead.contactId,
              kind: 'IMPORTED',
              occurredAt: a.createdAt,
              source,
              sourceDetail: typeof d.sourceDetail === 'string' ? d.sourceDetail : created ? lead.sourceDetail : null,
              campaignText: typeof d.campaign === 'string' ? d.campaign : created ? lead.campaign : null,
              attribution: d,
              event: { type: 'timeline', id: a.id },
              activityId: a.id,
              intakeSourceId: typeof d.intakeSource === 'string' ? (sourceByName.get(d.intakeSource) ?? null) : null,
            });
            if (r.created) n++;
          }
          // A lead with no creation entry at all still gets one touch, from the lead itself.
          if (!own.some((a) => a.type === 'CREATED') && !withTouches.has(lead.id)) {
            const r = await recordTouch(tx, {
              organizationId,
              leadId: lead.id,
              contactId: lead.contactId,
              kind: 'IMPORTED',
              occurredAt: lead.createdAt,
              source: lead.source,
              sourceDetail: lead.sourceDetail,
              campaignText: lead.campaign,
              attribution: null,
              event: { type: 'timeline', id: `lead:${lead.id}` },
              activityId: null,
              intakeSourceId: null,
            });
            if (r.created) n++;
          }
        }
        result.leads += leads.length;
        return n;
      });
      if (added === null) break;
      result.touchesAdded += added;
    }
    await this.db.tenant(ctx, (tx) =>
      this.audit.record(
        tx,
        { organizationId },
        { action: 'lead_touches.backfilled', entityType: 'organization', entityId: organizationId, after: { ...result } },
        'SYSTEM',
      ),
    );
    return result;
  }
}
