import { addWorkingMinutes, isWorkingTime, workingMinutesBetween } from './working-time';

const IST = { timezone: 'Asia/Kolkata', startMinute: 9 * 60, endMinute: 20 * 60 };
const NY = { timezone: 'America/New_York', startMinute: 9 * 60, endMinute: 17 * 60 };

describe('addWorkingMinutes', () => {
  it('adds plain minutes inside working hours', () => {
    // 10:00 IST = 04:30 UTC
    expect(addWorkingMinutes(new Date('2026-12-14T04:30:00Z'), 30, IST).toISOString()).toBe('2026-12-14T05:00:00.000Z');
  });

  it('starts the clock at opening time for a lead that arrives at night', () => {
    // 23:00 IST on the 14th -> due 09:30 IST on the 15th (04:00 UTC)
    expect(addWorkingMinutes(new Date('2026-12-14T17:30:00Z'), 30, IST).toISOString()).toBe('2026-12-15T04:00:00.000Z');
    // 06:00 IST -> 09:30 IST the same day
    expect(addWorkingMinutes(new Date('2026-12-14T00:30:00Z'), 30, IST).toISOString()).toBe('2026-12-14T04:00:00.000Z');
  });

  it('carries what is left over into the next working day', () => {
    // 19:50 IST + 30 min -> 10 min today, 20 min tomorrow: 09:20 IST (03:50 UTC)
    expect(addWorkingMinutes(new Date('2026-12-14T14:20:00Z'), 30, IST).toISOString()).toBe('2026-12-15T03:50:00.000Z');
  });

  it('follows the organization timezone across daylight saving', () => {
    // New York, Saturday 7 March 2026 16:50 EST (21:50 UTC) + 30 min -> 10 min, then 20 min on Sunday after DST starts: 09:20 EDT = 13:20 UTC
    expect(addWorkingMinutes(new Date('2026-03-07T21:50:00Z'), 30, NY).toISOString()).toBe('2026-03-08T13:20:00.000Z');
  });

  it('knows when it is working time', () => {
    expect(isWorkingTime(new Date('2026-12-14T04:30:00Z'), IST)).toBe(true);
    expect(isWorkingTime(new Date('2026-12-14T17:30:00Z'), IST)).toBe(false);
  });
});

describe('workingMinutesBetween', () => {
  it('counts only working hours and undoes addWorkingMinutes', () => {
    const from = new Date('2026-12-14T14:20:00Z'); // 19:50 IST
    for (const minutes of [0, 5, 30, 700, 5000])
      expect(workingMinutesBetween(from, addWorkingMinutes(from, minutes, IST), IST)).toBe(minutes);
    // 21:00 to 08:00 IST: closed all night
    expect(workingMinutesBetween(new Date('2026-12-14T15:30:00Z'), new Date('2026-12-15T02:30:00Z'), IST)).toBe(0);
    expect(workingMinutesBetween(from, new Date(from.getTime() - 60_000), IST)).toBe(0);
  });

  it('counts a working day across a daylight-saving change as a normal day', () => {
    expect(workingMinutesBetween(new Date('2026-03-07T14:00:00Z'), new Date('2026-03-09T13:00:00Z'), NY)).toBe(2 * 480);
  });
});
