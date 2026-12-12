'use client';

import { useAuth } from './auth';

/** Timestamps are stored in UTC and shown in the organization's configured timezone. */
export function useOrgTime() {
  const { me } = useAuth();
  const timeZone = me?.organizations.find((o) => o.id === me.activeOrganizationId)?.timezone;
  return {
    timeZone,
    dateTime: (iso: string | null | undefined) =>
      iso ? new Date(iso).toLocaleString('en-IN', { timeZone, dateStyle: 'medium', timeStyle: 'short' }) : '—',
    date: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-IN', { timeZone, dateStyle: 'medium' }) : '—'),
  };
}

/** A datetime-local input value (browser local time) as an ISO string, or null when empty. */
export const localInputToIso = (v: string) => (v ? new Date(v).toISOString() : null);

/** An ISO time as a datetime-local input value in the browser's local time. */
export function isoToLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
