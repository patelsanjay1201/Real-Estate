'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ConnectPanel } from '@/components/intake/key-panel';
import { SourceForm } from '@/components/intake/source-form';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { InboxStatus, IntakeSource, KINDS, SpamProtection } from '@/lib/intake';
import { ago, SOURCES } from '@/lib/leads';

export default function LeadSourcesPage() {
  const { can } = useAuth();
  const [rows, setRows] = useState<IntakeSource[] | null>(null);
  const [protection, setProtection] = useState<SpamProtection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [created, setCreated] = useState<{
    source: IntakeSource;
    key: string;
    emailAddress: string | null;
  } | null>(null);
  const [inbox, setInbox] = useState<InboxStatus | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{
        data: IntakeSource[];
        spamProtection: SpamProtection;
      }>('/intake-sources');
      setRows(r.data);
      setProtection(r.spamProtection);
      setError(null);
      if (r.data.some((s) => s.kind === 'EMAIL')) {
        setInbox((await api<{ data: InboxStatus }>('/intake-sources/email-inbox')).data);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load lead sources');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <>
      <PageHeader
        title="Lead sources"
        description="Website forms, landing pages, partner systems, portal lead-alert emails, Google and Meta ad lead forms and WhatsApp numbers that send leads in automatically."
        actions={
          can('intake:manage') && (
            <Button
              onClick={() => {
                setShowNew((v) => !v);
                setCreated(null);
              }}
            >
              {showNew ? 'Close' : 'New source'}
            </Button>
          )
        }
      />
      {showNew && (
        <div className="mb-6">
          <SourceForm
            onSaved={async (s, key, emailAddress) => {
              setShowNew(false);
              if (key)
                setCreated({
                  source: s,
                  key,
                  emailAddress: emailAddress ?? null,
                });
              await load();
            }}
            onCancel={() => setShowNew(false)}
          />
        </div>
      )}
      {created && (
        <div className="mb-6 space-y-2">
          <ConnectPanel source={created.source} revealedKey={created.key} emailAddress={created.emailAddress} />
          <p className="text-sm">
            <Link className="underline" href={`/lead-sources/${created.source.id}`}>
              Open {created.source.name}
            </Link>
          </p>
        </div>
      )}
      {protection && (
        <div className="mb-4">
          <Alert tone="info">
            Spam protection: a hidden honeypot field and rate limits
            {protection.captcha
              ? `, plus the ${protection.captcha === 'turnstile' ? 'Cloudflare Turnstile' : protection.captcha} human check`
              : '. No CAPTCHA is configured (set CAPTCHA_PROVIDER=turnstile to add the free Cloudflare check)'}
            .
          </Alert>
        </div>
      )}
      {inbox && (
        <div className="mb-4">
          <InboxNotice inbox={inbox} />
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {!rows && !error ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : rows && rows.length === 0 ? (
        <EmptyState title="No lead sources yet">
          Add one for each website form, landing page or partner that should send you leads.
        </EmptyState>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {rows?.map((s) => (
            <li key={s.id}>
              <Card className={s.active ? '' : 'opacity-70'}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <Link href={`/lead-sources/${s.id}`} className="font-semibold text-slate-900 underline-offset-2 hover:underline">
                      {s.name}
                    </Link>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {KINDS[s.kind]} · tagged {SOURCES[s.channel] ?? s.channel}
                      {s.project && <> · {s.project.name}</>}
                    </p>
                  </div>
                  {s.active ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
                </div>
                <dl className="mt-3 grid grid-cols-4 gap-2 text-center text-xs">
                  {(['CREATED', 'REPEAT', 'REJECTED', 'SPAM'] as const).map((k) => (
                    <div key={k} className="rounded bg-slate-50 p-2">
                      <dt className="text-slate-500">
                        {k === 'CREATED' ? 'New' : k === 'REPEAT' ? 'Repeat' : k === 'REJECTED' ? 'Rejected' : 'Spam'}
                      </dt>
                      <dd className="text-base font-semibold text-slate-800">{s.last30Days?.[k] ?? 0}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 text-xs text-slate-500">
                  Last 30 days · leads go to{' '}
                  {s.owner ? (
                    s.owner.fullName + (s.owner.active ? '' : ' (inactive: leads arrive unassigned)')
                  ) : can('assignment:read') ? (
                    <Link href="/assignment-rules" className="underline">
                      the person your lead assignment rules pick
                    </Link>
                  ) : (
                    'the person your lead assignment rules pick'
                  )}{' '}
                  ·{' '}
                  {s.lastUsedAt ? `last lead ${ago(s.lastUsedAt)} ago` : 'no leads yet'}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Whether lead-alert emails are being collected. Never says connected unless the last check worked. */
function InboxNotice({ inbox }: { inbox: InboxStatus }) {
  if (inbox.provider === 'none') {
    return (
      <Alert>
        Lead-alert emails: not connected. No mailbox is set up on the server (INBOUND_EMAIL_PROVIDER is none), so forwarded alerts are not
        being read.
      </Alert>
    );
  }
  if (inbox.lastError) return <Alert>Lead-alert emails: the mailbox could not be checked. Last error: {inbox.lastError}</Alert>;
  if (!inbox.lastCheckAt)
    return <Alert tone="info">Lead-alert emails: the mailbox {inbox.address} has not been checked yet. It is checked every minute.</Alert>;
  return (
    <Alert tone="success">
      Lead-alert emails: connected to {inbox.address}. Last checked {ago(inbox.lastCheckAt)} ago
      {inbox.lastResult ? `, ${inbox.lastResult.fetched} new email${inbox.lastResult.fetched === 1 ? '' : 's'}` : ''}.
    </Alert>
  );
}
