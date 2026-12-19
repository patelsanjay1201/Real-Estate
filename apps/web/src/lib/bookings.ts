export type BookingStatus = 'PENDING_APPROVAL' | 'CONFIRMED' | 'REJECTED' | 'WITHDRAWN' | 'CANCELLED';

export interface Booking {
  id: string;
  number: string;
  status: BookingStatus;
  lead: { id: string; name: string; phone: string };
  project: { id: string; name: string };
  unit: { id: string; unitNumber: string; floor: number | null; tower: string | null; unitType: string; status: string };
  listPriceMinor: string;
  agreedPriceMinor: string;
  discountMinor: string;
  currency: string;
  notes: string | null;
  requestedBy: { id: string; fullName: string } | null;
  requestedAt: string;
  decidedBy: { id: string; fullName: string } | null;
  decidedAt: string | null;
  rejectionReason: string | null;
  cancellation: {
    requestedById: string | null;
    requestedAt: string;
    reason: string | null;
    decidedById: string | null;
    decidedAt: string | null;
    rejectionReason: string | null;
    pending: boolean;
  } | null;
  withdrawReason: string | null;
  agreement: {
    status: AgreementStatus;
    sentAt: string | null;
    sentBy: { id: string; fullName: string } | null;
    signedOn: string | null;
    registrationRef: string | null;
    signedRecordedBy: { id: string; fullName: string } | null;
    signedRecordedAt: string | null;
    confirmedBy: { id: string; fullName: string } | null;
    confirmedAt: string | null;
    returnReason: string | null;
  };
  version: number;
}

export type AgreementStatus = 'NOT_SENT' | 'SENT' | 'SIGNED' | 'CONFIRMED';
export const AGREEMENT_STATUS: Record<AgreementStatus, string> = {
  NOT_SENT: 'Not sent',
  SENT: 'Sent, waiting for signature',
  SIGNED: 'Signed, waiting for confirmation',
  CONFIRMED: 'Signed and confirmed',
};

export const BOOKING_STATUS: Record<BookingStatus, string> = {
  PENDING_APPROVAL: 'Waiting for approval',
  CONFIRMED: 'Confirmed',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
  CANCELLED: 'Cancelled',
};

export const bookingTone = (b: Pick<Booking, 'status' | 'cancellation'>) =>
  b.status === 'CONFIRMED'
    ? b.cancellation?.pending
      ? 'amber'
      : 'green'
    : b.status === 'PENDING_APPROVAL'
      ? 'amber'
      : b.status === 'CANCELLED'
        ? 'red'
        : 'neutral';

export const unitLabel = (u: Booking['unit']) =>
  [u.tower && `Tower ${u.tower}`, `Unit ${u.unitNumber}`, u.unitType].filter(Boolean).join(' · ');
