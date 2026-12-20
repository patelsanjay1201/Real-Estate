import type { SocialApprovalMode, SocialPlatform, SocialPostStatus, SocialTargetStatus } from '@reos/db';

/**
 * The rules of scheduled posts (ADR 0035), kept free of the database so they can be tested on their own.
 * These are the app's own checks; Meta checks again when it publishes.
 */

export const LIMITS = {
  instagramCaption: 2200,
  facebookCaption: 5000,
  hashtags: 30,
  images: 10,
  /** Instagram takes images between 4:5 (portrait) and 1.91:1 (landscape). */
  minRatio: 0.8,
  maxRatio: 1.91,
  minWidth: 320,
  /** Instagram's limit for a JPEG. */
  maxJpegBytes: 8 * 1024 * 1024,
} as const;

/** The longest a publish is retried: waits of 1, 2, 4 ... minutes, never more than this. */
export const MAX_RETRY_WAIT_MIN = 30;

export interface CheckImage {
  id: string;
  width: number;
  height: number;
  jpegSizeBytes: number;
  archived?: boolean;
}

export interface CheckRule {
  id: string;
  kind: 'REQUIRED_TEXT' | 'BANNED_WORDS' | 'RERA_NUMBER';
  value: string;
  projectId: string | null;
}

export interface CheckInput {
  caption: string;
  captionFacebook: string | null;
  captionInstagram: string | null;
  hashtags: string[];
  images: CheckImage[];
  platforms: SocialPlatform[];
  projectId: string | null;
  /** The project's RERA registration number, if it has one. */
  projectRera: string | null;
  rules: CheckRule[];
}

export interface CheckResult {
  /** A problem that stops the post from being submitted or approved. */
  level: 'error' | 'warning';
  code: string;
  message: string;
  platform?: SocialPlatform;
}

