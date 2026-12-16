/**
 * Plain names for the codes the database uses, so the assistant (and the people reading it) never see
 * PORTAL_MAGICBRICKS or PRE_LAUNCH. Kept in step with the web app's labels.
 */

export const SOURCE_LABELS: Record<string, string> = {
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

export const PROJECT_STATUS_LABELS: Record<string, string> = {
  PLANNED: 'Planned',
  PRE_LAUNCH: 'Pre-launch',
  LAUNCHED: 'Launched',
  READY_TO_MOVE: 'Ready to move',
  COMPLETED: 'Completed',
};

export const UNIT_STATUS_LABELS: Record<string, string> = {
  AVAILABLE: 'Available',
  HELD: 'Held',
  BLOCKED: 'Blocked',
  RESERVED: 'Reserved',
  BOOKED: 'Booked',
  SOLD: 'Sold',
};

export const QUALIFICATION_LABELS: Record<string, string> = {
  UNQUALIFIED: 'Not qualified yet',
  QUALIFIED: 'Qualified',
  DISQUALIFIED: 'Disqualified',
};

export const TASK_TYPE_LABELS: Record<string, string> = {
  FOLLOW_UP: 'Follow-up',
  CALL: 'Call',
  WHATSAPP: 'WhatsApp',
  EMAIL: 'Email',
  MEETING: 'Meeting',
  SITE_VISIT: 'Site visit',
  DOCUMENT: 'Document',
  OTHER: 'Other',
};

export const PRIORITY_LABELS: Record<string, string> = { LOW: 'Low', NORMAL: 'Normal', HIGH: 'High', URGENT: 'Urgent' };

export const ACTIVITY_LABELS: Record<string, string> = {
  NOTE: 'Note',
  CALL_LOGGED: 'Call',
  MESSAGE_RECEIVED: 'Message from the customer',
  MESSAGE_SENT: 'Message to the customer',
  AI_CALL: 'Voice agent call',
};

/** Every code with its plain name, for cleaning an answer. Longer codes first, so none is replaced inside another. */
export const ALL_CODES: [string, string][] = Object.entries({
  ...ACTIVITY_LABELS,
  ...TASK_TYPE_LABELS,
  ...PRIORITY_LABELS,
  ...QUALIFICATION_LABELS,
  ...UNIT_STATUS_LABELS,
  ...PROJECT_STATUS_LABELS,
  ...SOURCE_LABELS,
})
  // Plain words such as LOW or CALL are left alone unless written as a code (with an underscore).
  .filter(([code]) => code.includes('_') || code.length > 6)
  .sort((a, b) => b[0].length - a[0].length);

export const labelOf = (map: Record<string, string>, code: string | null | undefined) => (code ? (map[code] ?? code) : null);

/** "16 Dec 2026" from "2026-12-16". */
export function day(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1];
  return month ? `${d} ${month} ${y}` : iso;
}

/** "1,23,456" (Indian grouping). */
export const num = (n: number) => n.toLocaleString('en-IN');

/** "3 leads", "1 lead". */
export const count = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
