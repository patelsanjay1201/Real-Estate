'use client';

import { useCallback, useEffect, useState } from 'react';
import { RegisterCustomerForm } from '@/components/partners/register-customer-form';
import { Alert, Badge, Button, Card, EmptyState, Spinner } from '@/components/ui';
import { ApiError, Page } from '@/lib/api';
import { formatMoney } from '@/lib/money';
import { partnerApi, PartnerMe, PortalCommission, PortalRegistration } from '@/lib/partner-portal';
import { daysLeft, REGISTRATION_STATUS, registrationTone } from '@/lib/partners';
import { PartnerFrame } from './partner-frame';

const COMMISSION = {
  IN_REVIEW: { text: 'Being checked', tone: 'amber' },
  APPROVED: { text: 'Approved', tone: 'green' },
  PAID: { text: 'Paid', tone: 'green' },
  CANCELLED: { text: 'Booking cancelled', tone: 'red' },
} as const;

/** One list of the portal, loaded page by page. */
function usePortalList<T>(path: string) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    async (after?: string) => {
      try {
        const p = await partnerApi<Page<T>>(`${path}?limit=25${after ? `&cursor=${after}` : ''}`);
        setRows((prev) => (after ? [...(prev ?? []), ...p.data] : p.data));
        setCursor(p.page.hasMore ? p.page.nextCursor : null);
        setError(null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not reach the server');
      }
    },
    [path],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);
  return { rows, cursor, error, load };
}

function Home({ me }: { me: PartnerMe }) {
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const leads = usePortalList<PortalRegistration>('/leads');
  const commissions = usePortalList<PortalCommission>('/commissions');
  const date = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString('en-IN', { timeZone: me.organization.timezone, dateStyle: 'medium' }) : '—';

  useEffect(() => {
    partnerApi<{ data: { id: string; name: string; city: string }[] }>('/projects')
      .then((r) => setProjects(r.data.map((p) => ({ id: p.id, name: `${p.name}, ${p.city}` }))))
      .catch(() => setProjects([]));
  }, []);

  return (
    <div className="space-y-6">
      <Card>
        <h1 className="text-lg font-semibold text-slate-900">Register a customer</h1>
        <p className="mb-4 mt-1 text-sm text-slate-600">
          A customer who is new to {me.organization.name} is credited to {me.firmName} for {me.protectionDays} days.
        </p>
        <RegisterCustomerForm
          projects={projects}
          submit={async (json) => {
            const { data } = await partnerApi<{ data: PortalRegistration }>('/leads', { method: 'POST', json });
            await leads.load();
            return data.status === 'PROTECTED'
              ? { tone: 'success', text: `${data.customer.name} is registered and protected for you until ${date(data.protectedUntil)}.` }
              : {
                  tone: 'warning',
                  text: `${me.organization.name} already knows ${data.customer.name}, so this registration is recorded but not protected.`,
                };
          }}
        />
      </Card>

      <section aria-labelledby="my-customers">
        <h2 id="my-customers" className="mb-2 font-semibold text-slate-900">
          My customers
        </h2>
        {leads.error && <Alert>{leads.error}</Alert>}
        {!leads.rows && !leads.error && <Spinner small />}
        {leads.rows?.length === 0 && <EmptyState title="No customers yet">The customers you register show here with their progress.</EmptyState>}
        <ul className="space-y-2">
          {leads.rows?.map((r) => (
            <li key={r.id} className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-900">{r.customer.name}</div>
                  <div className="text-slate-600">
                    {r.customer.phone}
                    {r.project && ` · ${r.project}`}
                  </div>
                  <div className="text-xs text-slate-500">Registered {date(r.registeredAt)}</div>
                </div>
                <div className="sm:text-right">
                  <Badge tone={registrationTone(r.status)}>{REGISTRATION_STATUS[r.status]}</Badge>
                  {r.status === 'PROTECTED' && r.protectedUntil && (
                    <div className="mt-1 text-xs text-slate-500">
                      until {date(r.protectedUntil)}, {daysLeft(r.protectedUntil)} days left
                    </div>
                  )}
                  {r.stage && <div className="mt-1 text-xs text-slate-700">Stage: {r.stage}</div>}
                </div>
              </div>
            </li>
          ))}
        </ul>
        {leads.cursor && (
          <Button variant="secondary" className="mt-3" onClick={() => void leads.load(leads.cursor!)}>
            Show more
          </Button>
        )}
      </section>

      <section aria-labelledby="my-commissions">
        <h2 id="my-commissions" className="mb-2 font-semibold text-slate-900">
          My commissions
        </h2>
        {commissions.error && <Alert>{commissions.error}</Alert>}
        {!commissions.rows && !commissions.error && <Spinner small />}
        {commissions.rows?.length === 0 && (
          <EmptyState title="No commissions yet">One appears when a customer protected for you has a confirmed booking.</EmptyState>
        )}
        <ul className="space-y-2">
          {commissions.rows?.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white p-4 text-sm">
              <div>
                <div className="font-medium text-slate-900">{c.customer}</div>
                <div className="text-slate-600">{c.project}</div>
                {c.paidAt && (
                  <div className="text-xs text-slate-500">
                    Paid {date(c.paidAt)}, reference {c.paidReference}
                  </div>
                )}
              </div>
              <div className="sm:text-right">
                <div className="font-semibold text-slate-900">
                  {c.amountMinor ? formatMoney(c.amountMinor, c.currency) : c.status === 'IN_REVIEW' ? 'Amount shown once approved' : '—'}
                </div>
                <Badge tone={COMMISSION[c.status].tone}>{COMMISSION[c.status].text}</Badge>
              </div>
            </li>
          ))}
        </ul>
        {commissions.cursor && (
          <Button variant="secondary" className="mt-3" onClick={() => void commissions.load(commissions.cursor!)}>
            Show more
          </Button>
        )}
      </section>
    </div>
  );
}

export default function PartnerHome() {
  return <PartnerFrame>{(me) => <Home me={me} />}</PartnerFrame>;
}
