import type { TicketPriority, TicketStatus } from '@reos/db';
import { addWorkingMinutes, type Workday, workingMinutesBetween } from '../sla/working-time';

export interface Targets {
  /** Working minutes; 0 means no deadline. */
  firstResponseMinutes: number;
  resolveMinutes: number;
}

/** Used until an organization sets its own (ADR 0040). A working day is 11 hours (660 minutes) by default. */
export const DEFAULT_TARGETS: Record<TicketPriority, Targets> = {
  URGENT: { firstResponseMinutes: 60, resolveMinutes: 660 },
  HIGH: { firstResponseMinutes: 240, resolveMinutes: 1320 },
  NORMAL: { firstResponseMinutes: 660, resolveMinutes: 3300 },
  LOW: { firstResponseMinutes: 1320, resolveMinutes: 6600 },
};

/** A resolved ticket can be reopened for this long, then it closes by itself. */
export const REOPEN_DAYS = 7;
export const reopenUntil = (resolvedAt: Date) => new Date(resolvedAt.getTime() + REOPEN_DAYS * 86_400_000);

export const MAX_FILES = 3;
/** Tickets one customer can have unfinished at once, against misuse of the portal. */
export const MAX_OPEN_PER_CUSTOMER = 20;

export const ACTIVE_STATUSES: TicketStatus[] = ['OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER'];
export const isActive = (s: TicketStatus) => ACTIVE_STATUSES.includes(s);

export interface Clock {
  resolveMinutes: number;
  resolveFrom: Date;
  pausedMinutes: number;
  waitingSince: Date | null;
  resolveBreachedAt: Date | null;
}

export const dueAfter = (from: Date, minutes: number, w: Workday) => (minutes > 0 ? addWorkingMinutes(from, minutes, w) : null);

/** The resolution deadline and whether an earlier missed-deadline report still stands. No deadline while waiting for the customer. */
export function resolveClock(c: Clock, w: Workday, now: Date) {
  const resolveDueAt = c.waitingSince || c.resolveMinutes <= 0 ? null : dueAfter(c.resolveFrom, c.resolveMinutes + c.pausedMinutes, w);
  const stillMissed = !!c.waitingSince || (!!resolveDueAt && resolveDueAt <= now);
  return { resolveDueAt, resolveBreachedAt: stillMissed ? c.resolveBreachedAt : null };
}

/** The clock when waiting for the customer starts; already waiting changes nothing. */
export const startWaiting = (c: Clock, w: Workday, now: Date) => {
  const waitingSince = c.waitingSince ?? now;
  return { waitingSince, ...resolveClock({ ...c, waitingSince }, w, now) };
};

/** The clock when waiting ends: the working time spent waiting is added to the deadline. */
export const stopWaiting = (c: Clock, w: Workday, now: Date) => {
  const pausedMinutes = c.pausedMinutes + (c.waitingSince ? workingMinutesBetween(c.waitingSince, now, w) : 0);
  return { waitingSince: null, pausedMinutes, ...resolveClock({ ...c, waitingSince: null, pausedMinutes }, w, now) };
};

export interface Deadlines {
  status: TicketStatus;
  firstRespondedAt: Date | null;
  firstResponseDueAt: Date | null;
  resolveDueAt: Date | null;
}

export function lateness(t: Deadlines, now = new Date()) {
  const active = isActive(t.status);
  return {
    responseOverdue: active && !t.firstRespondedAt && !!t.firstResponseDueAt && t.firstResponseDueAt <= now,
    resolveOverdue: active && !!t.resolveDueAt && t.resolveDueAt <= now,
  };
}
