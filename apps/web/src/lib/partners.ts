export type PartnerStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED';
export type RegistrationStatus = 'PROTECTED' | 'DUPLICATE' | 'EXPIRED' | 'RELEASED';
export type CommissionStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'PAID' | 'CANCELLED';

export interface Partner {
  id: string;
  firmName: string;
  reraNumber: string | null;
  contactName: string;
  phone: string;
  email: string | null;
  city: string | null;
  pan: string | null;
  gstin: string | null;
  status: PartnerStatus;
  suspendReason: string | null;
  commission: { type: 'PERCENT' | 'FIXED'; rateBps: number | null; fixedMinor: string | null } | null;
  notes: string | null;
  manager: { id: string; fullName: string; active: boolean } | null;
  createdAt: string;
  version: number;
}

export interface Registration {
  id: string;
  partner: { id: string; firmName: string };
  status: RegistrationStatus;
  customer: { name: string; phone: string; email: string | null };
  project: { id: string; name: string } | null;
  requirements: string | null;
  registeredAt: string;
  protectedUntil: string | null;
  registeredBy: { kind: 'MEMBER' | 'PARTNER'; fullName: string | null };
  released: { at: string; by: string | null; reason: string | null } | null;
  lead: { id: string; stage: { name: string; category: string } };
}

export interface LeadRegistration {
  id: string;
  partner: { id: string; firmName: string };
  status: RegistrationStatus;
  registeredAt: string;
  protectedUntil: string | null;
}

interface Person {
  id: string;
  fullName: string;
}

export interface Commission {
  id: string;
  partner: { id: string; firmName: string };
  booking: { id: string; number: string; leadId: string; customer: string; project: string; unit: string };
  status: CommissionStatus;
  basisMinor: string;
  terms: { type: 'PERCENT' | 'FIXED'; rateBps: number | null };
  computedMinor: string;
  amountMinor: string;
  adjustReason: string | null;
  currency: string;
  submittedBy: Person | null;
  submittedAt: string | null;
  decidedBy: Person | null;
  decidedAt: string | null;
  returnReason: string | null;
  paid: { at: string; by: Person | null; reference: string | null } | null;
  bookingCancelledAt: string | null;
  createdAt: string;
  version: number;
  allowed: { submit: boolean; decide: boolean; markPaid: boolean };
}

export interface PartnerUser {
  id: string;
  fullName: string;
  email: string;
  status: 'ACTIVE' | 'REVOKED';
  invitedBy: string;
  createdAt: string;
  lastLoginAt: string | null;
}

export const PARTNER_STATUS: Record<PartnerStatus, string> = { PENDING: 'Not active yet', ACTIVE: 'Active', SUSPENDED: 'Suspended' };
export const partnerTone = (s: PartnerStatus) => (s === 'ACTIVE' ? 'green' : s === 'PENDING' ? 'amber' : 'red');

export const REGISTRATION_STATUS: Record<RegistrationStatus, string> = {
  PROTECTED: 'Protected',
  DUPLICATE: 'Not protected (already known)',
  EXPIRED: 'Protection ended',
  RELEASED: 'Released early',
};
export const registrationTone = (s: RegistrationStatus) => (s === 'PROTECTED' ? 'green' : s === 'DUPLICATE' ? 'amber' : 'neutral');

export const COMMISSION_STATUS: Record<CommissionStatus, string> = {
  DRAFT: 'To check',
  PENDING_APPROVAL: 'Waiting for approval',
  APPROVED: 'Approved, to pay',
  PAID: 'Paid',
  CANCELLED: 'Cancelled',
};
export const commissionTone = (s: CommissionStatus) =>
  s === 'PAID' || s === 'APPROVED' ? 'green' : s === 'CANCELLED' ? 'red' : s === 'PENDING_APPROVAL' ? 'amber' : 'neutral';

/** 200 hundredths of a percent -> "2%". */
export const percentText = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;

/** A typed percentage such as "2" or "1.75" as hundredths of a percent, or null when it is not between 0.01 and 100. */
export function percentToBps(input: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(input.replace(/[%\s]/g, ''));
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bps >= 1 && bps <= 10_000 ? bps : null;
}

/** Whole days left until a time, counting a part of a day as one. */
export const daysLeft = (iso: string, now = Date.now()) => Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 86_400_000));
