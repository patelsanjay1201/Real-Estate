/** Scheduled social posts (ADR 0035): types and labels shared by the social planner screens. */

export type SocialPlatform = 'FACEBOOK_PAGE' | 'INSTAGRAM';
export type SocialAccountStatus = 'CONNECTED' | 'NEEDS_RECONNECT' | 'DISCONNECTED';
export type SocialPostStatus =
  | 'DRAFT'
  | 'WAITING_APPROVAL'
  | 'SCHEDULED'
  | 'PUBLISHING'
  | 'PUBLISHED'
  | 'PARTLY_PUBLISHED'
  | 'FAILED'
  | 'CANCELLED';
export type SocialTargetStatus = 'WAITING' | 'QUEUED' | 'PUBLISHING' | 'PUBLISHED' | 'FAILED' | 'HELD' | 'CHECK_NEEDED' | 'CANCELLED';
export type SocialApprovalMode = 'ALWAYS' | 'PROJECT_OR_PRICE' | 'PRICE_ONLY';
export type ComplianceRuleKind = 'REQUIRED_TEXT' | 'BANNED_WORDS' | 'RERA_NUMBER';

export interface PersonRef {
  id: string;
  fullName: string;
}

export interface SocialAccount {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  name: string;
  username: string | null;
  pageExternalId: string | null;
  status: SocialAccountStatus;
  statusReason: string | null;
  connectMethod: 'FACEBOOK_LOGIN' | 'PASTED_TOKEN';
  /** Connected through the simulator: nothing it publishes reaches Facebook or Instagram. */
  simulated: boolean;
  hasToken: boolean;
  tokenExpiresAt: string | null;
  grantedPermissions: string[];
  lastCheckedAt: string | null;
  connectedBy: PersonRef | null;
  connectedAt: string;
  disconnectedAt: string | null;
  projects: { id: string; name: string }[];
  posters: PersonRef[];
  version: number;
}

export interface SocialSetup {
  provider: 'graph' | 'simulator' | 'none';
  /** The server runs the Meta simulator (SOCIAL_PROVIDER=simulator). */
  simulated: boolean;
  connected: boolean;
  facebookLogin: boolean;
  secretsConfigured: boolean;
  publicUrl: { set: boolean; https: boolean };
  redirectUri: string;
  graphVersion: string;
}

export interface LoginSelection {
  selectionId: string;
  expiresInSeconds: number;
  grantedPermissions: string[];
  missingPermissions: string[];
  pages: {
    id: string;
    name: string;
    alreadyConnected: boolean;
    instagram: { id: string; username: string | null; name: string | null; alreadyConnected: boolean } | null;
  }[];
}

export interface MediaAsset {
  id: string;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  jpegSizeBytes: number;
  width: number;
  height: number;
  checksum: string;
  virusScan: { status: string; scannedAt: string | null; engine: string | null };
  project: { id: string; name: string } | null;
  campaign: { id: string; code: string; name: string } | null;
  category: string | null;
  rightsOwner: string | null;
  licence: string | null;
  consentNote: string | null;
  archived: boolean;
  uploadedBy: PersonRef | null;
  uploadedAt: string;
  version: number;
}

export interface CheckResult {
  level: 'error' | 'warning';
  code: string;
  message: string;
  platform?: SocialPlatform;
}

export interface PostTarget {
  id: string;
  account: { id: string; platform: SocialPlatform; name: string; username: string | null; status: SocialAccountStatus; simulated: boolean };
  platform: SocialPlatform;
  status: SocialTargetStatus;
  metaPostId: string | null;
  permalink: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  publishedAt: string | null;
  manual: boolean;
  allowed: { retry: boolean; markPublished: boolean };
}

export interface SocialPost {
  id: string;
  status: SocialPostStatus;
  caption: string;
  captionFacebook: string | null;
  captionInstagram: string | null;
  hashtags: string[];
  scheduledAt: string;
  project: { id: string; name: string; reraNumber: string | null } | null;
  campaign: { id: string; code: string; name: string } | null;
  festival: { id: string; name: string; date: string } | null;
  needsApproval: boolean;
  offerDetected: boolean;
  author: PersonRef | null;
  submittedBy: PersonRef | null;
  submittedAt: string | null;
  decidedBy: PersonRef | null;
  decidedAt: string | null;
  decisionNote: string | null;
  cancelledAt: string | null;
  media: { position: number; id: string; originalName: string; width: number; height: number; jpegSizeBytes: number; archived: boolean }[];
  targets: PostTarget[];
  checks?: CheckResult[];
  createdAt: string;
  updatedAt: string;
  version: number;
  allowed: { edit: boolean; submit: boolean; approve: boolean; sendBack: boolean; cancel: boolean };
}

