import { MediaLinkSigner } from './media-link';
import {
  captionFor,
  checkPost,
  mentionsPriceOrOffer,
  needsApproval,
  normalizeHashtags,
  retryWaitMinutes,
  rollUp,
  type CheckInput,
} from './social-rules';

const img = (w = 1080, h = 1080, extra: Partial<{ jpegSizeBytes: number; archived: boolean }> = {}) => ({
  id: `m${w}x${h}`,
  width: w,
  height: h,
  jpegSizeBytes: 200_000,
  ...extra,
});
const base = (o: Partial<CheckInput> = {}): CheckInput => ({
  caption: 'Homes in Pune',
  captionFacebook: null,
  captionInstagram: null,
  hashtags: [],
  images: [img()],
  platforms: ['FACEBOOK_PAGE', 'INSTAGRAM'],
  projectId: null,
  projectRera: null,
  rules: [],
  ...o,
});
const codes = (o: Partial<CheckInput>) => checkPost(base(o)).map((c) => `${c.level}:${c.code}${c.platform ? `:${c.platform}` : ''}`);

describe('social post rules', () => {
  describe('price and offer detection', () => {
    it.each([
      'Diwali offer on 2 BHK',
      'Flat 10% discount this week',
      'Starting ₹45 lakh',
      'Only Rs 50,000 to book',
      'Rs.5000 booking amount',
      'INR 75 lakhs onwards',
      '2 BHK at 65 lakhs',
      '1.2 Cr onwards',
      'No GST till Sunday',
      'Easy EMI available',
      'Cashback on booking',
      'Prices revised from Monday',
    ])('flags "%s"', (t) => expect(mentionsPriceOrOffer(t)).toBe(true));
    it.each([
      'Happy Diwali from Alpha Homes',
      'Possession in 2027, RERA P52100012345',
      'Visit our site this Sunday',
      'Prime location near the metro',
    ])('leaves "%s"', (t) => expect(mentionsPriceOrOffer(t)).toBe(false));
  });

  describe('when approval is needed', () => {
    it('always for prices and offers, whatever the setting', () => {
      for (const mode of ['ALWAYS', 'PROJECT_OR_PRICE', 'PRICE_ONLY'] as const)
        expect(needsApproval(mode, { projectId: null, offerDetected: true })).toBe(true);
    });
    it('follows the setting otherwise', () => {
      expect(needsApproval('ALWAYS', { projectId: null, offerDetected: false })).toBe(true);
      expect(needsApproval('PROJECT_OR_PRICE', { projectId: 'p', offerDetected: false })).toBe(true);
      expect(needsApproval('PROJECT_OR_PRICE', { projectId: null, offerDetected: false })).toBe(false);
      expect(needsApproval('PRICE_ONLY', { projectId: 'p', offerDetected: false })).toBe(false);
    });
  });

  describe('captions and hashtags', () => {
    it('stores hashtags without # and once each', () => {
      expect(normalizeHashtags(['#Pune', 'pune', ' ##Homes ', '', 'RealEstate'])).toEqual(['Pune', 'Homes', 'RealEstate']);
    });
    it('uses the platform caption when there is one and adds hashtags not already in it', () => {
      const p = { caption: 'Main', captionFacebook: null, captionInstagram: 'Insta #Pune', hashtags: ['Pune', 'Homes'] };
      expect(captionFor('INSTAGRAM', p)).toBe('Insta #Pune\n\n#Homes');
      expect(captionFor('FACEBOOK_PAGE', p)).toBe('Main\n\n#Pune #Homes');
    });
  });

  describe('checks', () => {
    it('passes a plain post', () => expect(checkPost(base())).toEqual([]));
    it('needs accounts and images', () => {
      expect(codes({ platforms: [], images: [] })).toEqual(expect.arrayContaining(['error:NO_ACCOUNTS', 'error:NO_IMAGES']));
    });
    it('limits Instagram captions to 2,200 characters with hashtags, and Facebook to 5,000', () => {
      expect(codes({ caption: 'a'.repeat(2200) })).toEqual([]);
      expect(codes({ caption: 'a'.repeat(2195), hashtags: ['Pune'] })).toContain('error:CAPTION_TOO_LONG:INSTAGRAM');
      expect(codes({ caption: 'a'.repeat(2201) })).not.toContain('error:CAPTION_TOO_LONG:FACEBOOK_PAGE');
      expect(codes({ caption: 'a'.repeat(5001), platforms: ['FACEBOOK_PAGE'] })).toContain('error:CAPTION_TOO_LONG:FACEBOOK_PAGE');
    });
    it('limits hashtags to 30, counting those in the caption', () => {
      const thirty = Array.from({ length: 30 }, (_, i) => `t${i}`);
      expect(codes({ hashtags: thirty })).toEqual([]);
      expect(codes({ hashtags: [...thirty, 'one'] })).toContain('error:TOO_MANY_HASHTAGS');
      expect(codes({ caption: '#extra in text', hashtags: thirty })).toContain('error:TOO_MANY_HASHTAGS:INSTAGRAM');
    });
    it('keeps Instagram images between 4:5 and 1.91:1 and under 8 MB', () => {
      expect(codes({ images: [img(1080, 1350)] })).toEqual([]);
      expect(codes({ images: [img(1080, 566)] })).toEqual([]);
      expect(codes({ images: [img(1080, 1920)] })).toContain('error:IMAGE_RATIO:INSTAGRAM');
      expect(codes({ images: [img(2000, 1000)] })).toContain('error:IMAGE_RATIO:INSTAGRAM');
      expect(codes({ images: [img(1080, 1920)], platforms: ['FACEBOOK_PAGE'] })).toEqual([]);
      expect(codes({ images: [img(1080, 1080, { jpegSizeBytes: 9 * 1024 * 1024 })] })).toContain('error:IMAGE_TOO_LARGE:INSTAGRAM');
    });
    it('allows up to 10 images and warns when a carousel mixes shapes', () => {
      expect(codes({ images: Array.from({ length: 11 }, () => img()) })).toContain('error:TOO_MANY_IMAGES');
      expect(codes({ images: [img(1080, 1080), img(1080, 1350)] })).toContain('warning:CAROUSEL_CROPPED:INSTAGRAM');
      expect(codes({ images: [img(1080, 1080, { archived: true })] })).toContain('error:IMAGE_ARCHIVED');
    });
    it("requires the project's RERA number when it has one", () => {
      expect(codes({ projectId: 'p1', projectRera: 'P52100012345' })).toEqual([
        'error:RERA_MISSING:FACEBOOK_PAGE',
        'error:RERA_MISSING:INSTAGRAM',
      ]);
      expect(codes({ projectId: 'p1', projectRera: 'P52100012345', caption: 'Homes. RERA p52100012345' })).toEqual([]);
      // Only the Instagram caption lacks it.
      expect(codes({ projectId: 'p1', projectRera: 'P521', caption: 'RERA P521', captionInstagram: 'No number' })).toEqual([
        'error:RERA_MISSING:INSTAGRAM',
      ]);
    });
    it('applies required text, banned words and extra RERA numbers, per project or to all', () => {
      const rules = [
        { id: 'r1', kind: 'REQUIRED_TEXT' as const, value: 'T&C apply', projectId: null },
        { id: 'r2', kind: 'BANNED_WORDS' as const, value: 'guaranteed returns', projectId: null },
        { id: 'r3', kind: 'RERA_NUMBER' as const, value: 'MAHA-9', projectId: 'p2' },
      ];
      expect(codes({ rules, caption: 'Homes. T&C apply' })).toEqual([]);
      expect(codes({ rules, caption: 'Homes' })).toContain('error:REQUIRED_TEXT_MISSING:INSTAGRAM');
      expect(codes({ rules, caption: 'Guaranteed Returns! T&C apply' })).toContain('error:BANNED_WORDS:FACEBOOK_PAGE');
      expect(codes({ rules, caption: 'Homes. T&C apply', projectId: 'p2' })).toContain('error:RERA_MISSING:FACEBOOK_PAGE');
      expect(codes({ rules, caption: 'Homes. T&C apply', projectId: 'p1' })).toEqual([]);
    });
  });

  describe('publishing', () => {
    it('waits 1, 2, 4, 8, 16, then 30 minutes between tries', () => {
      expect([1, 2, 3, 4, 5, 6, 7].map(retryWaitMinutes)).toEqual([1, 2, 4, 8, 16, 30, 30]);
    });
    it("rolls a post's status up from its accounts", () => {
      expect(rollUp('SCHEDULED', ['QUEUED', 'QUEUED'])).toBe('SCHEDULED');
      expect(rollUp('SCHEDULED', ['PUBLISHING', 'QUEUED'])).toBe('PUBLISHING');
      expect(rollUp('PUBLISHING', ['PUBLISHED', 'QUEUED'])).toBe('PUBLISHING');
      expect(rollUp('PUBLISHING', ['PUBLISHED', 'PUBLISHED'])).toBe('PUBLISHED');
      expect(rollUp('PUBLISHING', ['PUBLISHED', 'FAILED'])).toBe('PARTLY_PUBLISHED');
      expect(rollUp('PUBLISHING', ['PUBLISHED', 'HELD'])).toBe('PARTLY_PUBLISHED');
      expect(rollUp('PUBLISHING', ['FAILED', 'CHECK_NEEDED'])).toBe('FAILED');
      expect(rollUp('PUBLISHING', ['PUBLISHED', 'CANCELLED'])).toBe('PUBLISHED');
      expect(rollUp('WAITING_APPROVAL', ['WAITING'])).toBe('WAITING_APPROVAL');
      expect(rollUp('FAILED', ['QUEUED', 'FAILED'])).toBe('PUBLISHING');
    });
  });
});

