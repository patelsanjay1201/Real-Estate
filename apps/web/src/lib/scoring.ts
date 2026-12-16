export type Band = 'HIGH' | 'MEDIUM' | 'LOW';

export interface Factor {
  feature: string;
  label: string;
  effect: 'up' | 'down';
}

export interface Prediction {
  origin: 'AI_SUGGESTED';
  probability: number;
  band: Band;
  baseRate: number;
  factors: Factor[];
  early: boolean;
  scoredAt: string;
  modelVersion: number;
}

export interface ScoreModel {
  id: string;
  version: number;
  status: 'ACTIVE' | 'RETIRED';
  metrics: {
    trainingLeads: number;
    bookings: number;
    baseRate: number;
    holdoutLeads: number;
    holdoutBookings: number;
    auc: number | null;
    weak: boolean;
    features: number;
  };
  horizonDays: number;
  windowDays: number;
  trainedAt: string;
  retiredAt: string | null;
  trainedBy?: { fullName: string };
  weights?: { feature: string; label: string; weight: number }[];
}

export const BAND_LABEL: Record<Band, string> = { HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };
export const BAND_TONE: Record<Band, 'green' | 'neutral' | 'amber'> = { HIGH: 'green', MEDIUM: 'neutral', LOW: 'amber' };
export const pct = (p: number) => `${Math.round(p * 1000) / 10}%`;
