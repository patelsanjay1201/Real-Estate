export type DocumentCategory =
  'ID_PROOF' | 'ADDRESS_PROOF' | 'PAN' | 'PHOTO' | 'BOOKING_FORM' | 'AGREEMENT' | 'PAYMENT_PROOF' | 'LOAN' | 'OTHER';
export type DocumentStatus = 'UPLOADED' | 'VERIFIED' | 'REJECTED' | 'ARCHIVED';

export interface CustomerDocument {
  id: string;
  leadId: string;
  category: DocumentCategory;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  note: string | null;
  status: DocumentStatus;
  /** CLEAN: checked by the virus scanner before it was stored. NOT_SCANNED: no scanner was connected. */
  virusScan: { status: 'CLEAN' | 'NOT_SCANNED'; scannedAt: string | null; engine: string | null };
  booking: { id: string; number: string } | null;
  onboardingStep: { id: string; name: string } | null;
  uploadedBy: { id: string; fullName: string } | null;
  uploadedAt: string;
  reviewedBy: { id: string; fullName: string } | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  archivedAt: string | null;
  archiveReason: string | null;
  version: number;
}

export interface StorageStatus {
  provider: 'none' | 'local' | 's3';
  connected: boolean;
  maxMegabytes: number;
  virusScan: { provider: 'none' | 'clamav'; connected: boolean };
}

export const CATEGORY: Record<DocumentCategory, string> = {
  ID_PROOF: 'Identity proof',
  ADDRESS_PROOF: 'Address proof',
  PAN: 'PAN card',
  PHOTO: 'Photograph',
  BOOKING_FORM: 'Booking form',
  AGREEMENT: 'Agreement',
  PAYMENT_PROOF: 'Payment proof',
  LOAN: 'Home loan',
  OTHER: 'Other',
};

export const DOC_STATUS: Record<DocumentStatus, string> = {
  UPLOADED: 'Not checked yet',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
  ARCHIVED: 'Archived',
};

export const docTone = (s: DocumentStatus) =>
  s === 'VERIFIED' ? 'green' : s === 'REJECTED' ? 'red' : s === 'UPLOADED' ? 'amber' : 'neutral';

export const fileSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
