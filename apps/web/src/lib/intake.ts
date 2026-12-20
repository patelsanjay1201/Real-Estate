export type IntakeStatus = 'CREATED' | 'REPEAT' | 'REJECTED' | 'SPAM' | 'TEST';

export interface IntakeSource {
  id: string;
  name: string;
  kind: 'WEB_FORM' | 'API' | 'EMAIL' | 'GOOGLE_LEAD_FORM' | 'META_LEAD_ADS' | 'WHATSAPP' | 'VOICE_AGENT';
  channel: string;
  project: { id: string; name: string } | null;
  campaign: string | null;
  /** The campaign record its leads count for (ADR 0034). */
  campaignRecord: { id: string; code: string; name: string; status: string } | null;
  owner: { id: string; fullName: string; active: boolean } | null;
  allowedOrigins: string[];
  allowedSenders: string[];
  metaPageId: string | null;
  metaFormIds: string[];
  /** Whether an access token (Meta Page or WhatsApp) is saved. The token itself is never sent to the browser. */
  hasPageToken: boolean;
  pageTokenSetAt: string | null;
  whatsappPhoneNumberId: string | null;
  whatsappDisplayPhone: string | null;
  voiceAgentId: string | null;
  redirectUrl: string | null;
  active: boolean;
  keyPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
  version: number;
  last30Days?: Record<IntakeStatus, number>;
}

export interface SpamProtection {
  captcha: string | null;
  honeypot: boolean;
  rateLimited: boolean;
}

export interface Intake {
  id: string;
  status: IntakeStatus;
  reason: string | null;
  leadId: string | null;
  externalRef: string | null;
  phoneLast4: string | null;
  fields: string[];
  consent: boolean;
  attribution: Record<string, string>;
  /** Lead-alert emails: sender and subject; the text only for rejected ones. */
  email: { from: string | null; subject: string; text: string | null } | null;
  /** Ad platform leads: the form and campaign ids the platform sent. */
  ad: { platform: 'google' | 'meta'; formId: string | null; campaignId: string | null; adId: string | null } | null;
  origin: string | null;
  createdAt: string;
}

/** Channels a lead source can tag its leads with (matches the API). */
export const INTAKE_CHANNELS = [
  'WEBSITE',
  'LANDING_PAGE',
  'GOOGLE_ADS',
  'META_ADS',
  'FACEBOOK',
  'INSTAGRAM',
  'PORTAL_99ACRES',
  'PORTAL_MAGICBRICKS',
  'PORTAL_HOUSING',
  'PORTAL_NOBROKER',
  'EMAIL',
  'WHATSAPP',
  'VOICE_AGENT',
  'INCOMING_CALL',
  'REFERRAL',
  'CHANNEL_PARTNER',
];

export const KINDS = {
  WEB_FORM: 'Website form',
  API: 'Server to server',
  EMAIL: 'Lead-alert emails',
  GOOGLE_LEAD_FORM: 'Google Ads lead form',
  META_LEAD_ADS: 'Meta lead ads',
  WHATSAPP: 'WhatsApp number',
  VOICE_AGENT: 'AI voice agent',
} as const;

/** Whether the platform mailbox for lead-alert emails is set up, and how its last check went. */
export interface InboxStatus {
  provider: string;
  connected: boolean;
  address: string | null;
  lastCheckAt: string | null;
  lastError: string | null;
  lastResult: { fetched: number; done: number; retry: number } | null;
}

export const STATUS_TEXT: Record<IntakeStatus, string> = {
  CREATED: 'New lead',
  REPEAT: 'Added to existing lead',
  REJECTED: 'Rejected',
  SPAM: 'Spam',
  TEST: 'Test (no lead)',
};
export const statusTone = (s: IntakeStatus) =>
  s === 'CREATED' ? 'green' : s === 'REPEAT' || s === 'TEST' ? 'neutral' : s === 'REJECTED' ? 'amber' : 'red';

export interface MetaEvent {
  id: string;
  leadgenId: string;
  formId: string | null;
  adId: string | null;
  status: 'PENDING' | 'DONE' | 'IGNORED' | 'FAILED';
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  intakeId: string | null;
  createdAt: string;
}

export interface MetaStatus {
  provider: 'graph' | 'none';
  secretsConfigured: boolean;
  callbackPath: string;
  lastWebhookAt: string | null;
}

export interface WhatsAppStatus {
  provider: 'cloud' | 'none';
  secretsConfigured: boolean;
  callbackPath: string;
  lastWebhookAt: string | null;
}

export interface VoiceStatus {
  provider: 'elevenlabs' | 'none';
  secretsConfigured: boolean;
  callbackPath: string;
  lastWebhookAt: string | null;
}

/** Where Google Ads posts lead form submissions. */
export const googleWebhookUrl = () => `${window.location.origin}/api/v1/ingest/google-lead-forms`;

/** The public capture address, as visitors' browsers and partner servers reach it. */
export const captureUrl = () => `${window.location.origin}/api/v1/ingest/leads`;

/** A ready-to-paste HTML form. The key is public by design: it can only add leads to this one source. */
export function formSnippet(key: string, withScript: boolean): string {
  const url = captureUrl();
  const form = `<form id="reos-lead-form" action="${url}" method="POST">
  <input type="hidden" name="_key" value="${key}">
  <!-- Leave this hidden field empty: it catches spam bots. -->
  <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
  <label>Name <input name="name" required maxlength="120"></label>
  <label>Phone <input name="phone" type="tel" required></label>
  <label>Email <input name="email" type="email"></label>
  <label>What are you looking for? <textarea name="message" maxlength="2000"></textarea></label>
  <label><input type="checkbox" name="consent"> I agree to be contacted on WhatsApp, SMS and email</label>
  <button type="submit">Request a call back</button>
</form>`;
  if (!withScript) return form;
  return `${form}
<script>
  // Sends the form without leaving the page and keeps campaign tags (utm_*) from the address bar.
  document.getElementById('reos-lead-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var data = Object.fromEntries(new FormData(this));
    new URLSearchParams(location.search).forEach(function (v, k) { if (k.indexOf('utm_') === 0) data[k] = v; });
    data.page_url = location.href;
    var res = await fetch(this.action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    this.innerHTML = res.ok ? '<p>Thank you. We will call you shortly.</p>' : '<p>Sorry, something went wrong. Please check your phone number and try again.</p>';
  });
</script>`;
}

export function curlSnippet(key: string): string {
  return `curl -X POST ${captureUrl()} \\
  -H "X-Api-Key: ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Asha Rao","phone":"+919800000000","email":"asha@example.com","message":"2 BHK","external_id":"your-own-id-123","utm_campaign":"Diwali"}'`;
}
