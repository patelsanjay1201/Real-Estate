import { computeCommission, effectiveStatus, maskTaxId, protectedUntil } from './partner-rules';

const pct = (bps: number) => ({ commissionType: 'PERCENT' as const, commissionRateBps: bps, commissionFixedMinor: null });

describe('partner rules', () => {
  it('works out a percentage in whole paise, rounding half up', () => {
    expect(computeCommission(pct(200), 850_000_000n)).toBe(17_000_000n);
    expect(computeCommission(pct(1), 4_999n)).toBe(0n);
    expect(computeCommission(pct(1), 5_000n)).toBe(1n);
    // Larger than a double can hold exactly.
    expect(computeCommission(pct(10_000), 9_007_199_254_740_993n)).toBe(9_007_199_254_740_993n);
  });
  it('uses a fixed amount whatever the price', () => {
    expect(computeCommission({ commissionType: 'FIXED', commissionRateBps: null, commissionFixedMinor: 5_000_000n }, 1n)).toBe(5_000_000n);
  });
  it('treats a protected registration as expired from its end time on', () => {
    const from = new Date('2026-01-01T00:00:00Z');
    const end = protectedUntil(from, 90);
    expect(end.toISOString()).toBe('2026-04-01T00:00:00.000Z');
    const r = { status: 'PROTECTED' as const, protectedUntil: end };
    expect(effectiveStatus(r, new Date(end.getTime() - 1))).toBe('PROTECTED');
    expect(effectiveStatus(r, end)).toBe('EXPIRED');
    expect(effectiveStatus({ ...r, status: 'RELEASED' }, end)).toBe('RELEASED');
  });
  it('masks tax numbers but keeps the last four characters', () => {
    expect(maskTaxId('ABCDE1234F')).toBe('******234F');
    expect(maskTaxId(null)).toBeNull();
  });
});
