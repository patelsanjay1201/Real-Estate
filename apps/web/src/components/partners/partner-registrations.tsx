'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { daysLeft, Partner, Registration, REGISTRATION_STATUS, RegistrationStatus, registrationTone } from '@/lib/partners';
import { useOrgTime } from '@/lib/time';
import { RegisterCustomerForm } from './register-customer-form';

/** The customers a partner registered, and the form to register one for them. */
export function PartnerRegistrations({ partner }: { partner: Partner }) {
  const { can } = useAuth();
  const time = useOrgTime();
  const canRegister = can('lead:create') && partner.status === 'ACTIVE';
  const projects = useProjects(canRegister);
  const [rows, setRows] = useState<Registration[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [releasing, setReleasing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (after?: string) => {
      try {
        const params = new URLSearchParams({ limit: '25' });
        if (status) params.set('status', status);
        if (after) params.set('cursor', after);
        const p = await api<Page<Registration>>(`/partners/${partner.id}/registrations?${params}`);
        setRows((prev) => (after ? [...(prev ?? []), ...p.data] : p.data));
        setCursor(p.page.hasMore ? p.page.nextCursor : null);
        setError(null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load the registered customers');
      }
    },
    [partner.id, status],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function release(e: React.FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get('reason')).trim();
    setBusy(true);
    setError(null);
    try {
      await api(`/partner-registrations/${id}/release`, { method: 'POST', json: { reason } });
      setReleasing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not release the protection');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <h2 className="font-semibold text-slate-900">Registered customers</h2>
        <div className="flex items-end gap-2">
          <Select aria-label="Show registrations" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {(Object.keys(REGISTRATION_STATUS) as RegistrationStatus[]).map((s) => (
              <option key={s} value={s}>
                {REGISTRATION_STATUS[s]}
              </option>
            ))}
          </Select>
          {canRegister && (
            <Button className="shrink-0" onClick={() => setAdding((v) => !v)}>
              {adding ? 'Close' : 'Register a customer'}
            </Button>
          )}
        </div>
      </div>
      {adding && (
        <div className="mb-4 rounded-md border border-slate-200 bg-slate-50 p-4">
          <RegisterCustomerForm
            projects={projects}
            submit={async (json) => {
              const { data } = await api<{ data: Registration }>(`/partners/${partner.id}/registrations`, { method: 'POST', json });
              await load();
              return data.status === 'PROTECTED'
                ? { tone: 'success', text: `${data.customer.name} is a new lead, protected for ${partner.firmName} until ${time.date(data.protectedUntil)}.` }
                : { tone: 'warning', text: `${data.customer.name} is already a known customer, so the registration is recorded but not protected.` };
            }}
          />
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {!rows && !error && <Spinner small />}
      {rows?.length === 0 && (
        <p className="text-sm text-slate-500">{status ? 'None with this status.' : 'No customers that you can see were registered yet.'}</p>
      )}
      <ul className="divide-y divide-slate-100">
        {rows?.map((r) => (
          <li key={r.id} className="py-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <Link href={`/leads/${r.lead.id}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">
                  {r.customer.name}
                </Link>{' '}
                <span className="text-slate-600">
                  {r.customer.phone}
                  {r.project && ` · ${r.project.name}`}
                </span>
                <div className="text-xs text-slate-500">
                  {time.dateTime(r.registeredAt)} by {r.registeredBy.fullName ?? 'the partner'}
                  {r.registeredBy.kind === 'PARTNER' && ' in the partner portal'} · lead stage: {r.lead.stage.name}
                </div>
                {r.released && (
                  <div className="text-xs text-slate-500">
                    Released by {r.released.by} on {time.date(r.released.at)}: {r.released.reason}
                  </div>
                )}
              </div>
              <div className="text-right">
                <Badge tone={registrationTone(r.status)}>{REGISTRATION_STATUS[r.status]}</Badge>
                {r.status === 'PROTECTED' && r.protectedUntil && (
                  <div className="mt-1 text-xs text-slate-500">
                    until {time.date(r.protectedUntil)}, {daysLeft(r.protectedUntil)} days left
                  </div>
                )}
                {r.status === 'PROTECTED' && can('partner:release') && releasing !== r.id && (
                  <button
                    type="button"
                    className="mt-1 text-xs underline"
                    aria-label={`Release ${r.customer.name} early`}
                    onClick={() => setReleasing(r.id)}
                  >
                    Release early
                  </button>
                )}
              </div>
            </div>
            {releasing === r.id && (
              <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => void release(e, r.id)}>
                <Field label="Why is the protection ending early?" htmlFor={`rel-${r.id}`}>
                  <Input id={`rel-${r.id}`} name="reason" required minLength={3} maxLength={500} autoFocus />
                </Field>
                <Button type="submit" variant="danger" busy={busy}>
                  Release
                </Button>
                <Button type="button" variant="secondary" onClick={() => setReleasing(null)}>
                  Keep it
                </Button>
              </form>
            )}
          </li>
        ))}
      </ul>
      {cursor && (
        <Button variant="secondary" className="mt-3" onClick={() => void load(cursor)}>
          Show more
        </Button>
      )}
    </Card>
  );
}
