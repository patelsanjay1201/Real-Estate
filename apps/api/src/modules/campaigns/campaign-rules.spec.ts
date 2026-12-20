import {
  codeFromName,
  isValidCode,
  normalizeCode,
  statusProblem,
  todayIn,
  trackingLink,
  TRANSITIONS,
  typeForChannel,
  channelForSource,
  withSuffix,
} from './campaign-rules';
import { net } from './campaign-results.service';

describe('campaign codes', () => {
  it.each([
    ['DIWALI-SKYVILLA', 'DIWALI-SKYVILLA'],
    ['diwali-skyvilla', 'DIWALI-SKYVILLA'],
    ['  Diwali Skyvilla  ', 'DIWALI-SKYVILLA'],
    ['diwali_skyvilla', 'DIWALI-SKYVILLA'],
    ['diwali  __ skyvilla', 'DIWALI-SKYVILLA'],
  ])('reads %p as %p', (raw, code) => expect(normalizeCode(raw)).toBe(code));

  it('accepts only letters and digits in groups joined by single dashes', () => {
    expect(isValidCode('DIWALI-2026')).toBe(true);
    expect(isValidCode('A')).toBe(false);
    expect(isValidCode('-DIWALI')).toBe(false);
    expect(isValidCode('DIWALI--X')).toBe(false);
    expect(isValidCode('DIWALI.X')).toBe(false);
    expect(isValidCode('X'.repeat(41))).toBe(false);
  });

  it('makes a code from a name', () => {
    expect(codeFromName('Diwali Offer – Skyvilla (2 BHK)')).toBe('DIWALI-OFFER-SKYVILLA-2-BHK');
    expect(codeFromName('Café Résidences')).toBe('CAFE-RESIDENCES');
    expect(codeFromName('!!!')).toBe('');
    expect(codeFromName('x'.repeat(60)).length).toBeLessThanOrEqual(36);
  });

  it('numbers a taken code within the length limit', () => {
    expect(withSuffix('DIWALI', 1)).toBe('DIWALI');
    expect(withSuffix('DIWALI', 2)).toBe('DIWALI-2');
    const long = withSuffix('A'.repeat(40), 12);
    expect(long).toHaveLength(40);
    expect(long.endsWith('-12')).toBe(true);
    expect(isValidCode(long)).toBe(true);
  });
});

describe('campaign status rules', () => {
  const check = (from: Parameters<typeof statusProblem>[0]['from'], to: Parameters<typeof statusProblem>[0]['to'], dates = {}) =>
    statusProblem({ from, to, today: '2026-12-20', startDate: null, endDate: null, ...dates })?.code ?? null;

  it('allows the documented moves and nothing into approval states', () => {
    expect(check('DRAFT', 'ACTIVE')).toBeNull();
    expect(check('ACTIVE', 'PAUSED')).toBeNull();
    expect(check('PAUSED', 'ACTIVE')).toBeNull();
    expect(check('ACTIVE', 'COMPLETED')).toBeNull();
    expect(check('DRAFT', 'WAITING_APPROVAL')).toBe('INVALID_STATUS_CHANGE');
    expect(check('DRAFT', 'APPROVED')).toBe('INVALID_STATUS_CHANGE');
    expect(check('COMPLETED', 'ACTIVE')).toBe('INVALID_STATUS_CHANGE');
    expect(check('DRAFT', 'ARCHIVED')).toBe('INVALID_STATUS_CHANGE');
    for (const next of Object.values(TRANSITIONS)) {
      expect(next).not.toContain('WAITING_APPROVAL');
      expect(next).not.toContain('ARCHIVED');
    }
  });

  it('needs a future start date to schedule, and a running end date to start', () => {
    expect(check('DRAFT', 'SCHEDULED')).toBe('START_DATE_REQUIRED');
    expect(check('DRAFT', 'SCHEDULED', { startDate: '2026-12-20' })).toBe('START_DATE_REQUIRED');
    expect(check('DRAFT', 'SCHEDULED', { startDate: '2026-12-21' })).toBeNull();
    expect(check('DRAFT', 'ACTIVE', { endDate: '2026-12-19' })).toBe('CAMPAIGN_ENDED');
    expect(check('DRAFT', 'ACTIVE', { endDate: '2026-12-20' })).toBeNull();
  });
});

describe('tracking link', () => {
  it('adds the UTM tags with the code as utm_campaign, replacing tags already there', () => {
    const link = trackingLink('https://example.com/skyvilla?ref=x&utm_campaign=old', {
      code: 'DIWALI-SKYVILLA',
      source: 'facebook',
      medium: 'paid social',
    });
    const u = new URL(link!);
    expect(u.searchParams.get('utm_campaign')).toBe('DIWALI-SKYVILLA');
    expect(u.searchParams.get('utm_source')).toBe('facebook');
    expect(u.searchParams.get('utm_medium')).toBe('paid social');
    expect(u.searchParams.get('ref')).toBe('x');
  });
  it('refuses what is not a web address', () => {
    expect(trackingLink('javascript:alert(1)', { code: 'X1' })).toBeNull();
    expect(trackingLink('not a url', { code: 'X1' })).toBeNull();
  });
});

describe('helpers', () => {
  it('gives channels a type and lead sources a channel', () => {
    expect(typeForChannel('meta_ads')).toBe('PAID');
    expect(typeForChannel('hoardings')).toBe('OFFLINE');
    expect(typeForChannel('website')).toBe('ORGANIC');
    expect(channelForSource('META_ADS')).toBe('meta_ads');
    expect(channelForSource('WALK_IN')).toBe('other');
  });
  it('reads today in the organization timezone', () => {
    expect(todayIn('Asia/Kolkata', new Date('2026-12-19T19:00:00Z'))).toBe('2026-12-20');
    expect(todayIn('UTC', new Date('2026-12-19T19:00:00Z'))).toBe('2026-12-19');
  });
  it('nets refunds off payments per currency, in paise', () => {
    expect(
      net(
        [
          { currency: 'INR', amountMinor: 1_000_000n },
          { currency: 'USD', amountMinor: 500n },
        ],
        [{ currency: 'INR', amountMinor: 250_001n }],
      ),
    ).toEqual([
      { currency: 'INR', amountMinor: 749_999n },
      { currency: 'USD', amountMinor: 500n },
    ]);
  });
});
