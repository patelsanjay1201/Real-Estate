import type { Workday } from '../sla/working-time';
import { DEFAULT_TARGETS, lateness, resolveClock, startWaiting, stopWaiting } from './ticket-rules';

// 09:00 to 20:00 in India is 03:30 to 14:30 UTC.
const IST: Workday = { timezone: 'Asia/Kolkata', startMinute: 540, endMinute: 1200 };
const at = (s: string) => new Date(`2026-12-${s}:00Z`);
const clock = { resolveMinutes: 660, resolveFrom: at('21T03:30'), pausedMinutes: 0, waitingSince: null, resolveBreachedAt: null };

describe('ticket deadlines', () => {
  it('never asks for a first answer after the ticket must be resolved', () => {
    for (const t of Object.values(DEFAULT_TARGETS)) expect(t.firstResponseMinutes).toBeLessThanOrEqual(t.resolveMinutes);
  });

  it('pauses while waiting for the customer and gives the working time back', () => {
    expect(resolveClock(clock, IST, at('21T04:00')).resolveDueAt).toEqual(at('21T14:30'));
    const waiting = startWaiting(clock, IST, at('21T13:30'));
    expect(waiting).toMatchObject({ waitingSince: at('21T13:30'), resolveDueAt: null });
    // Asked an hour before closing, answered an hour after opening two days later: 1 + 11 + 1 working hours.
    const back = stopWaiting({ ...clock, ...waiting }, IST, at('23T04:30'));
    expect(back).toMatchObject({ waitingSince: null, pausedMinutes: 13 * 60, resolveDueAt: at('23T05:30') });
  });

  it('asking twice does not restart the pause, and answering when not waiting changes nothing', () => {
    const waiting = startWaiting(clock, IST, at('21T05:00'));
    expect(startWaiting({ ...clock, ...waiting }, IST, at('21T09:00')).waitingSince).toEqual(at('21T05:00'));
    expect(stopWaiting(clock, IST, at('21T09:00'))).toMatchObject({ pausedMinutes: 0, resolveDueAt: at('21T14:30') });
  });

  it('keeps an earlier report of a missed deadline until the deadline moves into the future', () => {
    const missed = { ...clock, resolveBreachedAt: at('22T04:00') };
    expect(resolveClock(missed, IST, at('22T05:00')).resolveBreachedAt).toEqual(at('22T04:00'));
    expect(resolveClock({ ...missed, resolveMinutes: 6600 }, IST, at('22T05:00')).resolveBreachedAt).toBeNull();
  });

  it('0 minutes means no deadline', () => {
    expect(resolveClock({ ...clock, resolveMinutes: 0 }, IST, at('29T05:00')).resolveDueAt).toBeNull();
  });

  it('is late only while someone still has to act', () => {
    const t = { status: 'OPEN' as const, firstRespondedAt: null, firstResponseDueAt: at('21T05:00'), resolveDueAt: at('22T05:00') };
    expect(lateness(t, at('21T06:00'))).toEqual({ responseOverdue: true, resolveOverdue: false });
    expect(lateness({ ...t, firstRespondedAt: at('21T04:00') }, at('22T06:00'))).toEqual({ responseOverdue: false, resolveOverdue: true });
    expect(lateness({ ...t, status: 'RESOLVED' }, at('29T06:00'))).toEqual({ responseOverdue: false, resolveOverdue: false });
  });
});
