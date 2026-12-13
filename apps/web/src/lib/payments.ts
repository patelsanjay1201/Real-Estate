type Person = { id: string; fullName: string } | null;
type BookingRef = { id: string; number: string; leadId: string; customer: string };

export type PlanStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED';
export type PaymentStatus = 'RECORDED' | 'CONFIRMED' | 'REJECTED';
export type RefundStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'PAID';
export type PaymentMethod = 'BANK_TRANSFER' | 'CHEQUE' | 'UPI' | 'CARD' | 'CASH' | 'LOAN_DISBURSAL' | 'OTHER';
export type InstallmentState = 'PAID' | 'PART_PAID' | 'DUE' | 'OVERDUE';

export interface Installment {
  id: string;
  position: number;
  name: string;
  dueDate: string;
  amountMinor: string;
  paidMinor: string | null;
  outstandingMinor: string | null;
  state: InstallmentState | null;
}

export interface PaymentPlan {
  id: string;
  status: PlanStatus;
  submittedBy: Person;
  submittedAt: string | null;
  decidedBy: Person;
  decidedAt: string | null;
  rejectionReason: string | null;
  installments: Installment[];
  version: number;
}

export interface Payment {
  id: string;
  booking: BookingRef;
  amountMinor: string;
  currency: string;
  receivedOn: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  status: PaymentStatus;
  receipt: string | null;
  recordedBy: Person;
  recordedAt: string;
  decidedBy: Person;
  decidedAt: string | null;
  rejectionReason: string | null;
  version: number;
}

export interface Refund {
  id: string;
  booking: BookingRef;
  amountMinor: string;
  currency: string;
  reason: string;
  status: RefundStatus;
  requestedBy: Person;
  requestedAt: string;
  decidedBy: Person;
  decidedAt: string | null;
  rejectionReason: string | null;
  paidReference: string | null;
  paidAt: string | null;
  version: number;
}

export interface BookingMoney {
  booking: { id: string; number: string; status: string; currency: string };
  plan: PaymentPlan | null;
  payments: Payment[];
  refunds: Refund[];
  totals: {
    agreedMinor: string;
    confirmedMinor: string;
    awaitingConfirmationMinor: string;
    outstandingMinor: string;
    overdueMinor: string;
    refundedMinor: string;
    refundPendingMinor: string;
  };
}

export interface Due {
  installment: { id: string; name: string; dueDate: string; amountMinor: string };
  paidMinor: string;
  outstandingMinor: string;
  booking: {
    id: string;
    number: string;
    currency: string;
    project: string;
    unitNumber: string;
    lead: { id: string; name: string; phone: string };
  };
}

export const PLAN_STATUS: Record<PlanStatus, string> = {
  DRAFT: 'Draft',
  PENDING_APPROVAL: 'Waiting for approval',
  APPROVED: 'Approved',
};
export const PAYMENT_STATUS: Record<PaymentStatus, string> = {
  RECORDED: 'Waiting for confirmation',
  CONFIRMED: 'Confirmed',
  REJECTED: 'Rejected',
};
export const REFUND_STATUS: Record<RefundStatus, string> = {
  REQUESTED: 'Waiting for approval',
  APPROVED: 'Approved, not paid yet',
  REJECTED: 'Rejected',
  PAID: 'Paid',
};
export const METHOD: Record<PaymentMethod, string> = {
  BANK_TRANSFER: 'Bank transfer',
  CHEQUE: 'Cheque',
  UPI: 'UPI',
  CARD: 'Card',
  CASH: 'Cash',
  LOAN_DISBURSAL: 'Home loan disbursal',
  OTHER: 'Other',
};
export const INSTALLMENT_STATE: Record<InstallmentState, string> = {
  PAID: 'Paid',
  PART_PAID: 'Part paid',
  DUE: 'Due',
  OVERDUE: 'Overdue',
};

export const paymentTone = (s: PaymentStatus) => (s === 'CONFIRMED' ? 'green' : s === 'RECORDED' ? 'amber' : 'red');
export const refundTone = (s: RefundStatus) => (s === 'PAID' ? 'green' : s === 'REJECTED' ? 'neutral' : 'amber');
export const installmentTone = (s: InstallmentState) =>
  s === 'PAID' ? 'green' : s === 'OVERDUE' ? 'red' : s === 'PART_PAID' ? 'amber' : 'neutral';

/** Minor units to the plain number typed in a form, e.g. "7500000" or "7500000.50". */
export function toMajorInput(minor: string): string {
  const d = minor.padStart(3, '0');
  const cents = d.slice(-2);
  return cents === '00' ? d.slice(0, -2) : `${d.slice(0, -2)}.${cents}`;
}

export interface PlanRow {
  id: string;
  booking: BookingRef;
  status: PlanStatus;
  installments: number;
  totalMinor: string;
  submittedBy: Person;
  submittedAt: string | null;
  decidedBy: Person;
  decidedAt: string | null;
  version: number;
}
