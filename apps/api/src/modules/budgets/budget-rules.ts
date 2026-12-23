/**
 * Pure budget rules (ADR 0036): total exposure, what counts as a reduction, pacing and which alerts are due.
 * Dates are YYYY-MM-DD strings in the organization's timezone; money is bigint minor units. Kept apart from
 * the services so the arithmetic can be tested without a database.
 */

export type BudgetType = 'DAILY' | 'LIFETIME';

const DAY_MS = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(ms(d) + n * DAY_MS).toISOString().slice(0, 10);
/** Days from a to b, counting both ends; 0 when b is before a. */
export const daysInclusive = (a: string, b: string) => (b < a ? 0 : Math.round((ms(b) - ms(a)) / DAY_MS) + 1);
const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);

/** The approved budget a new version follows, if any. */
export interface PreviousBudget {
  type: BudgetType;
  approvedDailyMinor: bigint | null;
  approvedTotalMinor: bigint;
  startDate: string;
  endDate: string;
}

export interface ExposureInput {
  type: BudgetType;
  /** Daily budgets: the daily amount. */
  dailyMinor?: bigint | null;
  /** Lifetime budgets: the whole amount. */
  lifetimeMinor?: bigint | null;
  startDate: string;
  endDate: string;
  today: string;
  previous?: PreviousBudget | null;
}

export interface Exposure {
  /** The figure approval limits apply to. */
  totalMinor: bigint;
  /** The part for days already past (before today), at the previous approved daily amount if there was one. */
  carriedMinor: bigint;
  pastDays: number;
  remainingDays: number;
}

/**
 * Total exposure for approval. A lifetime budget is its amount. A daily budget is the daily amount times
 * the days left (today to the end date), plus the days already past: those count at the previous approved
 * daily amount (capped by its total) when there is one, and at the new daily amount when there is not, so a
 * campaign that started without a budget is counted in full. This is an internal approval figure, not a
 * platform billing limit: platforms can spend more than the daily amount on some days.
 */
export function exposure(i: ExposureInput): Exposure {
  const remainingDays = daysInclusive(maxDate(i.startDate, i.today), i.endDate);
  const pastDays = i.startDate < i.today ? daysInclusive(i.startDate, minDate(i.endDate, addDays(i.today, -1))) : 0;
  if (i.type === 'LIFETIME') {
    return { totalMinor: i.lifetimeMinor ?? 0n, carriedMinor: 0n, pastDays, remainingDays };
  }
  const daily = i.dailyMinor ?? 0n;
  let carried: bigint;
  if (i.previous && i.previous.type === 'DAILY' && i.previous.approvedDailyMinor !== null) {
    carried = i.previous.approvedDailyMinor * BigInt(pastDays);
    if (carried > i.previous.approvedTotalMinor) carried = i.previous.approvedTotalMinor;
  } else if (i.previous && i.previous.type === 'LIFETIME') {
    // A lifetime budget has no daily rate: spread it evenly over its days.
    const days = BigInt(Math.max(1, daysInclusive(i.previous.startDate, i.previous.endDate)));
    carried = (i.previous.approvedTotalMinor * BigInt(pastDays)) / days;
  } else {
    carried = daily * BigInt(pastDays);
  }
  return { totalMinor: carried + daily * BigInt(remainingDays), carriedMinor: carried, pastDays, remainingDays };
}

export interface Change {
  type: BudgetType;
  currency: string;
  dailyMinor: bigint | null;
  totalMinor: bigint;
  startDate: string;
  endDate: string;
}

/**
 * A change needs no approval only when it gives the campaign less of everything: the same type and
 * currency, no higher daily amount or total, no earlier start and no later end. Anything else is a request.
 */
