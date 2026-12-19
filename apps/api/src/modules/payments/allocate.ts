export type InstallmentState = 'PAID' | 'PART_PAID' | 'DUE' | 'OVERDUE';

/** Today's date (YYYY-MM-DD) in the organization's timezone. */
export function today(timeZone: string, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Confirmed money is applied to installments in order of their due date (then position). Pure, so the
 * same numbers come out every time; nothing is stored, so a correction never leaves stale allocations.
 */
export function allocate(
  installments: { id: string; dueDate: Date; position: number; amountMinor: bigint }[],
  paidMinor: bigint,
  todayYmd: string,
) {
  let left = paidMinor;
  return [...installments]
    .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime() || a.position - b.position)
    .map((i) => {
      const paid = left >= i.amountMinor ? i.amountMinor : left > 0n ? left : 0n;
      left -= paid;
      const state: InstallmentState =
        paid === i.amountMinor ? 'PAID' : ymd(i.dueDate) < todayYmd ? 'OVERDUE' : paid > 0n ? 'PART_PAID' : 'DUE';
      return { id: i.id, paidMinor: paid, outstandingMinor: i.amountMinor - paid, state };
    });
}
