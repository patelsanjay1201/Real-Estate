'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { Duplicates } from '@/components/leads/duplicates';
import { LeadAttribution } from '@/components/leads/lead-attribution';
import { LeadPartner } from '@/components/partners/lead-partner';
import { WhatsAppConversation } from '@/components/messages/conversation';
import { AgentCalls } from '@/components/calls/agent-calls';
import { AiQualification } from '@/components/ai/qualification-card';
import { BookingLikelihood } from '@/components/scoring/booking-likelihood';
import { useProjects, useUnitTypes } from '@/components/leads/use-projects';
import { LeadTickets } from '@/components/tickets/lead-tickets';
import { LeadTasks } from '@/components/tasks/lead-tasks';
import { LeadVisits } from '@/components/visits/lead-visits';
import { LeadBookings } from '@/components/bookings/lead-bookings';
import { PortalAccess } from '@/components/portal/portal-access';
import { LeadDocuments } from '@/components/documents/lead-documents';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Activity, ago, CALL_OUTCOMES, FIELD_LABELS, LeadDetail, SOURCES, stageTone } from '@/lib/leads';
import { label } from '@/lib/inventory';
import { formatMoney, toMinor } from '@/lib/money';
import { isoToLocalInput, localInputToIso, useOrgTime } from '@/lib/time';
import { INTEREST, type VisitInterest } from '@/lib/visits';

const errorText = (e: unknown, fallback: string) => {
  if (!(e instanceof ApiError)) return fallback;
  if (e.problem.code === 'STAGE_REQUIREMENTS_NOT_MET' && Array.isArray(e.problem.errors)) {
    return `Fill in ${(e.problem.errors as string[]).map((f) => FIELD_LABELS[f] ?? f).join(', ')} first.`;
  }
  return e.message;
};

