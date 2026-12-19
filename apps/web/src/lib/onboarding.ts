export type OnboardingStatus = 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type StepStatus = 'PENDING' | 'DONE' | 'SKIPPED';

export interface OnboardingStep {
  id: string;
  position: number;
  name: string;
  description: string | null;
  required: boolean;
  requirement: StepRequirement;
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
  requirement?: StepRequirement;
  dueDays: number;
}

export type StepRequirement = 'NONE' | 'VERIFIED_DOCUMENT' | 'APPROVED_PAYMENT_PLAN';
export const STEP_REQUIREMENT: Record<StepRequirement, string> = {
  NONE: 'Nothing else',
  VERIFIED_DOCUMENT: 'A verified document',
  APPROVED_PAYMENT_PLAN: 'An approved payment plan',
};
/** Shown on a pending step, so nobody is surprised when "Mark done" is refused. */
export const STEP_REQUIREMENT_HINT: Record<StepRequirement, string | null> = {
  NONE: null,
  VERIFIED_DOCUMENT: 'Closes once its document is attached and verified by someone else',
  APPROVED_PAYMENT_PLAN: 'Closes once the payment plan is approved',
};

export const ONBOARDING_STATUS: Record<OnboardingStatus, string> = {
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Closed: booking cancelled',
};

export const onboardingTone = (o: Pick<Onboarding, 'status' | 'progress'>) =>
  o.status === 'COMPLETED' ? 'green' : o.status === 'CANCELLED' ? 'neutral' : o.progress.overdue ? 'red' : 'amber';
