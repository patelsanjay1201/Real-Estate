import type { CommissionType, PartnerRegistrationStatus } from '@reos/db';

export interface CommissionTerms {
  commissionType: CommissionType | null;
  commissionRateBps: number | null;
  commissionFixedMinor: bigint | null;
}

/** What the terms give on an agreed price, in minor units, rounded to the nearest (half up). Integer arithmetic only. */
export function computeCommission(terms: CommissionTerms, agreedPriceMinor: bigint): bigint {
  if (terms.commissionType === 'FIXED') return terms.commissionFixedMinor ?? 0n;
  if (terms.commissionType === 'PERCENT') return (agreedPriceMinor * BigInt(terms.commissionRateBps ?? 0) + 5_000n) / 10_000n;
  return 0n;
}

/** The last moment a registration made at `from` protects its customer. */
export const protectedUntil = (from: Date, days: number) => new Date(from.getTime() + days * 86_400_000);

/** A protected registration past its date has expired, whether or not the row says so yet. */
export function effectiveStatus(
  r: { status: PartnerRegistrationStatus; protectedUntil: Date | null },
  now = new Date(),
): PartnerRegistrationStatus {
  return r.status === 'PROTECTED' && r.protectedUntil && r.protectedUntil <= now ? 'EXPIRED' : r.status;
}

/** "ABCDE1234F" -> "******234F": enough to tell two apart, not enough to use. */
export const maskTaxId = (v: string | null) => (v ? `${'*'.repeat(Math.max(0, v.length - 4))}${v.slice(-4)}` : v);
