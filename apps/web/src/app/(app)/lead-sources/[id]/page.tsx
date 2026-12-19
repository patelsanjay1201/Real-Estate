'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { ConnectPanel } from '@/components/intake/key-panel';
import { SourceForm } from '@/components/intake/source-form';
import { Alert, Badge, Button, Card, EmptyState, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Intake, IntakeSource, KINDS, MetaEvent, STATUS_TEXT, statusTone } from '@/lib/intake';
import { SOURCES } from '@/lib/leads';
import { useOrgTime } from '@/lib/time';

export default function LeadSourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useAuth();
  const time = useOrgTime();
  const [source, setSource] = useState<IntakeSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState<string | undefined>();
  const [emailAddress, setEmailAddress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const manage = can('intake:manage');

  const load = useCallback(async () => {
    try {
      setSource((await api<{ data: IntakeSource }>(`/intake-sources/${id}`)).data);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the lead source');
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  if (!source) {
    return error ? <Alert>{error}</Alert> : <Spinner />;
  }

  return (
    <>
      <nav className="mb-2 text-sm text-slate-500" aria-label="Breadcrumb">
        <Link href="/lead-sources" className="hover:underline">
          Lead sources
        </Link>{' '}
        / <span className="text-slate-800">{source.name}</span>
      </nav>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{source.name}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {KINDS[source.kind]} · leads tagged {SOURCES[source.channel] ?? source.channel}
            {source.project && <> · {source.project.name}</>}
            {source.campaign && <> · campaign {source.campaign}</>} · go to {source.owner?.fullName ?? 'the person your lead assignment rules pick (unassigned if no rule matches)'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {source.active ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
          {manage && (
            <>
              <Button variant="secondary" onClick={() => setEditing((v) => !v)}>
                {editing ? 'Close' : 'Edit'}
              </Button>
              <Button
                variant="secondary"
                busy={busy}
                onClick={() =>
                  void act(async () => {
                    const r = await api<{ data: IntakeSource }>(`/intake-sources/${id}`, {
                      method: 'PATCH',
                      headers: { 'If-Match': String(source.version) },
                      json: { active: !source.active },
                    });
                    setSource(r.data);
                  })
                }
              >
                {source.active ? 'Switch off' : 'Switch on'}
              </Button>
              {!['META_LEAD_ADS', 'WHATSAPP', 'VOICE_AGENT'].includes(source.kind) && (
                <Button
                  variant="danger"
                  busy={busy}
                  onClick={() =>
                    void act(async () => {
                      const r = await api<{
                        data: IntakeSource;
                        key: string;
                        emailAddress: string | null;
                      }>(`/intake-sources/${id}/rotate-key`, {
                        method: 'POST',
                      });
                      setSource(r.data);
                      setKey(r.key);
                      setEmailAddress(r.emailAddress);
                    })
                  }
                >
                  Issue new key
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {key && (
        <div className="mb-4">
          <Alert tone="info">
            {source.kind === 'EMAIL'
              ? 'The previous forwarding address has stopped working. Update your email forwarding with the new one.'
              : 'The previous key has stopped working. Update your website or partner with the new one.'}
          </Alert>
        </div>
      )}
      {editing && (
        <div className="mb-6">
          <SourceForm
            source={source}
            onSaved={(s) => {
              setSource(s);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[1fr_26rem]">
        <div className="space-y-6">
          {source.kind === 'META_LEAD_ADS' && <MetaEvents sourceId={id} canRetry={manage} />}
          <Submissions sourceId={id} email={source.kind === 'EMAIL'} />
        </div>
        <div className="space-y-6">
          <ConnectPanel source={source} revealedKey={key} emailAddress={emailAddress} />
          {source.kind === 'EMAIL' && (
            <Card>
              <h2 className="mb-2 font-semibold text-slate-900">Allowed senders</h2>
              {source.allowedSenders.length ? (
                <ul className="text-sm">
                  {source.allowedSenders.map((o) => (
                    <li key={o}>{o}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-600">
                  Alerts from any sender are read. Add the portal&apos;s address or @domain to refuse others.
                </p>
              )}
              <p className="mt-2 text-xs text-slate-400">Created {time.date(source.createdAt)}</p>
            </Card>
          )}
          {source.kind === 'WEB_FORM' && (
            <Card>
              <h2 className="mb-2 font-semibold text-slate-900">Allowed websites</h2>
              {source.allowedOrigins.length ? (
                <ul className="text-sm">
                  {source.allowedOrigins.map((o) => (
                    <li key={o}>{o}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-600">Any website may post to this form. Add your site&apos;s address to refuse others.</p>
              )}
              {source.redirectUrl && <p className="mt-2 text-sm text-slate-600">Thank-you page: {source.redirectUrl}</p>}
              <p className="mt-2 text-xs text-slate-400">Created {time.date(source.createdAt)}</p>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function Submissions({ sourceId, email }: { sourceId: string; email: boolean }) {
  const time = useOrgTime();
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<Intake[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      try {
        const q = new URLSearchParams({ limit: '50' });
        if (status) q.set('status', status);
        if (after) q.set('cursor', after);
        const r = await api<Page<Intake>>(`/intake-sources/${sourceId}/intakes?${q}`);
        setRows((prev) => (after && prev ? [...prev, ...r.data] : r.data));
        setCursor(r.page.hasMore ? r.page.nextCursor : null);
        setError(null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load submissions');
      } finally {
        setLoading(false);
      }
    },
    [sourceId, status],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="font-semibold text-slate-900">Recent submissions</h2>
        <div className="w-48">
          <label htmlFor="intake-status" className="sr-only">
            Show
          </label>
          <Select id="intake-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {Object.entries(STATUS_TEXT).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <p className="mb-3 text-xs text-slate-500">
        Names and full numbers are on the lead itself, where your data scope decides who sees them.
      </p>
      {error && <Alert>{error}</Alert>}
      {!rows && !error ? (
        <Spinner />
      ) : rows && rows.length === 0 ? (
        <EmptyState title="Nothing received yet">
          {email
            ? 'Alerts appear here within a minute of arriving in the mailbox.'
            : 'Submissions appear here as soon as the form or partner sends one.'}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500">
              <tr>
                <th className="py-2 pr-3 font-medium">Received</th>
                <th className="py-2 pr-3 font-medium">Result</th>
                <th className="py-2 pr-3 font-medium">Phone</th>
                <th className="py-2 pr-3 font-medium">{email ? 'Email' : 'Campaign'}</th>
                <th className="py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {rows?.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 align-top">
                  <td className="py-2 pr-3 whitespace-nowrap">{time.dateTime(r.createdAt)}</td>
                  <td className="py-2 pr-3">
                    <Badge tone={statusTone(r.status)}>{STATUS_TEXT[r.status]}</Badge>
                  </td>
                  <td className="py-2 pr-3">{r.phoneLast4 ? `…${r.phoneLast4}` : '—'}</td>
                  <td className="py-2 pr-3">
                    {r.email ? (
                      <>
                        <span className="block">{r.email.subject || '(no subject)'}</span>
                        <span className="block text-xs text-slate-400">from {r.email.from ?? 'unknown sender'}</span>
                      </>
                    ) : r.ad ? (
                      <span className="text-xs text-slate-500">
                        {r.ad.platform === 'google' ? `Google campaign ${r.ad.campaignId ?? '—'}` : `Meta form ${r.ad.formId ?? '—'}`}
                      </span>
                    ) : (
                      (r.attribution.utm_campaign ?? '—')
                    )}
                  </td>
                  <td className="py-2 text-slate-600">
                    {r.leadId && (
                      <Link className="underline" href={`/leads/${r.leadId}`}>
                        Open lead
                      </Link>
                    )}
                    {r.reason && <span>{r.reason}</span>}
                    {r.email?.text && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-slate-700">Show the email</summary>
                        <pre
                          className="mt-1 max-h-60 overflow-auto rounded bg-slate-50 p-2 text-xs break-all whitespace-pre-wrap"
                          tabIndex={0}
                        >
                          {r.email.text}
                        </pre>
                      </details>
                    )}
                    {r.attribution.utm_source && <span className="block text-xs text-slate-400">from {r.attribution.utm_source}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor && (
        <div className="mt-3 flex justify-center">
          <Button variant="secondary" busy={loading} onClick={() => void load(cursor)}>
            Load more
          </Button>
        </div>
      )}
    </Card>
  );
}

const META_STATUS: Record<MetaEvent['status'], { text: string; tone: 'green' | 'neutral' | 'amber' | 'red' }> = {
  PENDING: { text: 'Waiting', tone: 'neutral' },
  DONE: { text: 'Read', tone: 'green' },
  IGNORED: { text: 'Skipped', tone: 'amber' },
  FAILED: { text: 'Failed', tone: 'red' },
};

/** Leads Meta told us about that are still waiting to be read, or could not be read. */
function MetaEvents({ sourceId, canRetry }: { sourceId: string; canRetry: boolean }) {
  const time = useOrgTime();
  const [rows, setRows] = useState<MetaEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<Page<MetaEvent>>(`/intake-sources/${sourceId}/meta-events?limit=50`);
      setRows(r.data.filter((e) => e.status !== 'DONE'));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load Meta leads');
    }
  }, [sourceId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function retry(id: string) {
    setBusy(id);
    try {
      await api(`/intake-sources/${sourceId}/meta-events/${id}/retry`, { method: 'POST' });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not retry');
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <h2 className="mb-1 font-semibold text-slate-900">Meta leads waiting or not read</h2>
      <p className="mb-3 text-xs text-slate-500">Leads read successfully are listed under Recent submissions.</p>
      {error && <Alert>{error}</Alert>}
      {!rows && !error ? (
        <Spinner />
      ) : rows && rows.length === 0 ? (
        <p className="text-sm text-slate-600">Nothing waiting. Every lead Meta has sent so far was read.</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm">
          {rows?.map((e) => (
            <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
              <div>
                <Badge tone={META_STATUS[e.status].tone}>{META_STATUS[e.status].text}</Badge>{' '}
                <span className="text-slate-700">
                  Lead {e.leadgenId}
                  {e.formId && <> · form {e.formId}</>}
                </span>
                <span className="block text-xs text-slate-500">
                  Received {time.dateTime(e.createdAt)} · {e.attempts} attempt{e.attempts === 1 ? '' : 's'}
                  {e.nextAttemptAt && <> · next try {time.dateTime(e.nextAttemptAt)}</>}
                </span>
                {e.lastError && <span className="block text-xs break-all text-slate-600">{e.lastError}</span>}
              </div>
              {canRetry && (e.status === 'FAILED' || e.status === 'IGNORED') && (
                <Button variant="secondary" busy={busy === e.id} onClick={() => void retry(e.id)}>
                  Try again
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
