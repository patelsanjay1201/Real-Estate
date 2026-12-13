import { dateBounds, dayBounds } from './zoned-time';

describe('dayBounds', () => {
  it('uses the organization timezone, not UTC', () => {
    // 20:00 UTC on 12 Dec is 01:30 on 13 Dec in India.
    const { start, end } = dayBounds('Asia/Kolkata', new Date('2026-12-12T20:00:00Z'));
    expect(start.toISOString()).toBe('2026-12-12T18:30:00.000Z');
    expect(end.toISOString()).toBe('2026-12-13T18:30:00.000Z');
  });
  it('handles a daylight-saving change', () => {
    // New York moves clocks forward on 8 March 2026: that day is 23 hours long.
    const { start, end } = dayBounds('America/New_York', new Date('2026-03-08T15:00:00Z'));
    expect(start.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(end.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });
  it('works for UTC', () => {
    const { start, end } = dayBounds('UTC', new Date('2026-12-12T23:59:59Z'));
    expect(start.toISOString()).toBe('2026-12-12T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-13T00:00:00.000Z');
  });
});

describe('dateBounds', () => {
  it('gives the local day of a date as UTC instants, in zones ahead of and behind UTC', () => {
    expect(dateBounds('Asia/Kolkata', '2026-12-13')).toEqual({
      start: new Date('2026-12-12T18:30:00Z'),
      end: new Date('2026-12-13T18:30:00Z'),
    });
    expect(dateBounds('Pacific/Kiritimati', '2026-12-13')).toEqual({
      start: new Date('2026-12-12T10:00:00Z'),
      end: new Date('2026-12-13T10:00:00Z'),
    });
    expect(
      dateBounds('America/Los_Angeles', '2026-03-08').end.getTime() - dateBounds('America/Los_Angeles', '2026-03-08').start.getTime(),
    ).toBe(23 * 3_600_000);
  });
});
