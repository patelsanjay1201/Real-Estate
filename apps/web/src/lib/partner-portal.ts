'use client';

import { ApiError, Problem } from './api';
import type { RegistrationStatus } from './partners';

/** Partner portal client: its own 12-hour token, kept for this browser tab only and apart from the staff and customer ones. */
const KEY = 'reos.partner';

export interface PartnerSession {
  accessToken: string;
  expiresAt: string;
  organization: string;
}

export function partnerSession(): PartnerSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as PartnerSession | null;
    return s && new Date(s.expiresAt).getTime() > Date.now() ? s : null;
  } catch {
    return null;
  }
}

export const savePartnerSession = (s: PartnerSession) => sessionStorage.setItem(KEY, JSON.stringify(s));
export const clearPartnerSession = () => sessionStorage.removeItem(KEY);

export async function partnerApi<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const s = partnerSession();
  if (s) headers.set('Authorization', `Bearer ${s.accessToken}`);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  const res = await fetch(`/api/v1/partner-portal${path}`, {
    ...init,
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) clearPartnerSession();
    const problem = (await res.json().catch(() => ({ status: res.status, code: 'NETWORK', title: res.statusText }))) as Problem;
    throw new ApiError(problem);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface PartnerMe {
  name: string;
  email: string;
  firmName: string;
  protectionDays: number;
  organization: { name: string; slug: string; timezone: string };
}

export interface PortalRegistration {
  id: string;
  customer: { name: string; phone: string; email: string | null };
  project: string | null;
  status: RegistrationStatus;
  registeredAt: string;
  protectedUntil: string | null;
  stage: string | null;
}

export interface PortalCommission {
  id: string;
  customer: string;
  project: string;
  status: 'IN_REVIEW' | 'APPROVED' | 'PAID' | 'CANCELLED';
  amountMinor: string | null;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  paidReference: string | null;
}
