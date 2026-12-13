'use client';

import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { LeadDetail } from '@/lib/leads';
import { localInputToIso, useOrgTime } from '@/lib/time';
import { INTEREST, SiteVisit, statusTone, VISIT_STATUS, VisitInterest } from '@/lib/visits';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Site visits for one lead: book one, then reschedule, record how it went, mark a no-show or cancel. */
export function LeadVisits({ lead, open, onChanged }: { lead: LeadDetail; open: boolean; onChanged: () => Promise<void> }) {
  const { can, me } = useAuth();
  const manage = can('visit:manage');
  const [visits, setVisits] = useState<SiteVisit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ data: SiteVisit[] }>(`/leads/${lead.id}/site-visits`);
      setVisits(r.data);
      setError(null);
    } catch (e) {
      setError(message(e, 'Could not load site visits'));
    }
    // Refetch when the lead changes (stage, owner, merges).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead.id, lead.version]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const changed = async () => {
    setAdding(false);
    await load();
    await onChanged();
  };

  // Hosts: the lead's owner, or you.
  const hosts = [lead.owner, me ? { id: me.membershipId, fullName: `${me.user.fullName} (you)` } : null].filter(
    (h, i, all): h is { id: string; fullName: string } => !!h && all.findIndex((x) => x?.id === h.id) === i,
  );

  return (
    <Card>
      <section id="site-visits" aria-labelledby="visits-heading">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="visits-heading" className="font-semibold text-slate-900">
            Site visits
          </h2>
          {open && manage && (
            <Button variant="secondary" onClick={() => setAdding((v) => !v)}>
              {adding ? 'Close' : 'Schedule a visit'}
            </Button>
          )}
        </div>
        {adding && <ScheduleForm lead={lead} hosts={hosts} onDone={changed} />}
        {error && <Alert>{error}</Alert>}
        {!visits && !error ? (
          <Spinner />
        ) : visits && visits.length === 0 ? (
          <p className="text-sm text-slate-500">No site visits yet.</p>
        ) : (
          <ul className="space-y-3">
            {visits?.map((v) => (
              <VisitItem key={v.id} visit={v} hosts={hosts} manage={manage} onChanged={changed} />
            ))}
          </ul>
        )}
      </section>
    </Card>
  );
}

