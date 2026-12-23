'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { CommissionList } from '@/components/partners/commission-list';
import { PartnerForm } from '@/components/partners/partner-form';
import { PartnerPeople } from '@/components/partners/partner-people';
import { PartnerRegistrations } from '@/components/partners/partner-registrations';
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/money';
import { Partner, PARTNER_STATUS, partnerTone, percentText } from '@/lib/partners';

export default function PartnerPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useAuth();
  const [p, setP] = useState<Partner | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [editing, setEditing] = useState(false);
  const [suspending, setSuspending] = useState(false);
  const [busy, setBusy] = useState(false);
  const manage = can('partner:manage');

  const load = useCallback(async () => {
    try {
      setP((await api<{ data: Partner }>(`/partners/${id}`)).data);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.problem.status === 404) setNotFound(true);
      else setError(e instanceof ApiError ? e.message : 'Could not load the partner');
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function act(path: string, json: Record<string, unknown> = {}) {
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      setP((await api<{ data: Partner }>(`/partners/${p.id}/${path}`, { method: 'POST', json, headers: { 'If-Match': String(p.version) } })).data);
      setSuspending(false);
    } catch (e) {
      setError(
        e instanceof ApiError && e.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this partner. Reload the page and try again.'
          : e instanceof ApiError
            ? e.message
            : 'Could not save',
      );
    } finally {
      setBusy(false);
    }
  }

  if (notFound) return <Alert>This partner does not exist.</Alert>;
  if (!p)
    return error ? (
      <Alert>{error}</Alert>
    ) : (
      <div className="flex justify-center p-8">
        <Spinner />
      </div>
    );

  const facts: [string, string][] = [
    ['RERA number', p.reraNumber ?? 'Not added yet'],
    ['Contact', `${p.contactName}, ${p.phone}${p.email ? `, ${p.email}` : ''}`],
    ['City', p.city ?? '—'],
    ['PAN', p.pan ?? '—'],
    ['GSTIN', p.gstin ?? '—'],
    [
      'Commission',
      !p.commission
        ? 'Not set yet'
        : p.commission.type === 'PERCENT'
          ? `${percentText(p.commission.rateBps!)} of the agreed price`
          : `${formatMoney(p.commission.fixedMinor)} per booking`,
    ],
    ['Looked after by', p.manager ? `${p.manager.fullName}${p.manager.active ? '' : ' (no longer active)'}` : 'Nobody'],
    ...(p.notes ? ([['Notes', p.notes]] as [string, string][]) : []),
  ];

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/partners" className="underline">
          Channel partners
        </Link>
      </p>
      <PageHeader
        title={p.firmName}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={partnerTone(p.status)}>{PARTNER_STATUS[p.status]}</Badge>
            {manage && p.status !== 'ACTIVE' && (
              <Button busy={busy} onClick={() => void act('activate')}>
                Activate
              </Button>
            )}
            {manage && p.status !== 'SUSPENDED' && !suspending && (
              <Button variant="danger" onClick={() => setSuspending(true)}>
                Suspend
              </Button>
            )}
            {manage && !editing && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {p.status === 'SUSPENDED' && (
          <Alert tone="warning">
            Suspended: {p.suspendReason}. This partner cannot register customers or sign in. Customers already protected stay protected.
          </Alert>
        )}
        {suspending && (
          <Card>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void act('suspend', { reason: String(new FormData(e.currentTarget).get('reason')).trim() });
              }}
            >
              <Field label="Why is this partner suspended?" htmlFor="susp">
                <Input id="susp" name="reason" required minLength={3} maxLength={500} autoFocus />
              </Field>
              <Button type="submit" variant="danger" busy={busy}>
                Suspend partner
              </Button>
              <Button type="button" variant="secondary" onClick={() => setSuspending(false)}>
                Cancel
              </Button>
            </form>
          </Card>
        )}
        {editing ? (
          <PartnerForm
            partner={p}
            onSaved={(saved) => {
              setP(saved);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <Card>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              {facts.map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-slate-500">{k}</dt>
                  <dd className="text-slate-900">{v}</dd>
                </div>
              ))}
            </dl>
          </Card>
        )}
        {can('lead:read') && <PartnerRegistrations key={p.status} partner={p} />}
        {can('booking:read') && (
          <section aria-labelledby="pc-heading">
            <h2 id="pc-heading" className="mb-2 font-semibold text-slate-900">
              Commissions
            </h2>
            <CommissionList query={`&partnerId=${p.id}`} empty="A commission appears when a protected customer’s booking is confirmed." />
          </section>
        )}
        <PartnerPeople partner={p} />
      </div>
    </>
  );
}
