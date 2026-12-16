import { auc, band, explain, features, split, predict, train, type LeadFacts } from './model';

const base: LeadFacts = {
  source: 'WEBSITE',
  hasCampaign: false,
  hasProject: false,
  hasBudget: false,
  hasBedrooms: false,
  hasUnitType: false,
  hasRequirements: false,
  responseMinutes: null,
  touches: 0,
  inbound: 0,
  repeatInquiry: false,
  visitScheduled: false,
};

describe('lead scoring model', () => {
  it('turns facts into named features with buckets', () => {
    expect(features(base)).toEqual(['source:WEBSITE', 'response:none', 'touches:0']);
    expect(features({ ...base, hasBudget: true, responseMinutes: 15, touches: 3, inbound: 1, visitScheduled: true })).toEqual([
      'source:WEBSITE',
      'budget',
      'response:15m',
      'touches:3-5',
      'inbound',
      'visit_scheduled',
    ]);
    expect(features({ ...base, responseMinutes: 61, touches: 6 })).toContain('response:1d');
    expect(features({ ...base, responseMinutes: 2000, touches: 6 })).toEqual(['source:WEBSITE', 'response:later', 'touches:6+']);
  });

  it('learns which features go with bookings and ranks leads by them', () => {
    const rows = [
      ...Array.from({ length: 30 }, (_, i) => ({ features: ['visit_scheduled', 'touches:3-5'], booked: i < 18 })),
      ...Array.from({ length: 70 }, (_, i) => ({ features: ['touches:0'], booked: i < 3 })),
    ];
    const w = train(rows);
    expect(w.coefficients.visit_scheduled).toBeGreaterThan(0);
    expect(w.coefficients['touches:0']).toBeLessThan(0);
    const hot = predict(w, ['visit_scheduled', 'touches:3-5']);
    const cold = predict(w, ['touches:0']);
    expect(hot).toBeGreaterThan(0.4);
    expect(cold).toBeLessThan(0.1);
    expect(predict(w, ['never_seen'])).toBeCloseTo(1 / (1 + Math.exp(-w.intercept)), 6);
    expect(explain(w, ['visit_scheduled', 'touches:3-5']).map((e) => e.effect)).toEqual(['up', 'up']);
    expect(explain(w, ['touches:0'])[0]).toMatchObject({ feature: 'touches:0', label: 'No calls or messages yet', effect: 'down' });
    expect(train(rows)).toEqual(w);
  });

  it('measures ranking with AUC', () => {
    expect(
      auc([
        { p: 0.9, booked: true },
        { p: 0.1, booked: false },
      ]),
    ).toBe(1);
    expect(
      auc([
        { p: 0.1, booked: true },
        { p: 0.9, booked: false },
      ]),
    ).toBe(0);
    expect(
      auc([
        { p: 0.5, booked: true },
        { p: 0.5, booked: false },
      ]),
    ).toBe(0.5);
    expect(auc([{ p: 0.5, booked: true }])).toBeNull();
  });

  it('holds back a fifth of each outcome, the same leads each time', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: `id-${String(99 - i).padStart(3, '0')}`, booked: i < 10 }));
    const { fit, hold } = split(rows);
    expect(hold).toHaveLength(20);
    expect(hold.filter((r) => r.booked)).toHaveLength(2);
    expect(fit).toHaveLength(80);
    expect(split([...rows].reverse()).hold).toEqual(hold);
  });

  it('bands a probability against the usual booking rate', () => {
    expect(band(0.2, 0.1)).toBe('HIGH');
    expect(band(0.1, 0.1)).toBe('MEDIUM');
    expect(band(0.04, 0.1)).toBe('LOW');
  });
});
