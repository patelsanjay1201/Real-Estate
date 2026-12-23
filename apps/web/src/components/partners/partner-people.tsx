'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { Partner, PartnerUser } from '@/lib/partners';
import { useOrgTime } from '@/lib/time';

/** The partner's people who can sign in to the partner portal. */
export function PartnerPeople({ partner }: { partner: Partner }) {
  const { can } = useAuth();
  const time = useOrgTime();
  const [users, setUsers] = useState<PartnerUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const manage = can('partner:manage');

  const load = useCallback(async () => {
    try {
      setUsers((await api<{ data: PartnerUser[] }>(`/partners/${partner.id}/users`)).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load who has portal access');
    }
  }, [partner.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function run(key: string, fn: () => Promise<string | null>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
      await load();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save');
      return false;
    } finally {
      setBusy(null);
    }
  }

  const invite = (body: { fullName: string; email: string }) => async () => {
    const r = await api<{ data: { email: string; emailDelivered: boolean } }>(`/partners/${partner.id}/users`, { method: 'POST', json: body });
    return r.data.emailDelivered
      ? `A sign-in link was emailed to ${r.data.email}.`
      : `Access given, but the email to ${r.data.email} was not sent: email is not connected.`;
  };

  return (
    <Card>
      <h2 className="mb-2 font-semibold text-slate-900">Partner portal access</h2>
      <p className="mb-3 text-sm text-slate-600">
        These people register customers and follow them online, signing in with a code sent to their email.
      </p>
      <div className="space-y-2">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="info">{notice}</Alert>}
      </div>
      {!users && !error && <Spinner small />}
      {users?.length === 0 && <p className="text-sm text-slate-500">Nobody has access yet.</p>}
      <ul className="divide-y divide-slate-100">
        {users?.map((u) => (
          <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <div>
              <span className="font-medium text-slate-900">{u.fullName}</span> <span className="text-slate-600">{u.email}</span>
              <div className="text-xs text-slate-500">
                {u.lastLoginAt ? `Last signed in ${time.dateTime(u.lastLoginAt)}` : 'Has not signed in yet'}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={u.status === 'ACTIVE' ? 'green' : 'neutral'}>{u.status === 'ACTIVE' ? 'Has access' : 'Access taken away'}</Badge>
              {manage && u.status === 'ACTIVE' && (
                <Button
                  variant="secondary"
                  busy={busy === u.id}
                  aria-label={`Take access away from ${u.fullName}`}
                  onClick={() =>
                    void run(u.id, async () => {
                      await api(`/partners/${partner.id}/users/${u.id}/revoke`, { method: 'POST' });
                      return null;
                    })
                  }
                >
                  Take away
                </Button>
              )}
              {manage && u.status === 'REVOKED' && partner.status === 'ACTIVE' && (
                <Button
                  variant="secondary"
                  busy={busy === u.id}
                  aria-label={`Give access again to ${u.fullName}`}
                  onClick={() => void run(u.id, invite({ fullName: u.fullName, email: u.email }))}
                >
                  Give again
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {manage && partner.status === 'ACTIVE' && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const f = new FormData(form);
            const body = { fullName: String(f.get('fullName')).trim(), email: String(f.get('email')).trim() };
            void run('new', invite(body)).then((ok) => ok && form.reset());
          }}
        >
          <Field label="Name" htmlFor="pu-name">
            <Input id="pu-name" name="fullName" required minLength={2} maxLength={120} />
          </Field>
          <Field label="Email" htmlFor="pu-email">
            <Input id="pu-email" name="email" type="email" required />
          </Field>
          <Button type="submit" busy={busy === 'new'}>
            Give access
          </Button>
        </form>
      )}
    </Card>
  );
}