export function isReduction(current: Change, next: Change): boolean {
  if (current.type !== next.type || current.currency !== next.currency) return false;
  if (next.totalMinor > current.totalMinor) return false;
  if (next.type === 'DAILY' && (next.dailyMinor ?? 0n) > (current.dailyMinor ?? 0n)) return false;
  if (next.startDate < current.startDate || next.endDate > current.endDate) return false;
  const same =
    next.totalMinor === current.totalMinor &&
    next.dailyMinor === current.dailyMinor &&
    next.startDate === current.startDate &&
    next.endDate === current.endDate;
  return !same;
}

/** The planned spend for one day of the budget. */
export function dailyPlan(b: {
  type: BudgetType;
  approvedDailyMinor: bigint | null;
  approvedTotalMinor: bigint;
  startDate: string;
  endDate: string;
}) {
  if (b.type === 'DAILY' && b.approvedDailyMinor !== null) return b.approvedDailyMinor;
  const days = BigInt(Math.max(1, daysInclusive(b.startDate, b.endDate)));
  return b.approvedTotalMinor / days;
}

export interface BudgetInForce {
  id: string;
  type: BudgetType;
  currency: string;
  approvedDailyMinor: bigint | null;
  approvedTotalMinor: bigint;
  startDate: string;
  endDate: string;
}

export interface DaySpend {
  date: string;
  amountMinor: bigint;
  currency: string;
}

export interface AlertSettings {
  thresholds: number[];
  dailyOverPlanPercent: number;
  safetyBufferPercent: number;
}

export interface DueAlert {
  key: string;
  title: string;
  kind: 'threshold' | 'buffer' | 'over_limit' | 'daily';
  /** True for the buffer alert: the campaign should be paused when auto-pause is on. */
  pause: boolean;
  details: Record<string, string | number>;
}

/** Spend within the budget's dates in the budget's currency; spend in another currency is never added. */
export function spentWithin(b: BudgetInForce, rows: DaySpend[]) {
  let spent = 0n;
  let otherCurrency = 0;
  for (const r of rows) {
    if (r.date < b.startDate || r.date > b.endDate) continue;
    if (r.currency !== b.currency) {
      if (r.amountMinor > 0n) otherCurrency++;
      continue;
    }
    spent += r.amountMinor;
  }
  return { spent, otherCurrency };
}

/** a × pct / 100, rounded down, in minor units. */
const percentOf = (a: bigint, pct: number) => (a * BigInt(Math.round(pct * 100))) / 10_000n;

/**
 * The alerts the spend calls for, by key. The caller records each key once per budget version, so a key
 * returned again later raises nothing new.
 */
export function dueAlerts(b: BudgetInForce, rows: DaySpend[], s: AlertSettings): DueAlert[] {
  const { spent } = spentWithin(b, rows);
  const out: DueAlert[] = [];
  const base = { spentMinor: spent.toString(), approvedTotalMinor: b.approvedTotalMinor.toString(), currency: b.currency };
  for (const t of [...new Set(s.thresholds)].sort((x, y) => x - y)) {
    if (spent >= percentOf(b.approvedTotalMinor, t)) {
      out.push({
        key: `threshold:${t}`,
        kind: 'threshold',
        pause: false,
        title: `Spend has reached ${t}% of the approved budget`,
        details: { ...base, percent: t },
      });
    }
  }
  if (s.safetyBufferPercent > 0 && spent >= percentOf(b.approvedTotalMinor, 100 - s.safetyBufferPercent) && spent <= b.approvedTotalMinor) {
    out.push({
      key: 'buffer',
      kind: 'buffer',
      pause: true,
      title: `Spend is within ${s.safetyBufferPercent}% of the approved budget`,
      details: { ...base, bufferPercent: s.safetyBufferPercent },
    });
  }
  if (spent > b.approvedTotalMinor) {
    out.push({
      key: 'over_limit',
      kind: 'over_limit',
      pause: true,
      title: 'Spend is over the approved budget',
      details: { ...base, overMinor: (spent - b.approvedTotalMinor).toString() },
    });
  }
  const plan = dailyPlan(b);
  const ceiling = plan + percentOf(plan, s.dailyOverPlanPercent);
  for (const r of rows) {
    if (r.currency !== b.currency || r.date < b.startDate || r.date > b.endDate) continue;
    if (r.amountMinor > ceiling) {
      out.push({
        key: `daily:${r.date}`,
        kind: 'daily',
        pause: false,
        title: `Spend on ${r.date} was more than ${s.dailyOverPlanPercent}% above the day's plan`,
        details: { date: r.date, dayMinor: r.amountMinor.toString(), planMinor: plan.toString(), currency: b.currency },
      });
    }
  }
  return out;
}

