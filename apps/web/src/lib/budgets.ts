/** Campaign budgets, spend and alerts (Milestone M3, ADR 0036). Money is minor units as strings. */

export type BudgetStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'SENT_BACK' | 'WITHDRAWN' | 'SUPERSEDED';
export type BudgetType = 'DAILY' | 'LIFETIME';

export interface Person {
  id: string;
  fullName: string;
}

export interface Budget {
  id: string;
  campaign: { id: string; code: string; name: string; company: { id: string; name: string } };
  number: number;
  kind: 'REQUEST' | 'REDUCTION';
  type: BudgetType;
  currency: string;
  requestedDailyMinor: string | null;
  requestedTotalMinor: string;
  carriedMinor: string;
  approvedDailyMinor: string | null;
  approvedTotalMinor: string | null;
  startDate: string;
  endDate: string;
  split: { dimension: string; key: string; amountMinor: string }[] | null;
  status: BudgetStatus;
  requestNote: string | null;
  requestedBy: Person | null;
  requestedAt: string;
  routedTo: { count: number; ownerFallback: boolean; roles: string[] } | null;
  decidedBy: Person | null;
  decidedAt: string | null;
  decisionNote: string | null;
  applyDueAt: string | null;
  appliedAt: string | null;
  version: number;
  allowed: { decide: boolean; withdraw: boolean; confirmApplied: boolean };
}

export interface BudgetSettings {
  thresholds: number[];
  dailyOverPlanPercent: number;
  safetyBufferPercent: number;
  autoPause: boolean;
  applyWithinMinutes: number;
  notifyApprovers: boolean;
  email: boolean;
  version: number;
  updatedAt: string | null;
}

export interface BudgetSummary {
  today: string;
  current: Pick<Budget, 'id' | 'number' | 'kind' | 'type' | 'currency' | 'approvedDailyMinor' | 'approvedTotalMinor' | 'startDate' | 'endDate'> | null;
  waiting: Pick<Budget, 'id' | 'number' | 'type' | 'currency' | 'requestedDailyMinor' | 'requestedTotalMinor'> | null;
  pacing: {
    spentMinor: string;
    remainingMinor: string;
    percentUsed: number;
    expectedToDateMinor: string;
    pace: 'ahead' | 'on_track' | 'behind' | 'not_started' | 'ended';
    missingDays: string[];
  } | null;
  otherCurrencyDays: number;
  totalSpend: { currency: string; amountMinor: string }[];
  lastEntry: { at: string; by: Person | null; source: string } | null;
  reductionDue: { applyDueAt: string; overdue: boolean } | null;
  alerts: { id: string; key: string; title: string; createdAt: string }[];
  settings: BudgetSettings;
  gstIncluded: boolean;
}

export interface SpendRow {
  id: string;
  date: string;
  source: 'MANUAL' | 'META' | 'GOOGLE';
  amountMinor: string;
  currency: string;
  note: string | null;
  enteredBy: Person | null;
  updatedAt: string;
}

export const BUDGET_STATUS_LABEL: Record<BudgetStatus, string> = {
  REQUESTED: 'Waiting for approval',
  APPROVED: 'In force',
  REJECTED: 'Rejected',
  SENT_BACK: 'Sent back',
  WITHDRAWN: 'Withdrawn',
  SUPERSEDED: 'Replaced',
};

export const budgetTone = (s: BudgetStatus): 'neutral' | 'green' | 'amber' | 'red' =>
  s === 'APPROVED' ? 'green' : s === 'REQUESTED' ? 'amber' : s === 'REJECTED' ? 'red' : 'neutral';

export const PACE_LABEL = {
  ahead: 'Spending faster than planned',
  on_track: 'On plan',
  behind: 'Spending slower than planned',
  not_started: 'Not started',
  ended: 'Ended',
} as const;

export const ROLE_LABEL: Record<string, string> = {
  org_owner: 'Owner',
  org_admin: 'Org Admin',
  marketing_manager: 'Marketing Manager',
  finance: 'Finance',
};

/** Parses a typed amount like "1,500" or "12.50" into minor units; zero allowed. Null when invalid. */
export function amountToMinor(input: string): string | null {
  const clean = input.replace(/[,\s₹$]/g, '');
  const m = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!m) return null;
  return (BigInt(m[1]) * BigInt(100) + BigInt((m[2] ?? '').padEnd(2, '0'))).toString();
}
