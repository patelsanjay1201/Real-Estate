import type { ExternalRefLevel } from '@reos/db';
import { businessRule } from '../../common/errors';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { normalizeCode } from './campaign-rules';

/** The matching steps, in the default order (ADR 0034). */
export const MATCH_STEPS = ['AD_ID', 'UTM', 'SOURCE', 'NAME'] as const;
export type MatchStep = (typeof MATCH_STEPS)[number];
/** How a touch found its campaign: one of the steps, a person's choice, or the backfill. */
export type CampaignMatchKind = MatchStep | 'MANUAL' | 'IMPORTED';

export interface MatchSettings {
  order: MatchStep[];
  nameMatching: boolean;
}

export const DEFAULT_MATCH_SETTINGS: MatchSettings = { order: [...MATCH_STEPS], nameMatching: false };

export async function matchSettings(tx: Tx, organizationId: string): Promise<MatchSettings> {
  const row = await tx.marketingSettings.findUnique({ where: { organizationId }, select: { attributionOrder: true, nameMatching: true } });
  if (!row) return DEFAULT_MATCH_SETTINGS;
  return { order: row.attributionOrder as MatchStep[], nameMatching: row.nameMatching };
}

/** What an inquiry carries that can name its campaign. */
export interface MatchInput {
  organizationId: string;
  /** A campaign a person picked (manual entry). Checked by the caller to belong to the organization. */
  chosenCampaignId?: string | null;
  adPlatform: string | null;
  externalAdId: string | null;
  externalAdSetId: string | null;
  externalCampaignId: string | null;
  externalFormId: string | null;
  utmCampaign: string | null;
  intakeSourceId: string | null;
  campaignText: string | null;
  /** The lead's project, to tell apart two companies' campaigns with the same name. */
  projectId: string | null;
}

export interface Match {
  campaignId: string;
  match: CampaignMatchKind;
}

/** The most specific ad id wins: an ad, then its ad set, its campaign, and last the lead form. */
const LEVELS: ExternalRefLevel[] = ['AD', 'AD_SET', 'CAMPAIGN', 'LEAD_FORM'];

/**
 * Finds the campaign of one inquiry (ADR 0034). A campaign a person picked wins; otherwise the steps run in
 * the organization's order: the ad id saved on a campaign, utm_campaign equal to a campaign code, the lead
 * source's campaign, and (only when switched on) an exact campaign name. Null means "Not attributed".
 * Campaigns of every status match, because a paused or completed campaign's ads can still bring leads.
 */
export async function matchCampaign(tx: Tx, input: MatchInput, settings?: MatchSettings): Promise<Match | null> {
  const org = input.organizationId;
  if (input.chosenCampaignId) return { campaignId: input.chosenCampaignId, match: 'MANUAL' };
  const s = settings ?? (await matchSettings(tx, org));
  for (const step of s.order) {
    const found = await STEP[step](tx, input, s);
    if (found) return { campaignId: found, match: step };
  }
  return null;
}

const STEP: Record<MatchStep, (tx: Tx, input: MatchInput, s: MatchSettings) => Promise<string | null>> = {
  async AD_ID(tx, i) {
    if (i.adPlatform !== 'META' && i.adPlatform !== 'GOOGLE') return null;
    const ids: { level: ExternalRefLevel; externalId: string }[] = [];
    if (i.externalAdId) ids.push({ level: 'AD', externalId: i.externalAdId });
    if (i.externalAdSetId) ids.push({ level: 'AD_SET', externalId: i.externalAdSetId });
    if (i.externalCampaignId) ids.push({ level: 'CAMPAIGN', externalId: i.externalCampaignId });
    if (i.externalFormId) ids.push({ level: 'LEAD_FORM', externalId: i.externalFormId });
    if (!ids.length) return null;
    const refs = await tx.campaignExternalRef.findMany({
      where: { organizationId: i.organizationId, platform: i.adPlatform, OR: ids },
      select: { level: true, campaignId: true },
    });
    for (const level of LEVELS) {
      const ref = refs.find((r) => r.level === level);
      if (ref) return ref.campaignId;
    }
    return null;
  },
  async UTM(tx, i) {
    if (!i.utmCampaign) return null;
    const code = normalizeCode(i.utmCampaign);
    if (!code) return null;
    const c = await tx.campaign.findUnique({
      where: { organizationId_code: { organizationId: i.organizationId, code } },
      select: { id: true },
    });
    return c?.id ?? null;
  },
  async SOURCE(tx, i) {
    if (!i.intakeSourceId) return null;
    const src = await tx.intakeSource.findFirst({
      where: { organizationId: i.organizationId, id: i.intakeSourceId },
      select: { campaignId: true },
    });
    return src?.campaignId ?? null;
  },
  async NAME(tx, i, s) {
    if (!s.nameMatching || !i.campaignText?.trim()) return null;
    const rows = await tx.campaign.findMany({
      where: { organizationId: i.organizationId, name: { equals: i.campaignText.trim(), mode: 'insensitive' } },
      select: { id: true, companyId: true },
      take: 20,
    });
    if (rows.length === 1) return rows[0].id;
    if (rows.length > 1 && i.projectId) {
      // The same name in two companies: the lead's project says which company it belongs to.
      const p = await tx.project.findFirst({ where: { organizationId: i.organizationId, id: i.projectId }, select: { companyId: true } });
      const same = rows.filter((r) => r.companyId === p?.companyId);
      if (same.length === 1) return same[0].id;
    }
    return null;
  },
};

/**
 * A campaign a person may pick for a lead or a lead source: one of the organization's campaigns that is
 * not archived. Anyone who may enter leads or set up sources may pick one, whatever their campaign access.
 */
export async function pickableCampaign(tx: Tx, organizationId: string, id: string) {
  const c = await tx.campaign.findFirst({
    where: { organizationId, id, status: { not: 'ARCHIVED' } },
    select: { id: true, name: true, code: true },
  });
  if (!c) throw businessRule('INVALID_CAMPAIGN', 'The campaign does not exist or is archived');
  return c;
}
