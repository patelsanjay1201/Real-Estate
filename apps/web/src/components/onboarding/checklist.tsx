'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Field, Input, Spinner } from '@/components/ui';
import { UploadForm } from '@/components/documents/lead-documents';
import { api, ApiError, downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { DOC_STATUS, StorageStatus } from '@/lib/documents';
import { Onboarding, ONBOARDING_STATUS, onboardingTone, OnboardingStep, STEP_REQUIREMENT_HINT } from '@/lib/onboarding';
import { useOrgTime } from '@/lib/time';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** The onboarding checklist of one confirmed booking, loaded on demand. */
export function BookingOnboarding({ bookingId }: { bookingId: string }) {
  const [data, setData] = useState<Onboarding | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData((await api<{ data: Onboarding | null }>(`/bookings/${bookingId}/onboarding`)).data);
      setError(null);
    } catch (e) {
      setError(message(e, 'Could not load onboarding'));
    }
  }, [bookingId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  if (error) return <Alert>{error}</Alert>;
  if (data === undefined) return <Spinner small />;
  if (data === null) return null;
  return <OnboardingChecklist checklist={data} onChanged={setData} />;
}

export function OnboardingChecklist({ checklist: c, onChanged }: { checklist: Onboarding; onChanged: (c: Onboarding) => void }) {
  const { can } = useAuth();
  const uploads = can('document:upload') && c.status !== 'CANCELLED';
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  useEffect(() => {
    if (!uploads) return;
    api<{ data: StorageStatus }>('/documents/storage')
      .then((r) => setStorage(r.data))
      .catch(() => setStorage(null));
  }, [uploads]);
  const reload = async () => onChanged((await api<{ data: Onboarding }>(`/onboarding/${c.id}`)).data);
  return (
    <section aria-label={`Onboarding for ${c.booking.number}`} className="mt-3 rounded-md bg-slate-50 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">
          Onboarding · {c.progress.requiredDone} of {c.progress.required} required steps done
        </h3>
        <Badge tone={onboardingTone(c)}>
          {c.status === 'IN_PROGRESS' && c.progress.overdue ? `${c.progress.overdue} overdue` : ONBOARDING_STATUS[c.status]}
        </Badge>
      </div>
      <ol className="space-y-2">
        {c.steps.map((s) => (
          <StepRow
            key={s.id}
            checklist={c}
            step={s}
            onChanged={onChanged}
            storage={uploads && storage?.connected ? storage : null}
            reload={reload}
          />
        ))}
      </ol>
    </section>
  );
}

type Mode = 'idle' | 'done' | 'skip' | 'reopen' | 'attach';

function StepRow({
  checklist,
  step: s,
  onChanged,
  storage,
  reload,
}: {
  checklist: Onboarding;
  step: OnboardingStep;
  onChanged: (c: Onboarding) => void;
  storage: StorageStatus | null;
  reload: () => Promise<void>;
}) {
  const { can } = useAuth();
  const time = useOrgTime();
  const [mode, setMode] = useState<Mode>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Fixed when the row first renders; enough for a due-date warning.
  const [now] = useState(() => Date.now());
  const manage = can('onboarding:manage') && checklist.status !== 'CANCELLED';
  const overdue = s.status === 'PENDING' && checklist.status === 'IN_PROGRESS' && new Date(s.dueAt).getTime() < now;

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get('text') ?? '').trim();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: Onboarding }>(`/onboarding/${checklist.id}/steps/${s.id}/${mode}`, {
        method: 'POST',
        json: mode === 'done' ? { note: text || undefined } : { reason: text },
        headers: { 'If-Match': String(s.version) },
      });
      setMode('idle');
      onChanged(r.data);
    } catch (err) {
      setError(message(err, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  const mark = s.status === 'DONE' ? '✓' : s.status === 'SKIPPED' ? '–' : '○';
  return (
    <li className="rounded border border-slate-200 bg-white p-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm text-slate-900">
            <span aria-hidden className={`mr-2 ${s.status === 'DONE' ? 'text-green-700' : 'text-slate-400'}`}>
              {mark}
            </span>
            <span className={s.status === 'SKIPPED' ? 'line-through' : ''}>{s.name}</span>
            {!s.required && <span className="ml-2 text-xs text-slate-500">optional</span>}
            <span className="sr-only">, {s.status === 'DONE' ? 'done' : s.status === 'SKIPPED' ? 'skipped' : 'to do'}</span>
          </div>
          {s.description && <div className="text-xs text-slate-500">{s.description}</div>}
          {s.status === 'PENDING' && STEP_REQUIREMENT_HINT[s.requirement] && (
            <div className="text-xs text-amber-800">{STEP_REQUIREMENT_HINT[s.requirement]}</div>
          )}
          <div className={`text-xs ${overdue ? 'font-medium text-red-700' : 'text-slate-500'}`}>
            {s.status === 'PENDING'
              ? `${overdue ? 'Overdue: was due' : 'Due'} ${time.date(s.dueAt)}`
              : `${s.status === 'DONE' ? 'Done' : 'Skipped'} by ${s.doneBy?.fullName ?? 'someone'} on ${time.dateTime(s.doneAt!)}`}
            {s.note && ` · ${s.note}`}
          </div>
          {s.documents.length > 0 && (
            <ul className="mt-1 flex flex-wrap gap-2">
              {s.documents.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-200"
                    onClick={() =>
                      void downloadFile(`/documents/${d.id}/content`, d.fileName).catch((e) => setError(message(e, 'Could not download')))
                    }
                  >
                    📎 {d.fileName} · {DOC_STATUS[d.status]}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {manage && mode === 'idle' && (
          <div className="flex gap-1">
            {storage && (
              <Button variant="secondary" onClick={() => setMode('attach')}>
                Attach file
              </Button>
            )}
            {s.status === 'PENDING' ? (
              <>
                <Button variant="secondary" onClick={() => setMode('done')}>
                  Mark done
                </Button>
                {!s.required && (
                  <Button variant="secondary" onClick={() => setMode('skip')}>
                    Skip
                  </Button>
                )}
              </>
            ) : (
              <Button variant="secondary" onClick={() => setMode('reopen')}>
                Reopen
              </Button>
            )}
          </div>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {mode === 'attach' && storage && (
        <div className="mt-2">
          <UploadForm
            leadId={checklist.lead.id}
            maxMegabytes={storage.maxMegabytes}
            stepId={s.id}
            onDone={async () => {
              setMode('idle');
              await reload();
            }}
          />
          <Button variant="secondary" onClick={() => setMode('idle')}>
            Back
          </Button>
        </div>
      )}
      {mode !== 'idle' && mode !== 'attach' && (
        <form onSubmit={submit} className="mt-2 flex flex-wrap items-end gap-2">
          <div className="min-w-64 flex-1">
            <Field
              label={mode === 'done' ? 'Note (optional)' : mode === 'skip' ? 'Why is it not needed?' : 'Why reopen it?'}
              htmlFor={`ob-${s.id}`}
            >
              <Input
                id={`ob-${s.id}`}
                name="text"
                required={mode !== 'done'}
                minLength={mode === 'done' ? undefined : 3}
                maxLength={500}
                autoFocus
              />
            </Field>
          </div>
          <Button type="submit" disabled={busy}>
            {mode === 'done' ? 'Mark done' : mode === 'skip' ? 'Skip step' : 'Reopen step'}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setMode('idle')}>
            Back
          </Button>
        </form>
      )}
    </li>
  );
}
