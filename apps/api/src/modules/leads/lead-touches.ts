import type { LeadSource, TouchKind } from '@reos/db';
import { uuidv7 } from '../../common/uuid';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { matchCampaign } from '../campaigns/campaign-match';

/** What caused a touch, and its id. The pair is unique per organization, so a resent event adds nothing. */
export interface TouchEvent {
  /** intake (a lead source submission), manual, csv_import, partner (a partner registration), or timeline (the backfill). */
  type: 'intake' | 'manual' | 'csv_import' | 'partner' | 'timeline';
  id: string;
  /** When the customer made the inquiry, if not now (an ad platform's submission time). */
  occurredAt?: Date;
  intakeSourceId?: string | null;
}

export interface TouchInput {
  organizationId: string;
  leadId: string;
  contactId: string;
  kind: TouchKind;
  occurredAt: Date;
  source: LeadSource;
  sourceDetail: string | null;
  campaignText: string | null;
  /** The attribution kept on the timeline entry: UTM tags, page, ad platform ids. */
  attribution: Record<string, unknown> | null | undefined;
  event: TouchEvent;
  activityId: string | null;
  intakeSourceId: string | null;
  /** A campaign a person picked for this inquiry (manual entry), already checked to belong to the organization. */
  campaignId?: string | null;
}

const text = (v: unknown, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** The touch's tracking fields, read from the attribution a capture channel keeps on the timeline. */
export function touchFields(a: Record<string, unknown> | null | undefined) {
  const at = a ?? {};
  const google = !!(text(at.google_campaign_id) || text(at.google_form_id) || text(at.gclid));
  const meta = !!text(at.meta_leadgen_id);
  return {
    utmSource: text(at.utm_source, 200),
    utmMedium: text(at.utm_medium, 200),
    utmCampaign: text(at.utm_campaign, 200),
    utmContent: text(at.utm_content, 200),
    utmTerm: text(at.utm_term, 200),
    adPlatform: google ? 'GOOGLE' : meta ? 'META' : null,
    externalCampaignId: text(at.google_campaign_id, 100),
    externalAdSetId: text(at.google_adgroup_id, 100),
    externalAdId: text(at.google_creative_id, 100) ?? text(at.meta_ad_id, 100),
    externalFormId: text(at.google_form_id, 100) ?? text(at.meta_form_id, 100),
    landingPage: text(at.pageUrl, 1000) ?? text(at.page_url, 1000),
  };
}

/**
 * Writes one touch (ADR 0033) and keeps the lead's first-touch flag on its earliest touch. Runs inside
 * the caller's transaction and locks the lead row, so two touches arriving together cannot both become
 * first. Ties in time go to the touch written first (UUIDv7 ids sort by creation). Returns false when
 * the same event already wrote a touch.
 */
export async function recordTouch(tx: Tx, t: TouchInput): Promise<{ created: boolean; id: string | null }> {
  // NO KEY UPDATE serializes touches on one lead without conflicting with the key-share locks that
  // inserting its timeline entry (a foreign key to the lead) already holds, so two inquiries cannot deadlock.
  const locked = await tx.$queryRaw<{ project_id: string | null }[]>`
    SELECT project_id FROM leads WHERE organization_id = ${t.organizationId}::uuid AND id = ${t.leadId}::uuid FOR NO KEY UPDATE`;
  const id = uuidv7();
  const fields = touchFields(t.attribution);
  // The campaign is found once, as the touch is written (ADR 0034), and never changes afterwards.
  const match = await matchCampaign(tx, {
    organizationId: t.organizationId,
    chosenCampaignId: t.campaignId,
    adPlatform: fields.adPlatform,
    externalAdId: fields.externalAdId,
    externalAdSetId: fields.externalAdSetId,
    externalCampaignId: fields.externalCampaignId,
    externalFormId: fields.externalFormId,
    utmCampaign: fields.utmCampaign,
    intakeSourceId: t.intakeSourceId,
    campaignText: t.campaignText,
    projectId: locked[0]?.project_id ?? null,
  });
  const { count } = await tx.leadTouch.createMany({
    data: {
      id,
      organizationId: t.organizationId,
      leadId: t.leadId,
      contactId: t.contactId,
      occurredAt: t.occurredAt,
      kind: t.kind,
      source: t.source,
      sourceDetail: t.sourceDetail?.slice(0, 200) ?? null,
      intakeSourceId: t.intakeSourceId,
      campaignText: t.campaignText?.slice(0, 200) ?? null,
      campaignId: match?.campaignId ?? null,
      campaignMatch: match?.match ?? null,
      ...fields,
      eventType: t.event.type,
      eventId: t.event.id,
      activityId: t.activityId,
    },
    skipDuplicates: true,
  });
  if (!count) return { created: false, id: null };
  await settleFirstTouch(tx, t.organizationId, t.leadId);
  return { created: true, id };
}

/** Moves the first-touch flag to the lead's earliest touch. The caller holds the lead row lock. */
export async function settleFirstTouch(tx: Tx, organizationId: string, leadId: string) {
  const earliest = await tx.leadTouch.findFirst({
    where: { organizationId, leadId },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    select: { id: true, isFirst: true },
  });
  if (!earliest || earliest.isFirst) return;
  // Clear the old flag before setting the new one: at most one first touch per lead, enforced by an index.
  await tx.leadTouch.updateMany({ where: { organizationId, leadId, isFirst: true }, data: { isFirst: false } });
  await tx.leadTouch.updateMany({ where: { organizationId, id: earliest.id }, data: { isFirst: true } });
}