/** Hashtags as stored: without #, no spaces, unique, case kept. */
export function normalizeHashtags(tags: string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim().replace(/^#+/, '');
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

/** The text a platform gets: its own caption or the main one, then the hashtags. */
export function captionFor(
  platform: SocialPlatform,
  p: Pick<CheckInput, 'caption' | 'captionFacebook' | 'captionInstagram' | 'hashtags'>,
): string {
  const base = (platform === 'INSTAGRAM' ? p.captionInstagram : p.captionFacebook) ?? p.caption;
  const inText = new Set((base.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((h) => h.slice(1).toLowerCase()));
  const extra = p.hashtags.filter((h) => !inText.has(h.toLowerCase())).map((h) => `#${h}`);
  return extra.length ? `${base.trimEnd()}\n\n${extra.join(' ')}` : base;
}

const countHashtags = (text: string) => (text.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;

/**
 * Whether a caption mentions a price, discount or offer. Such a post always needs a second person's
 * approval, whatever the settings say. It errs on the side of asking: a false alarm costs one approval.
 */
export function mentionsPriceOrOffer(text: string): boolean {
  const t = text.toLowerCase();
  if (/[₹$€£]/.test(t)) return true;
  if (/\b(rs\.?|inr)\s*\d/.test(t) || /\d\s*(rs\.?|inr)\b/.test(t)) return true;
  if (/\d[\d,.]*\s*(lakh|lakhs|lac|lacs|crore|crores|cr|k)\b/.test(t)) return true;
  if (/\d+(\.\d+)?\s*%/.test(t)) return true;
  return /\b(offer|offers|discount|discounts|discounted|cashback|cash back|price|prices|priced|pricing|emi|deal|deals|sale|waiver|waived|free gold|freebie|no gst|stamp duty free|limited period)\b/.test(
    t,
  );
}

/** Whether this post needs a second person's approval under the organization's setting. */
export function needsApproval(mode: SocialApprovalMode, p: { projectId: string | null; offerDetected: boolean }): boolean {
  if (p.offerDetected) return true;
  if (mode === 'ALWAYS') return true;
  if (mode === 'PROJECT_OR_PRICE') return !!p.projectId;
  return false;
}

const includesText = (haystack: string, needle: string) => haystack.toLowerCase().includes(needle.trim().toLowerCase());

/** Every check run before a post is submitted and again before it is approved. */
export function checkPost(p: CheckInput): CheckResult[] {
  const out: CheckResult[] = [];
  if (!p.platforms.length) out.push({ level: 'error', code: 'NO_ACCOUNTS', message: 'Choose at least one account' });
  if (!p.images.length) out.push({ level: 'error', code: 'NO_IMAGES', message: 'Add at least one image' });
  if (p.images.length > LIMITS.images) {
    out.push({ level: 'error', code: 'TOO_MANY_IMAGES', message: `A post can have at most ${LIMITS.images} images` });
  }
  if (p.images.some((i) => i.archived))
    out.push({ level: 'error', code: 'IMAGE_ARCHIVED', message: 'An image was archived; choose another' });
  if (p.hashtags.length > LIMITS.hashtags) {
    out.push({ level: 'error', code: 'TOO_MANY_HASHTAGS', message: `Use at most ${LIMITS.hashtags} hashtags` });
  }

  for (const platform of new Set(p.platforms)) {
    const text = captionFor(platform, p);
    const max = platform === 'INSTAGRAM' ? LIMITS.instagramCaption : LIMITS.facebookCaption;
    if ([...text].length > max) {
      out.push({
        level: 'error',
        code: 'CAPTION_TOO_LONG',
        platform,
        message: `The ${label(platform)} caption with hashtags is ${[...text].length} characters; the limit is ${max}`,
      });
    }
    if (platform === 'INSTAGRAM') {
      if (countHashtags(text) > LIMITS.hashtags) {
        out.push({ level: 'error', code: 'TOO_MANY_HASHTAGS', platform, message: `Instagram allows at most ${LIMITS.hashtags} hashtags` });
      }
      p.images.forEach((img, i) => {
        const ratio = img.width / img.height;
        if (ratio < LIMITS.minRatio - 0.005 || ratio > LIMITS.maxRatio + 0.005) {
          out.push({
            level: 'error',
            code: 'IMAGE_RATIO',
            platform,
            message: `Image ${i + 1} is ${img.width}×${img.height}; Instagram takes images from 4:5 (portrait) to 1.91:1 (landscape)`,
          });
        }
        if (img.jpegSizeBytes > LIMITS.maxJpegBytes) {
          out.push({ level: 'error', code: 'IMAGE_TOO_LARGE', platform, message: `Image ${i + 1} is over 8 MB as a JPEG` });
        }
      });
      if (p.images.length > 1 && new Set(p.images.map((i) => (i.width / i.height).toFixed(2))).size > 1) {
        out.push({
          level: 'warning',
          code: 'CAROUSEL_CROPPED',
          platform,
          message: 'Instagram crops every image of a carousel to the shape of the first one',
        });
      }
    }
    p.images.forEach((img, i) => {
      if (img.width < LIMITS.minWidth) {
        out.push({ level: 'warning', code: 'IMAGE_SMALL', platform, message: `Image ${i + 1} is narrower than ${LIMITS.minWidth} pixels` });
      }
    });
  }

  // Compliance: the organization's own rules, plus the project's RERA number whenever it has one.
  const texts = [...new Set(p.platforms)].map((pl) => ({ platform: pl, text: captionFor(pl, p) }));
  if (!texts.length) texts.push({ platform: 'FACEBOOK_PAGE', text: captionFor('FACEBOOK_PAGE', p) });
  const applies = (r: CheckRule) => r.projectId === null || r.projectId === p.projectId;
  const required: { value: string; code: string; what: string }[] = [];
  if (p.projectRera?.trim())
    required.push({ value: p.projectRera, code: 'RERA_MISSING', what: `the project's RERA number (${p.projectRera})` });
  for (const r of p.rules.filter(applies)) {
    if (r.kind === 'RERA_NUMBER') required.push({ value: r.value, code: 'RERA_MISSING', what: `the RERA number ${r.value}` });
    if (r.kind === 'REQUIRED_TEXT') required.push({ value: r.value, code: 'REQUIRED_TEXT_MISSING', what: `"${r.value}"` });
  }
  for (const { platform, text } of texts) {
    for (const req of required) {
      if (!includesText(text, req.value)) {
        out.push({ level: 'error', code: req.code, platform, message: `The ${label(platform)} caption must include ${req.what}` });
      }
    }
    for (const r of p.rules.filter((x) => applies(x) && x.kind === 'BANNED_WORDS')) {
      if (includesText(text, r.value)) {
        out.push({ level: 'error', code: 'BANNED_WORDS', platform, message: `The ${label(platform)} caption must not say "${r.value}"` });
      }
    }
  }
  return dedupe(out);
}

function dedupe(rs: CheckResult[]) {
  const seen = new Set<string>();
  return rs.filter((r) => {
    const k = `${r.code}|${r.platform ?? ''}|${r.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const label = (p: SocialPlatform) => (p === 'INSTAGRAM' ? 'Instagram' : 'Facebook');

/** Minutes to wait before try number `attempts + 1`: 1, 2, 4, 8, 16, then 30. */
export function retryWaitMinutes(attempts: number): number {
  return Math.min(2 ** Math.max(0, attempts - 1), MAX_RETRY_WAIT_MIN);
}

/** A post's status from its accounts' results, once it has been scheduled. */
export function rollUp(current: SocialPostStatus, targets: SocialTargetStatus[]): SocialPostStatus {
  if (['DRAFT', 'WAITING_APPROVAL', 'CANCELLED'].includes(current)) return current;
  const live = targets.filter((s) => s !== 'CANCELLED');
  if (!live.length) return current === 'SCHEDULED' ? 'SCHEDULED' : 'CANCELLED';
  const published = live.filter((s) => s === 'PUBLISHED').length;
  const working = live.filter((s) => s === 'QUEUED' || s === 'PUBLISHING' || s === 'WAITING').length;
  if (published === live.length) return 'PUBLISHED';
  if (working) {
    // Still going: scheduled until the first try, publishing from then on.
    return current === 'SCHEDULED' && !published && live.every((s) => s === 'QUEUED' || s === 'WAITING') ? 'SCHEDULED' : 'PUBLISHING';
  }
  return published ? 'PARTLY_PUBLISHED' : 'FAILED';
}

/** A caption and its time can be changed until the first account starts publishing. */
export const EDITABLE: SocialPostStatus[] = ['DRAFT', 'WAITING_APPROVAL', 'SCHEDULED'];