function ScheduleForm({
  lead,
  hosts,
  onDone,
}: {
  lead: LeadDetail;
  hosts: { id: string; fullName: string }[];
  onDone: () => Promise<void>;
}) {
  const projects = useProjects();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${lead.id}/site-visits`, {
        method: 'POST',
        json: {
          projectId: f.get('projectId'),
          scheduledAt: localInputToIso(String(f.get('scheduledAt'))),
          durationMinutes: Number(f.get('duration')),
          hostId: f.get('hostId') || undefined,
          notes: (f.get('notes') as string) || undefined,
        },
      });
      await onDone();
    } catch (err) {
      setError(message(err, 'Could not schedule the visit'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mb-4 space-y-3 rounded-md border border-slate-200 p-3">
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Project" htmlFor="sv-project">
          <Select id="sv-project" name="projectId" required defaultValue={lead.project?.id ?? ''}>
            <option value="" disabled>
              Choose a project
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Date and time" htmlFor="sv-when">
          <Input id="sv-when" name="scheduledAt" type="datetime-local" required />
        </Field>
        <Field label="Length" htmlFor="sv-duration">
          <Select id="sv-duration" name="duration" defaultValue="60">
            {[30, 45, 60, 90, 120, 180].map((m) => (
              <option key={m} value={m}>
                {m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Host" htmlFor="sv-host" hint="Who meets the customer: the lead's owner or you.">
          <Select id="sv-host" name="hostId" defaultValue={hosts[0]?.id ?? ''}>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.fullName}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Notes (optional)" htmlFor="sv-notes">
        <Input id="sv-notes" name="notes" maxLength={2000} placeholder="Who is coming, what to show" />
      </Field>
      <Button type="submit" busy={busy}>
        Schedule visit
      </Button>
    </form>
  );
}

type Mode = 'idle' | 'reschedule' | 'complete' | 'no-show' | 'cancel';

function VisitItem({
  visit,
  hosts,
  manage,
  onChanged,
}: {
  visit: SiteVisit;
  hosts: { id: string; fullName: string }[];
  manage: boolean;
  onChanged: () => Promise<void>;
}) {
  const time = useOrgTime();
  const [mode, setMode] = useState<Mode>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scheduled = visit.status === 'SCHEDULED';

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => ((f.get(k) as string) || '').trim() || undefined;
    const when = (k: string) => localInputToIso(String(f.get(k) ?? '')) ?? undefined;
    const body =
      mode === 'reschedule'
        ? { scheduledAt: when('scheduledAt'), hostId: text('hostId'), reason: text('reason') }
        : mode === 'complete'
          ? {
              interest: f.get('interest') as VisitInterest,
              feedback: text('feedback'),
              nextStep: text('nextStep'),
              followUpAt: when('followUpAt'),
            }
          : mode === 'no-show'
            ? { note: text('note'), followUpAt: when('followUpAt') }
            : { reason: text('reason') };
    setBusy(true);
    setError(null);
    try {
      await api(`/site-visits/${visit.id}/${mode}`, { method: 'POST', json: body, headers: { 'If-Match': String(visit.version) } });
      setMode('idle');
      await onChanged();
    } catch (err) {
      setError(message(err, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-md border border-slate-200 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-sm font-medium text-slate-900">
            {visit.project.name} · {time.dateTime(visit.scheduledAt)}
          </div>
          <div className="text-xs text-slate-500">
            Host {visit.host.fullName} · {visit.durationMinutes} min
            {visit.rescheduleCount > 0 && ` · rescheduled ${visit.rescheduleCount === 1 ? 'once' : `${visit.rescheduleCount} times`}`}
          </div>
        </div>
        <Badge tone={statusTone(visit.status)}>{VISIT_STATUS[visit.status]}</Badge>
      </div>
      {visit.notes && <p className="mt-1 text-sm text-slate-600">{visit.notes}</p>}
      {visit.status === 'COMPLETED' && (
        <dl className="mt-2 space-y-1 text-sm">
          <div>
            <dt className="inline text-slate-500">Interest: </dt>
            <dd className="inline text-slate-900">{visit.interest ? INTEREST[visit.interest] : '—'}</dd>
          </div>
          <div>
            <dt className="inline text-slate-500">Feedback: </dt>
            <dd className="inline whitespace-pre-wrap text-slate-900">{visit.feedback}</dd>
          </div>
          {visit.nextStep && (
            <div>
              <dt className="inline text-slate-500">Next step: </dt>
              <dd className="inline text-slate-900">{visit.nextStep}</dd>
            </div>
          )}
        </dl>
      )}
      {visit.closeReason && visit.status !== 'COMPLETED' && <p className="mt-1 text-sm text-slate-600">{visit.closeReason}</p>}

      {scheduled && manage && mode === 'idle' && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setMode('complete')}>
            Record outcome
          </Button>
          <Button variant="secondary" onClick={() => setMode('no-show')}>
            Did not come
          </Button>
          <Button variant="secondary" onClick={() => setMode('reschedule')}>
            Reschedule
          </Button>
          <Button variant="secondary" onClick={() => setMode('cancel')}>
            Cancel visit
          </Button>
        </div>
      )}

      {mode !== 'idle' && (
        <form onSubmit={submit} className="mt-3 space-y-3 border-t border-slate-100 pt-3">
          {error && <Alert>{error}</Alert>}
          {mode === 'reschedule' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="New date and time" htmlFor={`rs-when-${visit.id}`}>
                <Input id={`rs-when-${visit.id}`} name="scheduledAt" type="datetime-local" required />
              </Field>
              <Field label="Host" htmlFor={`rs-host-${visit.id}`}>
                <Select id={`rs-host-${visit.id}`} name="hostId" defaultValue={visit.host.id}>
                  {[visit.host, ...hosts.filter((h) => h.id !== visit.host.id)].map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.fullName}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="sm:col-span-2">
                <Field label="Why it moved" htmlFor={`rs-reason-${visit.id}`}>
                  <Input id={`rs-reason-${visit.id}`} name="reason" required maxLength={500} />
                </Field>
              </div>
            </div>
          )}
          {mode === 'complete' && (
            <>
              <fieldset>
                <legend className="mb-1 text-sm font-medium text-slate-700">How interested were they?</legend>
                <div className="flex flex-wrap gap-3">
                  {(Object.keys(INTEREST) as VisitInterest[]).map((k) => (
                    <label key={k} className="flex items-center gap-1.5 text-sm text-slate-700">
                      <input type="radio" name="interest" value={k} required className="h-4 w-4" /> {INTEREST[k]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field label="Feedback" htmlFor={`cv-fb-${visit.id}`}>
                <textarea
                  id={`cv-fb-${visit.id}`}
                  name="feedback"
                  required
                  maxLength={2000}
                  rows={3}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  placeholder="What they liked, concerns, family members who came"
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Next step (optional)" htmlFor={`cv-next-${visit.id}`}>
                  <Input id={`cv-next-${visit.id}`} name="nextStep" maxLength={500} />
                </Field>
                <Field label="Follow up on (optional)" htmlFor={`cv-fu-${visit.id}`}>
                  <Input id={`cv-fu-${visit.id}`} name="followUpAt" type="datetime-local" />
                </Field>
              </div>
            </>
          )}
          {mode === 'no-show' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Note (optional)" htmlFor={`ns-note-${visit.id}`}>
                <Input id={`ns-note-${visit.id}`} name="note" maxLength={500} />
              </Field>
              <Field label="Call them on (optional)" htmlFor={`ns-fu-${visit.id}`}>
                <Input id={`ns-fu-${visit.id}`} name="followUpAt" type="datetime-local" />
              </Field>
            </div>
          )}
          {mode === 'cancel' && (
            <Field label="Why is it cancelled?" htmlFor={`cx-reason-${visit.id}`}>
              <Input id={`cx-reason-${visit.id}`} name="reason" required maxLength={500} />
            </Field>
          )}
          <div className="flex gap-2">
            <Button type="submit" busy={busy}>
              {mode === 'reschedule'
                ? 'Save new time'
                : mode === 'complete'
                  ? 'Save outcome'
                  : mode === 'no-show'
                    ? 'Mark as not come'
                    : 'Cancel visit'}
            </Button>
            <Button variant="secondary" type="button" onClick={() => setMode('idle')}>
              Back
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}
