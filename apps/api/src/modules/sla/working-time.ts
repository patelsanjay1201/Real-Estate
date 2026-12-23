/** An organization's working day: SLA clocks only run between these local times, every day. */
export interface Workday {
  timezone: string;
  /** Minutes after local midnight. */
  startMinute: number;
  endMinute: number;
}

const DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Milliseconds since local midnight in the given timezone. */
function localMsOfDay(t: number, timezone: string): number {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    formatters.set(timezone, f);
  }
  const parts = Object.fromEntries(f.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return ((Number(parts.hour) * 60 + Number(parts.minute)) * 60 + Number(parts.second)) * 1000 + (t % 1000);
}

/** Opening time on the same day, from a moment before it (`m` is the local time of `t`). */
function openingTime(t: number, m: number, start: number, timezone: string): number {
  const at = t + start - m;
  // A daylight-saving change before opening time shifts where we land; step back onto opening time.
  const landed = localMsOfDay(at, timezone);
  return landed > start && landed - start < 3 * 3_600_000 ? at - (landed - start) : at;
}

/**
 * The moment `minutes` of working time after `from`. Time outside working hours does not count, so a
 * lead that arrives at 11 pm with a 30-minute SLA is due 30 minutes after the next day starts.
 * Daylight-saving shifts are handled by re-reading the local time after every jump.
 */
export function addWorkingMinutes(from: Date, minutes: number, w: Workday): Date {
  const start = w.startMinute * 60_000;
  const end = w.endMinute * 60_000;
  let t = from.getTime();
  let remaining = Math.max(0, minutes) * 60_000;
  for (let guard = 0; guard < 10_000; guard++) {
    const m = localMsOfDay(t, w.timezone);
    if (m < start) {
      t = openingTime(t, m, start, w.timezone);
      continue;
    }
    if (m >= end) {
      // Go to the next local midnight, then to opening time on the next pass.
      t += DAY - m;
      continue;
    }
    const take = Math.min(remaining, end - m);
    t += take;
    remaining -= take;
    if (remaining <= 0) return new Date(t);
  }
  throw new Error('addWorkingMinutes did not converge');
}

/** Whether `at` falls inside working hours. */
export function isWorkingTime(at: Date, w: Workday): boolean {
  const m = localMsOfDay(at.getTime(), w.timezone);
  return m >= w.startMinute * 60_000 && m < w.endMinute * 60_000;
}

/** Whole minutes of working time between two moments: the reverse of addWorkingMinutes. 0 when `to` is not later. */
export function workingMinutesBetween(from: Date, to: Date, w: Workday): number {
  const start = w.startMinute * 60_000;
  const end = w.endMinute * 60_000;
  let t = from.getTime();
  let total = 0;
  while (t < to.getTime()) {
    const m = localMsOfDay(t, w.timezone);
    if (m < start) {
      t = openingTime(t, m, start, w.timezone);
    } else if (m >= end) {
      t += DAY - m;
    } else {
      const take = Math.min(to.getTime() - t, end - m);
      total += take;
      t += take;
    }
  }
  return Math.floor(total / 60_000);
}
