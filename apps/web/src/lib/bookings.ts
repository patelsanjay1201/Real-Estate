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
  version: number;
}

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
