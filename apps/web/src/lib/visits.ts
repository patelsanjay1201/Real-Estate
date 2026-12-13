export type VisitStatus = 'SCHEDULED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED';
export type VisitInterest = 'HOT' | 'WARM' | 'COLD' | 'NOT_INTERESTED';

export interface SiteVisit {
  id: string;
  lead: { id: string; name: string; phone: string };
  project: { id: string; name: string };
  host: { id: string; fullName: string };
  status: VisitStatus;
  scheduledAt: string;
  durationMinutes: number;
  notes: string | null;
  rescheduleCount: number;
  interest: VisitInterest | null;
  feedback: string | null;
  nextStep: string | null;
  closedAt: string | null;
  closedById: string | null;
  closeReason: string | null;
  taskId: string | null;
  createdAt: string;
  version: number;
}

export const VISIT_STATUS: Record<VisitStatus, string> = {
  SCHEDULED: 'Scheduled',
  COMPLETED: 'Completed',
  NO_SHOW: 'Did not come',
  CANCELLED: 'Cancelled',
};

export const INTEREST: Record<VisitInterest, string> = {
  HOT: 'Hot: ready to book',
  WARM: 'Warm: interested',
  COLD: 'Cold: unsure',
  NOT_INTERESTED: 'Not interested',
};

export const statusTone = (s: VisitStatus) =>
  s === 'COMPLETED' ? 'green' : s === 'SCHEDULED' ? 'amber' : s === 'NO_SHOW' ? 'red' : 'neutral';
