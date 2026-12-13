/** Milliseconds the zone is ahead of UTC at the given instant. */
function offsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(instant / 1000) * 1000;
}

/**
 * Start and end (exclusive) of the calendar day containing `now`, in the given
 * timezone, as UTC instants. "Due today" means today where the organization is.
 */
export function dayBounds(timeZone: string, now = new Date()): { start: Date; end: Date } {
  const local = new Date(now.getTime() + offsetMs(now.getTime(), timeZone));
  const midnightAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const startMs = midnightAsUtc - offsetMs(midnightAsUtc - offsetMs(midnightAsUtc, timeZone), timeZone);
  const nextMidnightAsUtc = midnightAsUtc + 86_400_000;
  const endMs = nextMidnightAsUtc - offsetMs(nextMidnightAsUtc - offsetMs(nextMidnightAsUtc, timeZone), timeZone);
  return { start: new Date(startMs), end: new Date(endMs) };
}

/** Start and end (exclusive) of a calendar date (YYYY-MM-DD) in the given timezone, as UTC instants. */
export function dateBounds(timeZone: string, ymd: string): { start: Date; end: Date } {
  const [y, m, d] = ymd.split('-').map(Number);
  const noonAsUtc = Date.UTC(y, m - 1, d, 12);
  return dayBounds(timeZone, new Date(noonAsUtc - offsetMs(noonAsUtc, timeZone)));
}
