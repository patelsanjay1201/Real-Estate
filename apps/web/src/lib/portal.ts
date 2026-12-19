'use client';

import { ApiError, Problem } from './api';

/**
 * Customer portal client. Customers have their own short-lived token (12 hours), kept for this browser
 * tab only and never shared with the staff app.
 */
const KEY = 'reos.portal';

export interface PortalSession {
  accessToken: string;
  expiresAt: string;
  organization: string;
}

export function portalSession(): PortalSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as PortalSession | null;
    return s && new Date(s.expiresAt).getTime() > Date.now() ? s : null;
  } catch {
    return null;
  }
}

export const savePortalSession = (s: PortalSession) => sessionStorage.setItem(KEY, JSON.stringify(s));
export const clearPortalSession = () => sessionStorage.removeItem(KEY);

async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  const s = portalSession();
  if (s) headers.set('Authorization', `Bearer ${s.accessToken}`);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  const res = await fetch(`/api/v1/portal${path}`, {
    ...init,
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) clearPortalSession();
    const problem = (await res.json().catch(() => ({ status: res.status, code: 'NETWORK', title: res.statusText }))) as Problem;
    throw new ApiError(problem);
  }
  return res;
}

export async function portalApi<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const res = await call(path, init);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export async function portalDownload(path: string, name: string) {
  const res = await call(path);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface PortalMe {
  name: string;
  email: string;
  organization: { name: string; slug: string; timezone: string };
}

export interface PortalBooking {
  id: string;
  number: string;
  status: 'CONFIRMED' | 'CANCELLED';
  project: string;
  unit: { number: string; floor: number | null; tower: string | null; type: string };
  agreedPriceMinor: string;
  currency: string;
  confirmedAt: string | null;
}

export interface PortalBookingDetail {
  booking: PortalBooking;
  totals: { agreedMinor: string; paidMinor: string; outstandingMinor: string; overdueMinor: string; refundedMinor: string };
  installments: {
    name: string;
    dueDate: string;
    amountMinor: string;
    paidMinor: string;
    outstandingMinor: string;
    state: 'PAID' | 'PART_PAID' | 'DUE' | 'OVERDUE';
  }[];
  payments: { id: string; receipt: string; amountMinor: string; receivedOn: string; method: string }[];
  refunds: { amountMinor: string; status: 'APPROVED' | 'PAID'; paidAt: string | null }[];
  onboarding: {
    status: string;
    steps: { name: string; required: boolean; status: 'PENDING' | 'DONE' | 'SKIPPED'; dueAt: string }[];
  } | null;
  documents: {
    id: string;
    fileName: string;
    category: string;
    status: 'UPLOADED' | 'VERIFIED' | 'REJECTED';
    rejectionReason: string | null;
    uploadedAt: string;
  }[];
}

export const unitText = (u: PortalBooking['unit']) =>
  [u.tower && `Tower ${u.tower}`, `Unit ${u.number}`, u.floor != null ? `floor ${u.floor}` : null, u.type].filter(Boolean).join(' · ');