export interface Pacing {
  spentMinor: bigint;
  remainingMinor: bigint;
  /** Spent as a percent of the approved total, one decimal. */
  percentUsed: number;
  /** What the plan says should be spent by the end of yesterday. */
  expectedToDateMinor: bigint;
  /** ahead: more than 10% above plan; behind: more than 10% below; on_track otherwise. */
  pace: 'ahead' | 'on_track' | 'behind' | 'not_started' | 'ended';
  /** Days in the budget's dates, up to yesterday, with no spend entered for them. Shown as missing, never estimated. */
  missingDays: string[];
}

export function pacing(b: BudgetInForce, rows: DaySpend[], today: string): Pacing {
  const { spent } = spentWithin(b, rows);
  const remaining = b.approvedTotalMinor - spent;
  const lastDay = minDate(b.endDate, addDays(today, -1));
  const elapsed = b.startDate > lastDay ? 0 : daysInclusive(b.startDate, lastDay);
  const plan = dailyPlan(b);
  let expected = plan * BigInt(elapsed);
  if (expected > b.approvedTotalMinor) expected = b.approvedTotalMinor;
  const entered = new Set(rows.filter((r) => r.currency === b.currency).map((r) => r.date));
  const missingDays: string[] = [];
  for (let d = b.startDate; d <= lastDay && missingDays.length < 400; d = addDays(d, 1)) if (!entered.has(d)) missingDays.push(d);
  let pace: Pacing['pace'];
  if (today < b.startDate || elapsed === 0) pace = 'not_started';
  else if (today > b.endDate) pace = 'ended';
  else if (spent > expected + percentOf(expected, 10)) pace = 'ahead';
  else if (spent < expected - percentOf(expected, 10)) pace = 'behind';
  else pace = 'on_track';
  const percentUsed = b.approvedTotalMinor > 0n ? Number((spent * 1000n) / b.approvedTotalMinor) / 10 : 0;
  return { spentMinor: spent, remainingMinor: remaining, percentUsed, expectedToDateMinor: expected, pace, missingDays };
}

export type SplitDimension = 'PLATFORM' | 'PROJECT' | 'MONTH';
export interface SplitLine {
  dimension: SplitDimension;
  key: string;
  amountMinor: bigint;
}

/** A planned split may not add up to more than the total, per dimension, and keys repeat at most once. */
export function splitProblem(lines: SplitLine[], totalMinor: bigint): string | null {
  const sums = new Map<SplitDimension, bigint>();
  const seen = new Set<string>();
  for (const l of lines) {
    const k = `${l.dimension}:${l.key}`;
    if (seen.has(k)) return `${l.key} appears twice in the ${l.dimension.toLowerCase()} split`;
    seen.add(k);
    sums.set(l.dimension, (sums.get(l.dimension) ?? 0n) + l.amountMinor);
  }
  for (const [d, sum] of sums) if (sum > totalMinor) return `The ${d.toLowerCase()} split adds up to more than the total`;
  return null;
}

/** Minor units as money for notices, for example ₹1,50,000.00 or $1,200.00. */
export function formatMinor(minor: string | bigint, currency: string): string {
  const v = BigInt(minor);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const major = Number(abs / 100n) + Number(abs % 100n) / 100;
  const text = new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(major);
  return neg ? `-${text}` : text;
}