describe('signed media links', () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  const signer = new MediaLinkSigner(key);
  const org = '0190d6a0-0000-7000-8000-000000000001';
  const media = '0190d6a0-0000-7000-8000-000000000002';
  const now = new Date('2026-12-20T10:00:00Z');

  it('opens a fresh link to the file it names', () => {
    const tok = signer.sign(org, media, new Date(now.getTime() + 60_000));
    expect(signer.verify(tok, now)).toEqual({ organizationId: org, mediaId: media });
  });
  it('refuses an expired link', () => {
    const tok = signer.sign(org, media, new Date(now.getTime() + 60_000));
    expect(signer.verify(tok, new Date(now.getTime() + 61_000))).toBeNull();
  });
  it('refuses a link changed in any way', () => {
    const tok = signer.sign(org, media, new Date(now.getTime() + 60_000));
    const [body, sig] = tok.split('.');
    const other = Buffer.from(Buffer.from(body, 'base64url').toString().replace(media, org)).toString('base64url');
    expect(signer.verify(`${other}.${sig}`, now)).toBeNull();
    expect(signer.verify(`${body}.${sig.slice(0, -2)}AA`, now)).toBeNull();
    expect(signer.verify(`${body}`, now)).toBeNull();
    expect(signer.verify('garbage.garbage.garbage', now)).toBeNull();
  });
  it('refuses a link signed with another key', () => {
    const tok = new MediaLinkSigner(Buffer.alloc(32, 8).toString('base64')).sign(org, media, new Date(now.getTime() + 60_000));
    expect(signer.verify(tok, now)).toBeNull();
  });
  it('signs nothing without a key', () => {
    const none = new MediaLinkSigner(undefined);
    expect(none.configured).toBe(false);
    expect(none.verify('a.b', now)).toBeNull();
  });
});