export default function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useAuth();
  const time = useOrgTime();
  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<'' | 'conversation' | 'changes'>('');

  const reload = useCallback(async () => {
    try {
      const [l, a] = await Promise.all([
        api<{ data: LeadDetail }>(`/leads/${id}`),
        api<{ data: Activity[] }>(`/leads/${id}/activities?limit=100${kind ? `&kind=${kind}` : ''}`),
      ]);
      setLead(l.data);
      setActivities(a.data);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the lead');
    }
  }, [id, kind]);

  useEffect(() => {
    // Fetch on mount and when the id changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  if (!lead)
    return error ? (
      <Alert>{error}</Alert>
    ) : (
      <div className="flex justify-center p-10">
        <Spinner />
      </div>
    );
  const open = lead.stage.category === 'OPEN';
  const canUpdate = can('lead:update');

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-2 text-sm text-slate-500">
        <Link href="/leads" className="hover:underline">
          Leads
        </Link>{' '}
        / <span className="text-slate-700">{lead.contact.fullName}</span>
      </nav>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{lead.contact.fullName}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {lead.contact.masked ? (
              <span title="Masked: your role does not show customers' full phone numbers and emails">{lead.contact.phone}</span>
            ) : (
              <a href={`tel:${lead.contact.phone}`} className="hover:underline">
                {lead.contact.phone}
              </a>
            )}
            {lead.contact.email && <> · {lead.contact.email}</>} · {SOURCES[lead.source] ?? lead.source}
            {lead.campaign && <> · {lead.campaign}</>} · came in {ago(lead.createdAt)} ago
          </p>
          {lead.contact.consent.dnd && (
            <p className="mt-1 text-sm font-medium text-red-700">Do not disturb: no marketing contact on any channel.</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={stageTone(lead.stage.category)}>{lead.stage.name}</Badge>
          <span className="text-xs text-slate-500">for {ago(lead.stageChangedAt)}</span>
        </div>
      </div>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {lead.mergedIntoId && (
        <div className="mb-4">
          <Alert tone="info">
            This lead was merged into another lead for the same person. Its history now shows there.{' '}
            <Link href={`/leads/${lead.mergedIntoId}`} className="font-medium underline">
              Open the lead it was merged into
            </Link>
          </Alert>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          {canUpdate && <StageMover lead={lead} onDone={reload} />}
          {canUpdate && <LogActivity leadId={lead.id} onDone={reload} />}
          <nav aria-label="Jump to a section of this lead" className="flex flex-wrap gap-2 text-sm">
            {(
              [
                [can('visit:read'), 'lead-visits', 'Site visits'],
                [can('booking:read'), 'bookings', 'Bookings, agreement, onboarding and payments'],
                [can('portal:manage'), 'lead-portal', 'Customer portal'],
                [can('document:read'), 'lead-documents', 'Documents'],
                [can('ticket:read'), 'lead-tickets', 'Support tickets'],
                [true, 'lead-messages', 'WhatsApp and calls'],
                [true, 'lead-timeline', 'Timeline'],
              ] as const
            )
              .filter(([show]) => show)
              .map(([, id, text]) => (
                <a key={id} href={`#${id}`} className="rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-700 hover:bg-slate-50">
                  {text}
                </a>
              ))}
          </nav>
          {can('visit:read') && (
            <div id="lead-visits" className="scroll-mt-4">
              <LeadVisits lead={lead} open={open} onChanged={reload} />
            </div>
          )}
          {can('booking:read') && <LeadBookings lead={lead} open={open} onChanged={reload} />}
          <div id="lead-portal" className="scroll-mt-4">
            <PortalAccess lead={lead} onChanged={reload} />
          </div>
          {can('document:read') && (
            <div id="lead-documents" className="scroll-mt-4">
              <LeadDocuments lead={lead} onChanged={reload} />
            </div>
          )}
          {can('ticket:read') && (
            <div id="lead-tickets" className="scroll-mt-4">
              <LeadTickets lead={lead} />
            </div>
          )}
          <div id="lead-messages" className="scroll-mt-4 space-y-6">
            <WhatsAppConversation leadId={lead.id} onSent={reload} />
            <AgentCalls leadId={lead.id} />
          </div>
          <Card id="lead-timeline" className="scroll-mt-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-900">Timeline</h2>
              <div role="radiogroup" aria-label="Show in the timeline" className="flex gap-1">
                {(
                  [
                    ['', 'Everything'],
                    ['conversation', 'Calls, messages and notes'],
                    ['changes', 'Changes'],
                  ] as const
                ).map(([k, text]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    onClick={() => setKind(k)}
                    className={`rounded-full px-3 py-1 text-xs ${kind === k ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
            {activities.length === 0 && <p className="text-sm text-slate-500">Nothing here yet.</p>}
            <ol className="space-y-4">
              {activities
                .filter((a) => !(a.type === 'MERGED' && a.leadId !== lead.id))
                .map((a) => (
                  <li key={a.id} className="border-l-2 border-slate-200 pl-3">
                    <div className="text-sm text-slate-900">
                      {describe(a, time.dateTime)}
                      {a.leadId !== lead.id && <span className="ml-2 text-xs text-slate-500">(from a merged lead)</span>}
                    </div>
                    {a.body && <p className="mt-0.5 whitespace-pre-wrap text-sm text-slate-600">{a.body}</p>}
                    <div className="mt-0.5 text-xs text-slate-400">
                      {time.dateTime(a.createdAt)}
                      {a.actor?.fullName && ` · ${a.actor.fullName}`}
                      {a.origin !== 'HUMAN' && ` · ${label(a.origin)}`}
                    </div>
                  </li>
                ))}
            </ol>
          </Card>
        </div>
        <div className="space-y-6">
          {can('lead:merge') && open && !lead.mergedIntoId && <Duplicates lead={lead} onMerged={reload} />}
          <LeadPartner leadId={lead.id} version={lead.version} />
          <BookingLikelihood leadId={lead.id} />
          <AiQualification leadId={lead.id} open={open && !lead.mergedIntoId} onChanged={reload} />
          {can('task:read') && <LeadTasks lead={lead} open={open} onChanged={reload} />}
          <Details lead={lead} editable={canUpdate && open} onDone={reload} />
          {can('lead:assign') && <Assign lead={lead} onDone={reload} />}
          <ContactCard lead={lead} editable={canUpdate} onDone={reload} />
          <LeadAttribution leadId={lead.id} />
          {lead.otherInquiries.length > 0 && (
            <Card>
              <h2 className="mb-2 font-semibold text-slate-900">Other inquiries from this person</h2>
              <ul className="space-y-1 text-sm">
                {lead.otherInquiries.map((o) => (
                  <li key={o.id}>
                    <Link href={`/leads/${o.id}`} className="underline">
                      {o.project?.name ?? 'No project'}
                    </Link>{' '}
                    · {o.stage.name} · {SOURCES[o.source] ?? o.source}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function budgetText(min: string | null, max: string | null): string {
  if (min && max) return `${formatMoney(min)} to ${formatMoney(max)}`;
  if (max) return `Up to ${formatMoney(max)}`;
  if (min) return `From ${formatMoney(min)}`;
  return '—';
}

function describe(a: Activity, at: (iso: string) => string): string {
  const visitTime = (iso: unknown) => (typeof iso === 'string' ? at(iso) : '');
  const d = (a.data ?? {}) as Record<string, string | number | null>;
  switch (a.type) {
    case 'CREATED':
      return `Lead created from ${SOURCES[String(d.source)] ?? d.source}${d.campaign ? ` (${d.campaign})` : ''}${d.repeatContact ? ', for a returning customer' : ''}`;
    case 'STAGE_CHANGED':
      return `Moved from ${d.fromName} to ${d.toName}${d.lostReason ? `: ${d.lostReason}` : ''}`;
    case 'ASSIGNED':
      return `Assigned to ${d.toName ?? 'someone'}${d.fromName ? ` (was ${d.fromName})` : ''}${d.ruleName ? ` by the rule “${d.ruleName}”` : ''}`;
    case 'CALL_LOGGED':
      return `${d.direction === 'INBOUND' ? 'Incoming' : 'Outgoing'} call: ${label(String(d.outcome))}${d.durationSeconds ? `, ${Math.round(Number(d.durationSeconds) / 60)} min` : ''}`;
    case 'NOTE':
      return 'Note';
    case 'REPEAT_INQUIRY':
      return `Asked again via ${SOURCES[String(d.source)] ?? d.source}${d.campaign ? ` (${d.campaign})` : ''}`;
    case 'UPDATED':
      return (a.data as { acceptedAiSuggestion?: boolean } | null)?.acceptedAiSuggestion ? 'AI qualification accepted' : 'Details updated';
    case 'SLA_ESCALATED': {
      const raw = (a.data ?? {}) as { notified?: unknown };
      const who = Array.isArray(raw.notified) && raw.notified.length ? ` to ${raw.notified.join(', ')}` : '';
      if (d.step === 'OWNER_REMINDED') return `No first call yet: reminder sent${who}`;
      if (d.step === 'MANAGERS_ALERTED') return `Still no first call: alert sent${who}`;
      if (d.step === 'REASSIGNED') return `Still no first call: handed to ${d.reassignedTo}`;
      return 'Still no first call, and nobody else was available to take it';
    }
    case 'MERGED':
      return d.mergedIntoId
        ? `Merged into the lead for ${d.contactName}`
        : `Merged in the lead for ${d.contactName} (${d.phone}, from ${SOURCES[String(d.source)] ?? d.source}${d.campaign ? `, ${d.campaign}` : ''})`;
    case 'TASK_COMPLETED':
      return `Task done: ${d.title}`;
    case 'MESSAGE_RECEIVED':
      return `WhatsApp message received${d.number ? ` on ${d.number}` : ''}`;
    case 'MESSAGE_SENT':
      return 'WhatsApp reply sent';
    case 'AI_CALL':
      return `${d.direction === 'OUTBOUND' ? 'Outgoing' : 'Incoming'} call with the voice agent${d.durationSeconds ? `, ${Math.max(1, Math.round(Number(d.durationSeconds) / 60))} min` : ''}${d.outcome && d.outcome !== 'ANSWERED' ? ` (${label(String(d.outcome))})` : ''}${d.escalationRequested ? ': asked for a person' : ''}`;
    case 'SITE_VISIT_SCHEDULED':
      return `Site visit scheduled at ${d.project} for ${visitTime(d.scheduledAt)}${d.host ? `, hosted by ${d.host}` : ''}`;
    case 'SITE_VISIT_RESCHEDULED':
      return `Site visit at ${d.project} moved to ${visitTime(d.scheduledAt)}`;
    case 'SITE_VISIT_COMPLETED':
      return `Site visit at ${d.project} completed${d.interest ? `: ${INTEREST[d.interest as VisitInterest] ?? d.interest}` : ''}`;
    case 'SITE_VISIT_NO_SHOW':
      return `Did not come to the site visit at ${d.project}`;
    case 'SITE_VISIT_CANCELLED':
      return `Site visit at ${d.project} cancelled`;
    case 'BOOKING_REQUESTED':
      return `Booking ${d.number} requested: unit ${d.unit} at ${d.project}, waiting for approval`;
    case 'BOOKING_APPROVED':
      return `Booking ${d.number} approved: unit ${d.unit} at ${d.project} is booked`;
    case 'BOOKING_REJECTED':
      return `Booking ${d.number} rejected; unit ${d.unit} is free again`;
    case 'BOOKING_WITHDRAWN':
      return `Booking ${d.number} withdrawn; unit ${d.unit} is free again`;
    case 'BOOKING_CANCELLATION_REQUESTED':
      return `Cancellation of booking ${d.number} requested`;
    case 'BOOKING_CANCELLATION_REJECTED':
      return `Cancellation of booking ${d.number} turned down; the booking stands`;
    case 'BOOKING_CANCELLED':
      return `Booking ${d.number} cancelled; unit ${d.unit} is free again`;
    case 'ONBOARDING_STARTED':
      return `Onboarding started for booking ${d.number}: ${d.steps} steps`;
    case 'ONBOARDING_STEP_DONE':
      return `Onboarding step done: ${d.step}`;
    case 'ONBOARDING_COMPLETED':
      return 'Onboarding completed: every required step is done';
    case 'DOCUMENT_UPLOADED':
      return `Document uploaded: ${d.fileName}${d.step ? ` for "${d.step}"` : ''}`;
    case 'DOCUMENT_VERIFIED':
      return `Document verified: ${d.fileName}`;
    case 'DOCUMENT_REJECTED':
      return `Document rejected: ${d.fileName}`;
    case 'AGREEMENT_SENT':
      return `Agreement for sale sent to the customer for booking ${d.number}`;
    case 'AGREEMENT_SIGNED':
      return `Agreement signing recorded for booking ${d.number} (signed on ${d.signedOn}${d.registrationRef ? `, ${d.registrationRef}` : ''}), waiting for confirmation`;
    case 'AGREEMENT_CONFIRMED':
      return `Signed agreement confirmed for booking ${d.number}`;
    case 'AGREEMENT_RETURNED':
      return `Agreement signing sent back for booking ${d.number}`;
    case 'PAYMENT_PLAN_APPROVED':
      return `Payment plan approved for booking ${d.number}`;
    case 'PAYMENT_RECEIVED':
      return `Payment of ${formatMoney(String(d.amountMinor), String(d.currency))} confirmed for booking ${d.number} (${d.receipt})`;
    case 'PAYMENT_BOUNCED':
      return `Payment of ${formatMoney(String(d.amountMinor), String(d.currency))} for booking ${d.number} rejected`;
    case 'REFUND_APPROVED':
      return `Refund of ${formatMoney(String(d.amountMinor), String(d.currency))} approved for booking ${d.number}`;
    case 'PORTAL_ACCESS_GRANTED':
      return `Customer portal access given (${d.email})`;
    case 'PORTAL_ACCESS_REVOKED':
      return 'Customer portal access taken away';
    case 'PARTNER_REGISTERED':
      return d.status === 'PROTECTED'
        ? `Registered by channel partner ${d.partner}, protected until ${visitTime(d.protectedUntil)}`
        : `Channel partner ${d.partner} also registered this customer (not protected)`;
    case 'PARTNER_PROTECTION_RELEASED':
      return `Protection for channel partner ${d.partner} released early`;
    case 'TICKET_RAISED':
      return `Support ticket ${d.number} raised${(a.data as { byCustomer?: boolean } | null)?.byCustomer ? ' by the customer' : ''}: ${d.subject}`;
    case 'TICKET_RESOLVED':
      return `Support ticket ${d.number} resolved: ${d.subject}`;
    case 'TICKET_REOPENED':
      return `Support ticket ${d.number} reopened: ${d.subject}`;
    case 'TICKET_CLOSED':
      return `Support ticket ${d.number} closed: ${d.subject}`;
    case 'WORKFLOW':
      return `Workflow "${d.workflowName}"`;
    case 'REFUND_PAID':
      return `Refund of ${formatMoney(String(d.amountMinor), String(d.currency))} paid for booking ${d.number}`;
    default:
      return a.type;
  }
}

function StageMover({ lead, onDone }: { lead: LeadDetail; onDone: () => Promise<void> }) {
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = lead.allowedNext.find((s) => s.key === to);

  if (lead.allowedNext.length === 0) {
    return (
      <Card>
        <p className="text-sm text-slate-500">This lead is moved by the booking process from here, not by hand.</p>
      </Card>
    );
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${lead.id}/stage`, {
        method: 'POST',
        json: { stage: to, lostReason: (f.get('lostReason') as string) || undefined, note: (f.get('note') as string) || undefined },
      });
      setTo('');
      await onDone();
    } catch (err) {
      setError(errorText(err, 'Could not move the lead'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
        <div className="w-56">
          <Field label="Move to" htmlFor="move-to">
            <Select id="move-to" value={to} onChange={(e) => setTo(e.target.value)} required>
              <option value="" disabled>
                Choose a stage
              </option>
              {lead.allowedNext.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {target?.category === 'LOST' && (
          <div className="min-w-56 flex-1">
            <Field label="Reason" htmlFor="lostReason">
              <Input id="lostReason" name="lostReason" required minLength={3} maxLength={500} />
            </Field>
          </div>
        )}
        <div className="min-w-56 flex-1">
          <Field label="Note (optional)" htmlFor="move-note">
            <Input id="move-note" name="note" maxLength={2000} />
          </Field>
        </div>
        <Button type="submit" busy={busy} disabled={!to}>
          Move
        </Button>
        {target && target.requiredFields.filter((f) => f !== 'lostReason').length > 0 && (
          <p className="w-full text-xs text-slate-500">
            Needs:{' '}
            {target.requiredFields
              .filter((f) => f !== 'lostReason')
              .map((f) => FIELD_LABELS[f] ?? f)
              .join(', ')}
          </p>
        )}
        {error && (
          <div className="w-full">
            <Alert>{error}</Alert>
          </div>
        )}
      </form>
    </Card>
  );
}

function LogActivity({ leadId, onDone }: { leadId: string; onDone: () => Promise<void> }) {
  const [type, setType] = useState<'NOTE' | 'CALL_LOGGED'>('CALL_LOGGED');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const minutes = Number(f.get('minutes') || 0);
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${leadId}/activities`, {
        method: 'POST',
        json: {
          type,
          body: (f.get('body') as string) || undefined,
          outcome: type === 'CALL_LOGGED' ? f.get('outcome') : undefined,
          direction: type === 'CALL_LOGGED' ? f.get('direction') : undefined,
          durationSeconds: type === 'CALL_LOGGED' && minutes ? Math.round(minutes * 60) : undefined,
          nextFollowUpAt: localInputToIso((f.get('nextFollowUpAt') as string) || '') ?? undefined,
        },
      });
      form.reset();
      await onDone();
    } catch (err) {
      setError(errorText(err, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-3">
        <div role="radiogroup" aria-label="What to log" className="flex gap-2">
          {(['CALL_LOGGED', 'NOTE'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={type === t}
              onClick={() => setType(t)}
              className={`rounded-full px-3 py-1 text-sm ${type === t ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}
            >
              {t === 'NOTE' ? 'Note' : 'Call'}
            </button>
          ))}
        </div>
        {type === 'CALL_LOGGED' && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Outcome" htmlFor="outcome">
              <Select id="outcome" name="outcome" defaultValue="CONNECTED">
                {CALL_OUTCOMES.map((o) => (
                  <option key={o} value={o}>
                    {label(o)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Direction" htmlFor="direction">
              <Select id="direction" name="direction" defaultValue="OUTBOUND">
                <option value="OUTBOUND">Outgoing</option>
                <option value="INBOUND">Incoming</option>
              </Select>
            </Field>
            <Field label="Minutes" htmlFor="minutes">
              <Input id="minutes" name="minutes" type="number" min={0} max={1440} step="0.5" />
            </Field>
          </div>
        )}
        <Field label={type === 'NOTE' ? 'Note' : 'What was discussed'} htmlFor="body">
          <textarea
            id="body"
            name="body"
            rows={3}
            required={type === 'NOTE'}
            maxLength={4000}
            className="block w-full rounded-md border border-slate-300 p-2 text-sm"
          />
        </Field>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-60">
            <Field label="Next follow-up (optional)" htmlFor="log-follow">
              <Input id="log-follow" name="nextFollowUpAt" type="datetime-local" />
            </Field>
          </div>
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </div>
        {error && <Alert>{error}</Alert>}
      </form>
    </Card>
  );
}

function Details({ lead, editable, onDone }: { lead: LeadDetail; editable: boolean; onDone: () => Promise<void> }) {
  const projects = useProjects(editable);
  const [projectId, setProjectId] = useState(lead.project?.id ?? '');
  const unitTypes = useUnitTypes(projectId);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const time = useOrgTime();
  const rupees = (m: string | null) => (m ? (BigInt(m) / BigInt(100)).toString() : '');

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const money = (k: string) => {
      const v = ((f.get(k) as string) || '').trim();
      if (!v) return null;
      const m = toMinor(v);
      if (!m) throw new Error(`"${v}" is not a valid amount`);
      return m;
    };
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${lead.id}`, {
        method: 'PATCH',
        headers: { 'If-Match': String(lead.version) },
        json: {
          projectId: projectId || null,
          preferredUnitTypeId: (f.get('preferredUnitTypeId') as string) || null,
          budgetMinMinor: money('budgetMin'),
          budgetMaxMinor: money('budgetMax'),
          bedrooms: f.get('bedrooms') ? Number(f.get('bedrooms')) : null,
          requirements: (f.get('requirements') as string) || null,
          nextFollowUpAt: localInputToIso((f.get('nextFollowUpAt') as string) || ''),
          qualification: f.get('qualification'),
          score: f.get('score') ? Number(f.get('score')) : null,
        },
      });
      setEditing(false);
      await onDone();
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this lead. Reload the page and try again.'
          : errorText(err, err instanceof Error ? err.message : 'Could not save'),
      );
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <Card>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">Requirements</h2>
          {editable && (
            <Button variant="secondary" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-slate-400">Project</dt>
            <dd>{lead.project?.name ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">Unit type</dt>
            <dd>{lead.preferredUnitType?.name ?? 'Any'}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-xs text-slate-400">Budget</dt>
            <dd>{budgetText(lead.budgetMinMinor, lead.budgetMaxMinor)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">Qualification</dt>
            <dd>{label(lead.qualification)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">Score</dt>
            <dd>
              {lead.score ?? '—'}
              {lead.scoreOrigin === 'AI_SUGGESTED' && ' (AI suggested)'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">Next follow-up</dt>
            <dd>{time.dateTime(lead.nextFollowUpAt)}</dd>
          </div>
          {lead.responseSla && (
            <div>
              <dt className="text-xs text-slate-400">First call</dt>
              <dd>
                {lead.responseSla.respondedAt ? (
                  <>Made {time.dateTime(lead.responseSla.respondedAt)}</>
                ) : lead.responseSla.overdue ? (
                  <Badge tone="red">Overdue since {time.dateTime(lead.responseSla.dueAt)}</Badge>
                ) : (
                  <>Due by {time.dateTime(lead.responseSla.dueAt)}</>
                )}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-slate-400">Last conversation</dt>
            <dd>{time.dateTime(lead.lastInteractionAt)}</dd>
          </div>
          {lead.requirements && (
            <div className="col-span-2">
              <dt className="text-xs text-slate-400">Notes</dt>
              <dd className="whitespace-pre-wrap">{lead.requirements}</dd>
            </div>
          )}
          {lead.lostReason && (
            <div className="col-span-2">
              <dt className="text-xs text-slate-400">Lost because</dt>
              <dd>{lead.lostReason}</dd>
            </div>
          )}
        </dl>
      </Card>
    );
  }

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-3">
        <h2 className="font-semibold text-slate-900">Edit requirements</h2>
        <Field label="Project" htmlFor="d-project">
          <Select id="d-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Not decided</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Preferred unit type" htmlFor="d-type">
          <Select id="d-type" name="preferredUnitTypeId" defaultValue={lead.preferredUnitType?.id ?? ''} disabled={!projectId}>
            <option value="">Any</option>
            {unitTypes.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Budget from (₹)" htmlFor="d-min">
            <Input id="d-min" name="budgetMin" inputMode="decimal" defaultValue={rupees(lead.budgetMinMinor)} />
          </Field>
          <Field label="Up to (₹)" htmlFor="d-max">
            <Input id="d-max" name="budgetMax" inputMode="decimal" defaultValue={rupees(lead.budgetMaxMinor)} />
          </Field>
          <Field label="Bedrooms" htmlFor="d-bed">
            <Input id="d-bed" name="bedrooms" type="number" min={0} max={20} defaultValue={lead.bedrooms ?? ''} />
          </Field>
          <Field label="Score (0–100)" htmlFor="d-score">
            <Input id="d-score" name="score" type="number" min={0} max={100} defaultValue={lead.score ?? ''} />
          </Field>
        </div>
        <Field label="Qualification" htmlFor="d-qual">
          <Select id="d-qual" name="qualification" defaultValue={lead.qualification}>
            {['UNQUALIFIED', 'QUALIFIED', 'DISQUALIFIED'].map((q) => (
              <option key={q} value={q}>
                {label(q)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Next follow-up" htmlFor="d-follow">
          <Input id="d-follow" name="nextFollowUpAt" type="datetime-local" defaultValue={isoToLocalInput(lead.nextFollowUpAt)} />
        </Field>
        <Field label="Notes" htmlFor="d-req">
          <textarea
            id="d-req"
            name="requirements"
            rows={3}
            maxLength={4000}
            defaultValue={lead.requirements ?? ''}
            className="block w-full rounded-md border border-slate-300 p-2 text-sm"
          />
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" busy={busy}>
            Save
          </Button>
          <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Assign({ lead, onDone }: { lead: LeadDetail; onDone: () => Promise<void> }) {
  const [people, setPeople] = useState<{ id: string; fullName: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: { id: string; fullName: string }[] }>('/leads/assignees')
      .then((r) => setPeople(r.data))
      .catch(() => setPeople([]));
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${lead.id}/assign`, {
        method: 'POST',
        json: { ownerId: f.get('ownerId'), note: (f.get('note') as string) || undefined },
      });
      await onDone();
    } catch (err) {
      setError(errorText(err, 'Could not assign'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-3">
        <h2 className="font-semibold text-slate-900">Owner</h2>
        <Field label="Assigned to" htmlFor="a-owner">
          <Select
            key={`${people ? 'ready' : 'loading'}-${lead.owner?.id ?? 'none'}`}
            id="a-owner"
            name="ownerId"
            defaultValue={lead.owner?.id ?? ''}
            required
          >
            <option value="" disabled>
              {people ? 'Choose a person' : 'Loading…'}
            </option>
            {lead.owner && !people?.some((p) => p.id === lead.owner!.id) && <option value={lead.owner.id}>{lead.owner.fullName}</option>}
            {people?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.fullName}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Note for the new owner" htmlFor="a-note">
          <Input id="a-note" name="note" maxLength={500} />
        </Field>
        {error && <Alert>{error}</Alert>}
        <Button type="submit" variant="secondary" busy={busy}>
          Reassign
        </Button>
      </form>
    </Card>
  );
}

function ContactCard({ lead, editable, onDone }: { lead: LeadDetail; editable: boolean; onDone: () => Promise<void> }) {
  const c = lead.contact;
  const time = useOrgTime();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle(key: 'callOptIn' | 'whatsappOptIn' | 'smsOptIn' | 'emailOptIn' | 'dnd', value: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${lead.id}/contact`, { method: 'PATCH', json: { [key]: value } });
      await onDone();
    } catch (err) {
      setError(errorText(err, 'Could not update consent'));
    } finally {
      setBusy(false);
    }
  }

  const rows = [
    ['callOptIn', 'Calls', c.consent.call],
    ['whatsappOptIn', 'WhatsApp', c.consent.whatsapp],
    ['smsOptIn', 'SMS', c.consent.sms],
    ['emailOptIn', 'Email', c.consent.email],
    ['dnd', 'Do not disturb', c.consent.dnd],
  ] as const;

  return (
    <Card>
      <h2 className="mb-3 font-semibold text-slate-900">Contact and consent</h2>
      <dl className="mb-3 grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs text-slate-400">Phone</dt>
          <dd>{c.phone}</dd>
        </div>
        {c.altPhone && (
          <div>
            <dt className="text-xs text-slate-400">Other phone</dt>
            <dd>{c.altPhone}</dd>
          </div>
        )}
        <div>
          <dt className="text-xs text-slate-400">City</dt>
          <dd>{c.city ?? '—'}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-xs text-slate-400">Email</dt>
          <dd>{c.email ?? '—'}</dd>
        </div>
      </dl>
      <fieldset disabled={!editable || busy}>
        <legend className="mb-1 text-xs text-slate-400">The customer agreed to</legend>
        <ul className="space-y-1 text-sm">
          {rows.map(([key, text, value]) => (
            <li key={key}>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={value}
                  onChange={(e) => void toggle(key, e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                {text}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      {c.consent.at && (
        <p className="mt-2 text-xs text-slate-500">
          Recorded {time.dateTime(c.consent.at)}
          {c.consent.source && ` · ${c.consent.source}`}
        </p>
      )}
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}
