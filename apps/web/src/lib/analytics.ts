export type Money = { currency: string; amountMinor: string }[];

export interface Overview {
  period: { from: string; to: string; timezone: string };
  funnel: {
    created: number;
    contacted: number;
    qualified: number;
    visitScheduled: number;
    visitCompleted: number;
    bookingRequested: number;
    booked: number;
  };
  sources: { source: string; leads: number; qualified: number; visited: number; booked: number; merged: number }[];
  campaigns: { campaign: string; source: string; leads: number; booked: number; merged: number }[];
  response: {
    leadsWithDeadline: number;
    responded: number;
    respondedOnTime: number;
    respondedLate: number;
    missed: number;
    waiting: number;
    medianMinutes: number | null;
    p90Minutes: number | null;
    sampled: boolean;
  };
  pipeline: { key: string; name: string; leads: number }[];
  team: { owner: { id: string; fullName: string } | null; leads: number; contacted: number; visited: number; booked: number }[];
  sales: { booked: number; bookedValue: Money; discounts: Money; cancelled: number; cancelledValue: Money; waitingForApproval: number };
  visits: { scheduled: number; completed: number; noShow: number; cancelled: number; upcoming: number };
  collections: { payments: number; received: Money; refunded: Money; awaitingConfirmation: Money } | null;
}

export const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—');

export const duration = (minutes: number | null) => {
  if (minutes === null) return '—';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.round((minutes / 60) * 10) / 10} h`;
  return `${Math.round(minutes / 1440)} days`;
};
