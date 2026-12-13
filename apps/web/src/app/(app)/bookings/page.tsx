'use client';

import { useCallback, useEffect, useState } from 'react';
import { BookingItem } from '@/components/bookings/lead-bookings';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Button, EmptyState, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Booking, BOOKING_STATUS, BookingStatus } from '@/lib/bookings';

/** Bookings across the leads you can see, with the ones waiting for your decision one click away. */
export default function BookingsPage() {
  const { can } = useAuth();
  const approver = can('booking:approve');
  const projects = useProjects();
  const [waiting, setWaiting] = useState(approver);
  const [status, setStatus] = useState<BookingStatus | ''>('');
  const [projectId, setProjectId] = useState('');
  const [rows, setRows] = useState<Booking[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '50' });
        if (waiting) params.set('awaitingMyDecision', 'yes');
        else if (status) params.set('status', status);
        if (projectId) params.set('projectId', projectId);
        if (after) params.set('cursor', after);
        const page = await api<Page<Booking>>(`/bookings?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.nextCursor);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load bookings');
      } finally {
        setLoading(false);
      }
    },
    [waiting, status, projectId],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <>
      <PageHeader
        title="Bookings"
        description="Every booking needs approval from a second person before the unit is booked. Request bookings from the lead's page."
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {approver && (
          <div role="radiogroup" aria-label="Which bookings" className="flex gap-1">
            {[
              { key: true, label: 'Waiting for my decision' },
              { key: false, label: 'All bookings' },
            ].map((r) => (
              <button
                key={String(r.key)}
                type="button"
                role="radio"
                aria-checked={waiting === r.key}
                onClick={() => setWaiting(r.key)}
                className={`rounded-full px-3 py-1 text-sm ${waiting === r.key ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}
              >
                {r.label}
              </button>
            ))}
          </div>
        )}
        {!waiting && (
          <div className="w-52">
            <Select value={status} onChange={(e) => setStatus(e.target.value as BookingStatus | '')} aria-label="Status">
              <option value="">Any status</option>
              {(Object.keys(BOOKING_STATUS) as BookingStatus[]).map((s) => (
                <option key={s} value={s}>
                  {BOOKING_STATUS[s]}
                </option>
              ))}
            </Select>
          </div>
        )}
        <div className="w-52">
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {loading && rows.length === 0 ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState title={waiting ? 'Nothing is waiting for your decision' : 'No bookings found'}>
          {waiting ? 'Bookings and cancellations that others request show up here.' : 'Request a booking from a lead’s page.'}
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {rows.map((b) => (
            <BookingItem key={b.id} booking={b} showLead withPayments={!waiting} onChanged={() => load()} />
          ))}
        </ul>
      )}
      {cursor && (
        <div className="mt-4">
          <Button variant="secondary" disabled={loading} onClick={() => void load(cursor)}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
