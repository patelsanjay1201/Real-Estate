/** Campaigns and attribution (ADR 0034): types and labels shared by the campaign screens. */

export type CampaignStatus =
  | 'DRAFT'
  | 'WAITING_APPROVAL'
  | 'APPROVED'
  | 'SCHEDULED'
  | 'ACTIVE'
  | 'PAUSED'
  | 'REJECTED'
  | 'COMPLETED'
  | 'ARCHIVED';

export interface Campaign {
  id: string;
  code: string;
  name: string;
  description: string | null;
  company: { id: string; name: string };
  project: { id: string; name: string } | null;
  objective: { key: string; label: string } | null;
  type: 'PAID' | 'ORGANIC' | 'OFFLINE';
  channel: { key: string; label: string };
  owner: { id: string; fullName: string; active: boolean } | null;
  status: CampaignStatus;
  startDate: string | null;
  endDate: string | null;
  targetLocation: string | null;
  targetAudience: string | null;
  landingPage: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  trackingLink: string | null;
  imported: boolean;
  externalRefCount: number;
  statusChangedAt: string;
  createdAt: string;
  version: number;
  allowed: { edit: boolean; statuses: CampaignStatus[]; archive: boolean };
}

export interface CampaignOption {
  id: string;
  code: string;
  name: string;
  status: CampaignStatus;
  company: { id: string; name: string };
}

export interface ExternalRef {
  id: string;
  platform: 'META' | 'GOOGLE';
  level: 'CAMPAIGN' | 'AD_SET' | 'AD' | 'LEAD_FORM';
  externalId: string;
  label: string | null;
  createdAt: string;
}

export type Money = { currency: string; amountMinor: string }[];

export interface CampaignResults {
  model: Model;
  leads: number;
  qualified: number;
  siteVisitsCompleted: number;
  bookings: number;
  cancelledBookings: number;
  bookingValue: Money;
  received: Money;
  refunded: Money;
  collected: Money;
}

export interface ListItem {
  key: string;
  label: string;
  active: boolean;
  position: number;
}

export type Model = 'first' | 'last' | 'assisted';
export const MODELS: { key: Model; label: string; help: string }[] = [
  { key: 'first', label: 'First touch', help: 'Leads whose first inquiry came from this campaign' },
  { key: 'last', label: 'Last touch', help: 'Leads whose latest inquiry came from this campaign' },
  { key: 'assisted', label: 'Assisted', help: 'Leads with any inquiry from this campaign before they booked' },
];

export const STATUS_LABEL: Record<CampaignStatus, string> = {
  DRAFT: 'Draft',
  WAITING_APPROVAL: 'Waiting for approval',
  APPROVED: 'Approved',
  SCHEDULED: 'Scheduled',
  ACTIVE: 'Active',
  PAUSED: 'Paused',
  REJECTED: 'Rejected',
  COMPLETED: 'Completed',
  ARCHIVED: 'Archived',
};

/** What the button that moves a campaign to a status says. */
export const STATUS_ACTION: Partial<Record<CampaignStatus, string>> = {
  SCHEDULED: 'Schedule',
  ACTIVE: 'Start',
  PAUSED: 'Pause',
  COMPLETED: 'Complete',
  DRAFT: 'Back to draft',
};

export const statusTone = (s: CampaignStatus): 'neutral' | 'green' | 'amber' | 'red' =>
  s === 'ACTIVE' ? 'green' : s === 'PAUSED' || s === 'SCHEDULED' || s === 'WAITING_APPROVAL' ? 'amber' : s === 'REJECTED' ? 'red' : 'neutral';

export const TYPE_LABEL: Record<Campaign['type'], string> = { PAID: 'Paid', ORGANIC: 'Organic', OFFLINE: 'Offline' };

export const LEVEL_LABEL: Record<ExternalRef['level'], string> = {
  CAMPAIGN: 'Campaign',
  AD_SET: 'Ad set / ad group',
  AD: 'Ad',
  LEAD_FORM: 'Lead form',
};

export const MATCH_LABEL: Record<string, string> = {
  MANUAL: 'picked by hand',
  AD_ID: 'by ad id',
  UTM: 'by UTM tag',
  SOURCE: 'by lead source',
  NAME: 'by name',
  IMPORTED: 'from the old campaign name',
};

export const STEP_LABEL: Record<string, string> = {
  AD_ID: 'Ad id saved on a campaign',
  UTM: 'utm_campaign equal to a campaign code',
  SOURCE: 'The lead source’s campaign',
  NAME: 'Campaign name only (if switched on)',
};

/**
 * The page address with UTM tags, as the API builds a campaign's tracking link. utm_campaign is always the
 * campaign code, which is what links a lead to the campaign. Null when the page is not a web address.
 */
export function buildUtmLink(
  page: string,
  tags: { code: string; source?: string; medium?: string; content?: string; term?: string },
): string | null {
  let url: URL;
  try {
    url = new URL(page);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const set = (k: string, v?: string) => {
    if (v && v.trim()) url.searchParams.set(k, v.trim());
  };
  set('utm_source', tags.source);
  set('utm_medium', tags.medium);
  url.searchParams.set('utm_campaign', tags.code);
  set('utm_content', tags.content);
  set('utm_term', tags.term);
  return url.toString();
}
