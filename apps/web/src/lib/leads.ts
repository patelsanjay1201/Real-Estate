export type StageCategory = 'OPEN' | 'WON' | 'LOST';

export interface Stage {
  key: string;
  name: string;
  position: number;
  category: StageCategory;
  systemControlled: boolean;
  requiredFields: string[];
  next: string[];
}

export interface Contact {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  altPhone: string | null;
  city: string | null;
  /** true when the member lacks customer:pii:read: phone and email arrive masked (+91*******678). */
  masked?: boolean;
  consent: { call: boolean; whatsapp: boolean; sms: boolean; email: boolean; dnd: boolean; source: string | null; at: string | null };
  version: number;
}

export interface Lead {
  id: string;
  contact: Contact;
  source: string;
  sourceDetail: string | null;
  campaign: string | null;
  project: { id: string; name: string } | null;
  preferredUnitType: { id: string; name: string } | null;
  budgetMinMinor: string | null;
  budgetMaxMinor: string | null;
  bedrooms: number | null;
  requirements: string | null;
  owner: { id: string; fullName: string } | null;
  stage: { id: string; key: string; name: string; category: StageCategory };
  qualification: 'UNQUALIFIED' | 'QUALIFIED' | 'DISQUALIFIED';
  score: number | null;
  scoreOrigin: string | null;
  lastInteractionAt: string | null;
  nextFollowUpAt: string | null;
  responseSla: { dueAt: string; respondedAt: string | null; level: number; overdue: boolean } | null;
  mergedIntoId: string | null;
  stageChangedAt: string;
  lostReason: string | null;
  closedAt: string | null;
  createdAt: string;
  version: number;
}

export interface LeadDetail extends Lead {
  allowedNext: { key: string; name: string; category: StageCategory; requiredFields: string[] }[];
  otherInquiries: { id: string; project: { id: string; name: string } | null; stage: Lead['stage']; source: string; createdAt: string }[];
}

export interface Activity {
  id: string;
  type:
    | 'CREATED'
    | 'NOTE'
    | 'CALL_LOGGED'
    | 'STAGE_CHANGED'
    | 'ASSIGNED'
    | 'UPDATED'
    | 'REPEAT_INQUIRY'
    | 'TASK_COMPLETED'
    | 'SLA_ESCALATED'
    | 'MERGED'
    | 'MESSAGE_RECEIVED'
    | 'MESSAGE_SENT'
    | 'AI_CALL'
    | 'SITE_VISIT_SCHEDULED'
    | 'SITE_VISIT_RESCHEDULED'
    | 'SITE_VISIT_COMPLETED'
    | 'SITE_VISIT_NO_SHOW'
    | 'SITE_VISIT_CANCELLED'
    | 'BOOKING_REQUESTED'
    | 'BOOKING_APPROVED'
    | 'BOOKING_REJECTED'
    | 'BOOKING_WITHDRAWN'
    | 'BOOKING_CANCELLATION_REQUESTED'
    | 'BOOKING_CANCELLATION_REJECTED'
    | 'BOOKING_CANCELLED'
    | 'ONBOARDING_STARTED'
    | 'ONBOARDING_STEP_DONE'
    | 'ONBOARDING_COMPLETED'
    | 'DOCUMENT_UPLOADED'
    | 'DOCUMENT_VERIFIED'
    | 'DOCUMENT_REJECTED'
    | 'AGREEMENT_SENT'
    | 'AGREEMENT_SIGNED'
    | 'AGREEMENT_CONFIRMED'
    | 'AGREEMENT_RETURNED'
    | 'PAYMENT_PLAN_APPROVED'
    | 'PAYMENT_RECEIVED'
    | 'PAYMENT_BOUNCED'
    | 'REFUND_APPROVED'
    | 'REFUND_PAID'
    | 'PORTAL_ACCESS_GRANTED'
    | 'PORTAL_ACCESS_REVOKED'
    | 'PARTNER_REGISTERED'
    | 'PARTNER_PROTECTION_RELEASED'
    | 'TICKET_RAISED'
    | 'TICKET_RESOLVED'
    | 'TICKET_REOPENED'
    | 'TICKET_CLOSED'
    | 'WORKFLOW';
  leadId: string;
  origin: string;
  body: string | null;
  data: Record<string, unknown> | null;
  actor: { id: string; fullName: string | null } | null;
  createdAt: string;
}

export const SOURCES: Record<string, string> = {
  WEBSITE: 'Website',
  LANDING_PAGE: 'Landing page',
  GOOGLE_ADS: 'Google Ads',
  META_ADS: 'Meta Ads',
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  PORTAL_99ACRES: '99acres',
  PORTAL_MAGICBRICKS: 'MagicBricks',
  PORTAL_HOUSING: 'Housing.com',
  PORTAL_NOBROKER: 'NoBroker',
  WHATSAPP: 'WhatsApp',
  VOICE_AGENT: 'Voice agent',
  INCOMING_CALL: 'Incoming call',
  EMAIL: 'Email',
  WALK_IN: 'Walk-in',
  REFERRAL: 'Referral',
  CHANNEL_PARTNER: 'Channel partner',
  MANUAL: 'Manual entry',
  CSV_IMPORT: 'CSV import',
};

export const FIELD_LABELS: Record<string, string> = {
  projectId: 'project',
  preferredUnitTypeId: 'preferred unit type',
  budgetMaxMinor: 'maximum budget',
  nextFollowUpAt: 'a future follow-up date',
  email: 'email',
  lostReason: 'reason',
};

export const CALL_OUTCOMES = ['CONNECTED', 'NO_ANSWER', 'BUSY', 'SWITCHED_OFF', 'WRONG_NUMBER', 'CALLBACK_REQUESTED', 'NOT_INTERESTED'];

export const stageTone = (c: StageCategory) => (c === 'WON' ? 'green' : c === 'LOST' ? 'red' : 'neutral');

/** "3d", "5h", "12m": how long ago, for aging badges. */
export function ago(iso: string | null): string {
  if (!iso) return '—';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${mins}m`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h`;
  return `${Math.round(mins / 1440)}d`;
}
