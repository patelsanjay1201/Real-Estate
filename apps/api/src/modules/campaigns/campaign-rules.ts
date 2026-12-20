import type { CampaignStatus, CampaignType } from '@reos/db';

/**
 * Pure campaign rules (ADR 0034): codes, the status rules and the tracking link. Kept apart from the
 * services so they can be tested without a database.
 */

/** A campaign code: upper case letters and digits in groups joined by single dashes, 2 to 40 characters. */
export const CODE_RE = /^[A-Z0-9]+(-[A-Z0-9]+)*$/;
export const CODE_MAX = 40;

/**
 * Brings a code, or a utm_campaign tag, to its canonical form: trimmed, upper case, with spaces and
 * underscores read as dashes. So "diwali_skyvilla", " Diwali Skyvilla " and "DIWALI-SKYVILLA" are one code.
 */
export function normalizeCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-');
}

export const isValidCode = (code: string) => code.length >= 2 && code.length <= CODE_MAX && CODE_RE.test(code);

/** A code made from a name: every run of other characters becomes one dash. Empty when the name has no letters or digits. */
export function codeFromName(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base.slice(0, CODE_MAX - 4).replace(/-+$/, '');
}

/** The code with a numbered suffix (-2, -3, ...) to make it unique, kept within the length limit. */
export function withSuffix(code: string, n: number): string {
  if (n <= 1) return code;
  const suffix = `-${n}`;
  return `${code.slice(0, CODE_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
}

/**
 * Status changes a person may make with campaign:manage (Milestone M1). WAITING_APPROVAL, APPROVED and
 * REJECTED belong to budget approval (Milestone M3): nothing moves a campaign into them yet, but a
 * campaign in them can still be moved on. ARCHIVED is reached only through archive().
 */
export const TRANSITIONS: Record<CampaignStatus, CampaignStatus[]> = {
  DRAFT: ['SCHEDULED', 'ACTIVE'],
  WAITING_APPROVAL: ['DRAFT'],
  APPROVED: ['SCHEDULED', 'ACTIVE'],
  REJECTED: ['DRAFT'],
  SCHEDULED: ['ACTIVE', 'DRAFT'],
  ACTIVE: ['PAUSED', 'COMPLETED'],
  PAUSED: ['ACTIVE', 'COMPLETED'],
  COMPLETED: [],
  ARCHIVED: [],
};

/** A running campaign is paused or completed before it is archived, so nothing is archived by accident. */
export const ARCHIVABLE: CampaignStatus[] = ['DRAFT', 'APPROVED', 'REJECTED', 'SCHEDULED', 'PAUSED', 'COMPLETED'];

export interface StatusCheck {
  from: CampaignStatus;
  to: CampaignStatus;
  /** YYYY-MM-DD, in the organization's timezone. */
  today: string;
  startDate: string | null;
  endDate: string | null;
}

/** Null when the change is allowed, otherwise the problem code and message. */
export function statusProblem(c: StatusCheck): { code: string; message: string } | null {
  if (c.from === c.to) return null;
  if (!TRANSITIONS[c.from].includes(c.to)) {
    return { code: 'INVALID_STATUS_CHANGE', message: `A ${label(c.from)} campaign cannot be made ${label(c.to)}` };
  }
  if (c.to === 'SCHEDULED' && (!c.startDate || c.startDate <= c.today)) {
    return { code: 'START_DATE_REQUIRED', message: 'A scheduled campaign needs a start date after today' };
  }
  if (c.to === 'ACTIVE' && c.endDate && c.endDate < c.today) {
    return { code: 'CAMPAIGN_ENDED', message: 'The campaign’s end date has passed; change it before starting the campaign' };
  }
  return null;
}

const label = (s: CampaignStatus) => s.toLowerCase().replace('_', ' ');

/** A sensible type for a channel, used when none is given. */
export function typeForChannel(channel: string): CampaignType {
  if (channel === 'meta_ads' || channel === 'google_ads') return 'PAID';
  if (channel === 'print' || channel === 'hoardings' || channel === 'events') return 'OFFLINE';
  return 'ORGANIC';
}

/** The campaign channel that best fits a lead source, for campaigns made from old leads. */
export function channelForSource(source: string): string {
  const map: Record<string, string> = {
    META_ADS: 'meta_ads',
    FACEBOOK: 'facebook_organic',
    INSTAGRAM: 'instagram_organic',
    GOOGLE_ADS: 'google_ads',
    WEBSITE: 'website',
    LANDING_PAGE: 'website',
    WHATSAPP: 'whatsapp',
    PORTAL_99ACRES: 'property_portals',
    PORTAL_MAGICBRICKS: 'property_portals',
    PORTAL_HOUSING: 'property_portals',
    PORTAL_NOBROKER: 'property_portals',
    REFERRAL: 'referral',
    CHANNEL_PARTNER: 'referral',
  };
  return map[source] ?? 'other';
}

/**
 * The landing page with the campaign's UTM tags added. utm_campaign is always the code, which is what the
 * attribution matcher reads. Tags already on the page are replaced. Null when the page is not a web address.
 */
export function trackingLink(
  page: string,
  tags: { code: string; source?: string | null; medium?: string | null; content?: string | null; term?: string | null },
): string | null {
  let url: URL;
  try {
    url = new URL(page);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const set = (k: string, v?: string | null) => {
    if (v && v.trim()) url.searchParams.set(k, v.trim());
  };
  set('utm_source', tags.source);
  set('utm_medium', tags.medium);
  url.searchParams.set('utm_campaign', tags.code);
  set('utm_content', tags.content);
  set('utm_term', tags.term);
  return url.toString();
}

/** Today's date (YYYY-MM-DD) in the timezone. */
export function todayIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** A date column (midnight UTC) as YYYY-MM-DD. */
export const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
