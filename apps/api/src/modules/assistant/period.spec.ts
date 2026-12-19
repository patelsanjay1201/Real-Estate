import { periodRange } from './tools';

describe('periodRange', () => {
  // Saturday 19 Dec 2026, 02:00 in Kolkata (still Friday 18th in UTC).
  const now = new Date('2026-12-18T20:30:00Z');
  const tz = 'Asia/Kolkata';
  it.each([
    ['today', '2026-12-19', '2026-12-19'],
    ['yesterday', '2026-12-18', '2026-12-18'],
    ['this_week', '2026-12-14', '2026-12-19'],
    ['last_week', '2026-12-07', '2026-12-13'],
    ['this_month', '2026-12-01', '2026-12-19'],
    ['last_month', '2026-11-01', '2026-11-30'],
    ['this_year', '2026-01-01', '2026-12-19'],
  ] as const)('%s is %s to %s in the organization timezone', (period, from, to) => {
    expect(periodRange(period, tz, now)).toEqual({ from, to });
  });
  it('handles January for last month', () => {
    expect(periodRange('last_month', 'UTC', new Date('2027-01-05T10:00:00Z'))).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });
});
