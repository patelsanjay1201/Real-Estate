/**
 * Booking-likelihood model (ADR 0026): L2-regularised logistic regression over yes/no features of a lead's
 * first days. Small, explainable, and trained in-process on the organization's own history: no external
 * service and no cost.
 */

/** What is known about a lead at the end of its first `windowDays` days (or now, if younger). */
export interface LeadFacts {
  source: string;
  hasCampaign: boolean;
  hasProject: boolean;
  hasBudget: boolean;
  hasBedrooms: boolean;
  hasUnitType: boolean;
  hasRequirements: boolean;
  /** Minutes to the first response within the window, or null if none. */
  responseMinutes: number | null;
  /** Calls and messages either way within the window. */
  touches: number;
  /** Messages from the customer within the window. */
  inbound: number;
  repeatInquiry: boolean;
  visitScheduled: boolean;
}

/** The yes/no features of a lead, by name. Names are stable: they are stored with each model. */
export function features(f: LeadFacts): string[] {
  const out = [`source:${f.source}`];
  if (f.hasCampaign) out.push('campaign');
  if (f.hasProject) out.push('project');
  if (f.hasBudget) out.push('budget');
  if (f.hasBedrooms) out.push('bedrooms');
  if (f.hasUnitType) out.push('unit_type');
  if (f.hasRequirements) out.push('requirements');
  const r = f.responseMinutes;
  out.push(
    r === null ? 'response:none' : r <= 15 ? 'response:15m' : r <= 60 ? 'response:1h' : r <= 1440 ? 'response:1d' : 'response:later',
  );
  out.push(f.touches === 0 ? 'touches:0' : f.touches <= 2 ? 'touches:1-2' : f.touches <= 5 ? 'touches:3-5' : 'touches:6+');
  if (f.inbound > 0) out.push('inbound');
  if (f.repeatInquiry) out.push('repeat_inquiry');
  if (f.visitScheduled) out.push('visit_scheduled');
  return out;
}

const SOURCE_LABELS: Record<string, string> = {
  PORTAL_99ACRES: '99acres',
  PORTAL_MAGICBRICKS: 'MagicBricks',
  PORTAL_HOUSING: 'Housing.com',
  PORTAL_NOBROKER: 'NoBroker',
  GOOGLE_ADS: 'Google Ads',
  META_ADS: 'Meta ads',
  WALK_IN: 'walk-in',
  CHANNEL_PARTNER: 'channel partner',
  VOICE_AGENT: 'voice agent',
  INCOMING_CALL: 'incoming call',
  CSV_IMPORT: 'CSV import',
  LANDING_PAGE: 'landing page',
};
const LABELS: Record<string, string> = {
  campaign: 'Came from a campaign',
  project: 'Interested in a project',
  budget: 'Gave a budget',
  bedrooms: 'Said how many bedrooms',
  unit_type: 'Chose a unit type',
  requirements: 'Described requirements',
  'response:15m': 'Answered within 15 minutes',
  'response:1h': 'Answered within an hour',
  'response:1d': 'Answered within a day',
  'response:later': 'Answered after a day',
  'response:none': 'Not answered yet',
  'touches:0': 'No calls or messages yet',
  'touches:1-2': '1 or 2 calls or messages',
  'touches:3-5': '3 to 5 calls or messages',
  'touches:6+': '6 or more calls or messages',
  inbound: 'Customer sent messages',
  repeat_inquiry: 'Enquired again',
  visit_scheduled: 'Site visit scheduled',
};
export function label(feature: string): string {
  if (feature.startsWith('source:')) {
    const s = feature.slice(7);
    return `Source: ${SOURCE_LABELS[s] ?? s.toLowerCase().replace(/_/g, ' ')}`;
  }
  return LABELS[feature] ?? feature;
}

export interface Weights {
  intercept: number;
  coefficients: Record<string, number>;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Batch gradient descent; deterministic for the same rows in the same order. */
export function train(rows: { features: string[]; booked: boolean }[], opts = { iterations: 600, rate: 0.5, l2: 0.01 }): Weights {
  const names = [...new Set(rows.flatMap((r) => r.features))].sort();
  const index = new Map(names.map((n, i) => [n, i]));
  const x = rows.map((r) => r.features.map((f) => index.get(f)!));
  const y = rows.map((r) => (r.booked ? 1 : 0));
  const w = new Array<number>(names.length).fill(0);
  const rate = y.reduce((a: number, b) => a + b, 0) / Math.max(rows.length, 1);
  let b = Math.log(Math.max(rate, 1e-6) / Math.max(1 - rate, 1e-6));
  const n = rows.length;
  for (let it = 0; it < opts.iterations; it++) {
    const gw = new Array<number>(names.length).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      const err = sigmoid(b + x[i].reduce((s, j) => s + w[j], 0)) - y[i];
      gb += err;
      for (const j of x[i]) gw[j] += err;
    }
    b -= (opts.rate * gb) / n;
    for (let j = 0; j < w.length; j++) w[j] -= opts.rate * (gw[j] / n + opts.l2 * w[j]);
  }
  return { intercept: round(b), coefficients: Object.fromEntries(names.map((nm, j) => [nm, round(w[j])])) };
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;

/** Probability of a booking; features the model never saw count as zero. */
export function predict(w: Weights, feats: string[]): number {
  return sigmoid(w.intercept + feats.reduce((s, f) => s + (w.coefficients[f] ?? 0), 0));
}

/** The features that moved this lead's score most, up and down. */
export function explain(w: Weights, feats: string[], max = 4): { feature: string; label: string; effect: 'up' | 'down' }[] {
  return feats
    .map((f) => ({ f, c: w.coefficients[f] ?? 0 }))
    .filter((x) => Math.abs(x.c) >= 0.05)
    .sort((a, b) => Math.abs(b.c) - Math.abs(a.c))
    .slice(0, max)
    .map(({ f, c }) => ({ feature: f, label: label(f), effect: c > 0 ? 'up' : 'down' }));
}

/** Area under the ROC curve (ties count half), or null without both outcomes. */
export function auc(scored: { p: number; booked: boolean }[]): number | null {
  const pos = scored.filter((s) => s.booked);
  const neg = scored.filter((s) => !s.booked);
  if (!pos.length || !neg.length) return null;
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a.p > b.p ? 1 : a.p === b.p ? 0.5 : 0;
  return Math.round((wins / (pos.length * neg.length)) * 1000) / 1000;
}

/**
 * Holds back every fifth booked lead and every fifth other lead (in id order) to measure the model, so
 * the check always has both outcomes when there are at least five bookings. The same split each time.
 */
export function split<T extends { id: string; booked: boolean }>(rows: T[]): { fit: T[]; hold: T[] } {
  const fit: T[] = [];
  const hold: T[] = [];
  const seen = { yes: 0, no: 0 };
  for (const r of [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const n = r.booked ? seen.yes++ : seen.no++;
    (n % 5 === 4 ? hold : fit).push(r);
  }
  return { fit, hold };
}

/** High, medium or low against the organization's usual booking rate. */
export function band(p: number, baseRate: number): 'HIGH' | 'MEDIUM' | 'LOW' {
  if (p >= baseRate * 2) return 'HIGH';
  if (p <= baseRate / 2) return 'LOW';
  return 'MEDIUM';
}
