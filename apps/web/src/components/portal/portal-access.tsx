'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { LeadDetail } from '@/lib/leads';
import { useOrgTime } from '@/lib/time';

interface Access {
  eligible: boolean;
  contactEmail: string | null;
  /** True when this member sees phone numbers and emails masked. */
  masked?: boolean;
  account: {
    id: string;
    email: string;
    status: 'ACTIVE' | 'REVOKED';
    invitedBy: string;
    createdAt: string;
    revokedAt: string | null;
    lastLoginAt: string | null;
  } | null;
}

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Customer portal access for the lead's customer: shown once they have a confirmed booking. */
export function PortalAccess({ lead, onChanged }: { lead: LeadDetail; onChanged: () => Promise<void> }) {
  const { can } = useAuth();
  const time = useOrgTime();
  const [data, setData] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const manager = can('portal:manage');

  const load = useCallback(async () => {
    try {
      setData((await api<{ data: Access }>(`/leads/${lead.id}/portal-access`)).data);
      setError(null);
    } catch (e) {
      setError(message(e, 'Could not load portal access'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead.id, lead.version]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function act(path: string, json?: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: { emailDelivered?: boolean; email: string } }>(`/leads/${lead.id}/portal-access${path}`, {
        method: 'POST',
        json: json ?? {},
      });
      if (r.data.emailDelivered === false)
        setNotice(`Access given, but the email to ${r.data.email} was not sent: email is not connected.`);
      else if (r.data.emailDelivered) setNotice(`A sign-in link was emailed to ${r.data.email}.`);
      await load();
      await onChanged();
    } catch (e) {
      setError(message(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  if (!data && !error) return null;
  if (data && !data.eligible && !data.account) return null;
  const a = data?.account;
  const active = a?.status === 'ACTIVE';

  return (
    <Card>
      <section aria-labelledby="portal-heading">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 id="portal-heading" className="font-semibold text-slate-900">
            Customer portal
          </h2>
          {a && <Badge tone={active ? 'green' : 'neutral'}>{active ? 'Has access' : 'Access taken away'}</Badge>}
        </div>
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="info">{notice}</Alert>}
        {!data ? (
          <Spinner small />
        ) : active && a ? (
          <>
            <p className="mt-2 text-sm text-slate-700">
              Signs in as {a.email} with a code sent by email. Given by {a.invitedBy} on {time.dateTime(a.createdAt)}.{' '}
              {a.lastLoginAt ? `Last signed in ${time.dateTime(a.lastLoginAt)}.` : 'Has not signed in yet.'}
            </p>
            {manager && (
              <div className="mt-2">
                <Button variant="secondary" disabled={busy} onClick={() => void act('/revoke')}>
                  Take access away
                </Button>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="mt-2 text-sm text-slate-700">
              {a
                ? `Access was taken away on ${time.dateTime(a.revokedAt)}.`
                : 'The customer can follow their booking, payment schedule, receipts and documents online.'}
            </p>
            {manager && data.eligible && (
              <form
                className="mt-2 flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const email = String(new FormData(e.currentTarget).get('email') ?? '').trim();
                  void act('', email ? { email } : {});
                }}
              >
                <Field label="Customer's email" htmlFor="portal-email">
                  {data.masked ? (
                    <Input id="portal-email" name="email" type="email" placeholder="Leave empty to use the email on file" />
                  ) : (
                    <Input id="portal-email" name="email" type="email" required defaultValue={a?.email ?? data.contactEmail ?? ''} />
                  )}
                </Field>
                <Button type="submit" disabled={busy}>
                  {a ? 'Give access again' : 'Give portal access'}
                </Button>
              </form>
            )}
          </>
        )}
      </section>
    </Card>
  );
}
