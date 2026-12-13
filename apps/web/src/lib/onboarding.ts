export type OnboardingStatus = 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type StepStatus = 'PENDING' | 'DONE' | 'SKIPPED';

export interface OnboardingStep {
  id: string;
  position: number;
  name: string;
  description: string | null;
  required: boolean;
  dueAt: string;
  status: StepStatus;
  note: string | null;
  doneBy: { id: string; fullName: string } | null;
  doneAt: string | null;
  documents: { id: string; fileName: string; status: 'UPLOADED' | 'VERIFIED' | 'REJECTED'; category: string }[];
  version: number;
}

export interface Onboarding {
  id: string;
  status: OnboardingStatus;
  booking: {
    id: string;
    number: string;
    status: string;
    confirmedAt: string | null;
    project: { id: string; name: string };
    unit: { id: string; unitNumber: string; tower: string | null };
  };
  lead: { id: string; name: string; phone: string };
  progress: { requiredDone: number; required: number; overdue: number };
  steps: OnboardingStep[];
  completedAt: string | null;
  createdAt: string;
  version: number;
}

export interface TemplateStep {
  position?: number;
  name: string;
  description: string | null;
  required: boolean;
  dueDays: number;
}

export const ONBOARDING_STATUS: Record<OnboardingStatus, string> = {
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Closed: booking cancelled',
};

export const onboardingTone = (o: Pick<Onboarding, 'status' | 'progress'>) =>
  o.status === 'COMPLETED' ? 'green' : o.status === 'CANCELLED' ? 'neutral' : o.progress.overdue ? 'red' : 'amber';
