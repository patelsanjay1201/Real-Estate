import {
  addDays,
  daysInclusive,
  dueAlerts,
  exposure,
  formatMinor,
  isReduction,
  pacing,
  splitProblem,
  type BudgetInForce,
  type Change,
} from './budget-rules';

const S = { thresholds: [80, 100], dailyOverPlanPercent: 20, safetyBufferPercent: 5 };
const rupees = (n: number) => BigInt(n) * 100n;

describe('budget rules (ADR 0036)', () => {
  describe('days', () => {
    it('counts both ends and never goes negative', () => {
      expect(daysInclusive('2026-12-01', '2026-12-30')).toBe(30);
      expect(daysInclusive('2026-12-31', '2027-01-01')).toBe(2);
      expect(daysInclusive('2026-12-05', '2026-12-04')).toBe(0);
      expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
      expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    });
  });

  describe('total exposure', () => {
    it('is daily × days for a new daily budget: ₹5,000 a day for 30 days is ₹1,50,000', () => {
      const e = exposure({ type: 'DAILY', dailyMinor: rupees(5000), startDate: '2026-12-24', endDate: '2027-01-22', today: '2026-12-23' });
      expect(e).toEqual({ totalMinor: rupees(150_000), carriedMinor: 0n, pastDays: 0, remainingDays: 30 });
    });

    it('is the amount itself for a lifetime budget', () => {
      const e = exposure({
        type: 'LIFETIME',
        lifetimeMinor: rupees(90_000),
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        today: '2026-12-10',
      });
      expect(e.totalMinor).toBe(rupees(90_000));
      expect(e.carriedMinor).toBe(0n);
    });

    it('counts days already past at the previous approved daily amount', () => {
      // Approved ₹5,000 a day from the 1st; on the 11th ask for ₹8,000 a day to the 30th.
      const e = exposure({
        type: 'DAILY',
        dailyMinor: rupees(8000),
        startDate: '2026-12-01',
        endDate: '2026-12-30',
        today: '2026-12-11',
        previous: {
          type: 'DAILY',
          approvedDailyMinor: rupees(5000),
          approvedTotalMinor: rupees(150_000),
          startDate: '2026-12-01',
          endDate: '2026-12-30',
        },
      });
      expect(e.pastDays).toBe(10);
      expect(e.remainingDays).toBe(20);
      expect(e.carriedMinor).toBe(rupees(50_000));
      expect(e.totalMinor).toBe(rupees(50_000 + 160_000));
    });

    it('caps the carried part at the previous total, and spreads a previous lifetime budget evenly', () => {
      const capped = exposure({
        type: 'DAILY',
        dailyMinor: rupees(1000),
        startDate: '2026-12-01',
        endDate: '2026-12-30',
        today: '2026-12-11',
        previous: {
          type: 'DAILY',
          approvedDailyMinor: rupees(5000),
          approvedTotalMinor: rupees(20_000),
          startDate: '2026-12-01',
          endDate: '2026-12-30',
        },
      });
      expect(capped.carriedMinor).toBe(rupees(20_000));
      const spread = exposure({
        type: 'DAILY',
        dailyMinor: rupees(1000),
        startDate: '2026-12-01',
        endDate: '2026-12-30',
        today: '2026-12-11',
        previous: {
          type: 'LIFETIME',
          approvedDailyMinor: null,
          approvedTotalMinor: rupees(30_000),
          startDate: '2026-12-01',
          endDate: '2026-12-30',
        },
      });
      expect(spread.carriedMinor).toBe(rupees(10_000));
    });

    it('counts a campaign that started without a budget in full, at the new daily amount', () => {
      const e = exposure({ type: 'DAILY', dailyMinor: rupees(1000), startDate: '2026-12-01', endDate: '2026-12-10', today: '2026-12-06' });
      expect(e).toMatchObject({ pastDays: 5, remainingDays: 5, carriedMinor: rupees(5000), totalMinor: rupees(10_000) });
    });

    it('stays exact in paise', () => {
      const e = exposure({ type: 'DAILY', dailyMinor: 333_33n, startDate: '2026-12-01', endDate: '2026-12-03', today: '2026-12-01' });
      expect(e.totalMinor).toBe(99_999n);
    });
  });

  describe('reductions', () => {
    const cur: Change = {
      type: 'DAILY',
      currency: 'INR',
      dailyMinor: rupees(5000),
      totalMinor: rupees(150_000),
      startDate: '2026-12-01',
      endDate: '2026-12-30',
    };
    it('treats less money or an earlier end as a reduction', () => {
      expect(isReduction(cur, { ...cur, dailyMinor: rupees(4000), totalMinor: rupees(120_000) })).toBe(true);
      expect(isReduction(cur, { ...cur, endDate: '2026-12-20', totalMinor: rupees(100_000) })).toBe(true);
    });
    it('treats more money, a later end, an earlier start, another type or currency, or no change as a request', () => {
      expect(isReduction(cur, { ...cur, dailyMinor: rupees(6000), totalMinor: rupees(140_000) })).toBe(false);
      expect(isReduction(cur, { ...cur, totalMinor: rupees(160_000) })).toBe(false);
      expect(isReduction(cur, { ...cur, endDate: '2026-12-31', totalMinor: rupees(100_000) })).toBe(false);
      expect(isReduction(cur, { ...cur, startDate: '2026-11-30', totalMinor: rupees(100_000) })).toBe(false);
      expect(isReduction(cur, { ...cur, type: 'LIFETIME', dailyMinor: null, totalMinor: rupees(100) })).toBe(false);
      expect(isReduction(cur, { ...cur, currency: 'USD', totalMinor: rupees(100) })).toBe(false);
      expect(isReduction(cur, { ...cur })).toBe(false);
    });
  });

  describe('alerts', () => {
    const b: BudgetInForce = {
      id: 'b1',
      type: 'DAILY',
      currency: 'INR',
      approvedDailyMinor: rupees(1000),
      approvedTotalMinor: rupees(10_000),
      startDate: '2026-12-01',
      endDate: '2026-12-10',
    };
    const day = (d: number, amount: number, currency = 'INR') => ({
      date: `2026-12-${String(d).padStart(2, '0')}`,
      amountMinor: rupees(amount),
      currency,
    });
    const keys = (rows: ReturnType<typeof day>[], s = S) => dueAlerts(b, rows, s).map((a) => a.key);

    it('raises nothing under 80%', () => {
      expect(keys([day(1, 1000), day(2, 1000), day(3, 1000)])).toEqual([]);
    });
    it('raises 80%, then the buffer at 95%, then 100%, then over the limit', () => {
      const eight = [1, 2, 3, 4, 5, 6, 7, 8].map((d) => day(d, 1000));
      expect(keys(eight)).toEqual(['threshold:80']);
      expect(keys([...eight, day(9, 1100)])).toEqual(['threshold:80']);
      expect(keys([...eight, day(9, 1200), day(10, 0)])).toEqual(['threshold:80']);
      expect(keys([...eight, day(9, 1200), day(10, 300)])).toEqual(['threshold:80', 'buffer']);
      expect(keys([...eight, day(9, 1000), day(10, 1000)])).toEqual(['threshold:80', 'threshold:100', 'buffer']);
      const over = keys([...eight, day(9, 1000), day(10, 1100)]);
      expect(over).toEqual(['threshold:80', 'threshold:100', 'over_limit']);
    });
    it('marks the buffer and over-limit alerts as pausing, never the others', () => {
      const all = dueAlerts(b, [day(1, 11_000)], S);
      expect(all.filter((a) => a.pause).map((a) => a.key)).toEqual(['over_limit']);
    });
    it('raises a day more than 20% above its plan, once per day', () => {
      expect(keys([day(1, 1200)])).toEqual([]);
      expect(keys([day(1, 1201), day(2, 1500)])).toEqual(['daily:2026-12-01', 'daily:2026-12-02']);
    });
    it('uses an even daily plan for a lifetime budget', () => {
      const life: BudgetInForce = { ...b, type: 'LIFETIME', approvedDailyMinor: null };
      expect(dueAlerts(life, [day(1, 1300)], S).map((a) => a.key)).toEqual(['daily:2026-12-01']);
    });
    it('ignores spend outside the dates and in another currency', () => {
      expect(keys([day(1, 9000, 'USD'), { date: '2026-11-30', amountMinor: rupees(9000), currency: 'INR' }])).toEqual([]);
    });
    it('follows the settings: other thresholds and no buffer', () => {
      expect(keys([day(1, 5000)], { thresholds: [50, 75], dailyOverPlanPercent: 1000, safetyBufferPercent: 0 })).toEqual(['threshold:50']);
    });
  });

  describe('pacing', () => {
    const b: BudgetInForce = {
      id: 'b1',
      type: 'DAILY',
      currency: 'INR',
      approvedDailyMinor: rupees(1000),
      approvedTotalMinor: rupees(10_000),
      startDate: '2026-12-01',
      endDate: '2026-12-10',
    };
    it('compares spend with the plan to yesterday and lists days with nothing entered', () => {
      const p = pacing(
        b,
        [
          { date: '2026-12-01', amountMinor: rupees(1000), currency: 'INR' },
          { date: '2026-12-03', amountMinor: rupees(2500), currency: 'INR' },
        ],
        '2026-12-04',
      );
      expect(p).toMatchObject({
        spentMinor: rupees(3500),
        remainingMinor: rupees(6500),
        expectedToDateMinor: rupees(3000),
        pace: 'ahead',
        percentUsed: 35,
      });
      expect(p.missingDays).toEqual(['2026-12-02']);
    });
    it('says not started before the first day and ended after the last', () => {
      expect(pacing(b, [], '2026-11-30').pace).toBe('not_started');
      expect(pacing(b, [], '2026-12-15').pace).toBe('ended');
    });
  });

  it('refuses a split over the total or with a key twice', () => {
    expect(
      splitProblem(
        [
          { dimension: 'PLATFORM', key: 'META', amountMinor: 60n },
          { dimension: 'PLATFORM', key: 'GOOGLE', amountMinor: 40n },
        ],
        100n,
      ),
    ).toBeNull();
    expect(splitProblem([{ dimension: 'PLATFORM', key: 'META', amountMinor: 101n }], 100n)).toMatch(/more than the total/);
    expect(
      splitProblem(
        [
          { dimension: 'MONTH', key: '2026-12', amountMinor: 1n },
          { dimension: 'MONTH', key: '2026-12', amountMinor: 1n },
        ],
        100n,
      ),
    ).toMatch(/twice/);
  });

  it('formats money for notices', () => {
    expect(formatMinor(15_000_000n, 'INR')).toBe('₹1,50,000.00');
    expect(formatMinor('120050', 'USD')).toBe('$1,200.50');
  });
});