export interface SocialSettings {
  postApproval: SocialApprovalMode;
  latePublishMinutes: number;
  publishMaxAttempts: number;
  version: number;
}

export interface Festival {
  id: string;
  name: string;
  date: string;
  year: number;
  reminderDays: number;
  confirmedBy: PersonRef | null;
  confirmedAt: string | null;
  remindedAt: string | null;
  posts: { id: string; status: SocialPostStatus }[];
}

export interface ComplianceRule {
  id: string;
  kind: ComplianceRuleKind;
  value: string;
  project: { id: string; name: string } | null;
  active: boolean;
  createdAt: string;
}

/** What the simulator recorded for one simulated post: exactly what Meta would have received. */
export interface SimulatedPost {
  id: string;
  platform: SocialPlatform;
  accountExternalId: string;
  message: string | null;
  images: { contentType: string; bytes: number }[];
  createdAt: string;
  postId: string;
}

/** Limits Meta sets (mirrors the API's checks, which have the final say). */
export const LIMITS = { instagramCaption: 2200, facebookCaption: 5000, hashtags: 30, images: 10 } as const;

export const PLATFORM_LABEL: Record<SocialPlatform, string> = { FACEBOOK_PAGE: 'Facebook Page', INSTAGRAM: 'Instagram' };

export const POST_STATUS_LABEL: Record<SocialPostStatus, string> = {
  DRAFT: 'Draft',
  WAITING_APPROVAL: 'Waiting for approval',
  SCHEDULED: 'Scheduled',
  PUBLISHING: 'Publishing',
  PUBLISHED: 'Published',
  PARTLY_PUBLISHED: 'Partly published',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export const TARGET_STATUS_LABEL: Record<SocialTargetStatus, string> = {
  WAITING: 'Waiting',
  QUEUED: 'Queued',
  PUBLISHING: 'Publishing',
  PUBLISHED: 'Published',
  FAILED: 'Failed',
  HELD: 'On hold',
  CHECK_NEEDED: 'Check on Meta',
  CANCELLED: 'Cancelled',
};

export const ACCOUNT_STATUS_LABEL: Record<SocialAccountStatus, string> = {
  CONNECTED: 'Connected',
  NEEDS_RECONNECT: 'Needs reconnecting',
  DISCONNECTED: 'Disconnected',
};

export const APPROVAL_LABEL: Record<SocialApprovalMode, string> = {
  ALWAYS: 'Every post needs approval',
  PROJECT_OR_PRICE: 'Posts about a project, a price or an offer need approval',
  PRICE_ONLY: 'Only posts that mention a price or an offer need approval',
};

export const RULE_KIND_LABEL: Record<ComplianceRuleKind, string> = {
  REQUIRED_TEXT: 'Text every post must include',
  BANNED_WORDS: 'Words a post must not use',
  RERA_NUMBER: 'RERA number a project post must show',
};

export type Tone = 'neutral' | 'green' | 'amber' | 'red';

export function postTone(s: SocialPostStatus): Tone {
  if (s === 'PUBLISHED') return 'green';
  if (s === 'FAILED') return 'red';
  if (s === 'WAITING_APPROVAL' || s === 'PARTLY_PUBLISHED' || s === 'PUBLISHING') return 'amber';
  return 'neutral';
}

export function targetTone(s: SocialTargetStatus): Tone {
  if (s === 'PUBLISHED') return 'green';
  if (s === 'FAILED') return 'red';
  if (s === 'HELD' || s === 'CHECK_NEEDED') return 'amber';
  return 'neutral';
}

export const accountLabel = (a: { platform: SocialPlatform; name: string; username: string | null }) =>
  a.platform === 'INSTAGRAM' && a.username ? `@${a.username}` : a.name;

/** The caption a platform gets (same rule as the API): its own caption if set, else the shared one, plus hashtags not already in it. */
export function captionFor(
  p: { caption: string; captionFacebook: string | null; captionInstagram: string | null; hashtags: string[] },
  platform: SocialPlatform,
) {
  const base = (platform === 'INSTAGRAM' ? p.captionInstagram : p.captionFacebook) ?? p.caption;
  const inText = new Set((base.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((h) => h.slice(1).toLowerCase()));
  const extra = p.hashtags.filter((h) => !inText.has(h.toLowerCase())).map((h) => `#${h}`);
  return extra.length ? `${base.trimEnd()}\n\n${extra.join(' ')}` : base;
}
