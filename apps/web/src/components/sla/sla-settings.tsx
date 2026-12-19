'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface ResponseSla {
  responseMinutes: number;
  escalateMinutes: number;
  autoReassign: boolean;
  workdayStartMinute: number;
  workdayEndMinute: number;
}

const toTime = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromTime = (v: string, end = false) => {
  const [h, m] = v.split(':').map(Number);
  const total = h * 60 + m;
  return end && total === 0 ? 1440 : total;
};

/** First-response deadline and escalation settings for the organization. */
export function SlaSettings() {
  const { can } = useAuth();
  const editable = can('org:update');
  const [saved, setSaved] = useState<ResponseSla | null>(null);
  const [form, setForm] = useState<ResponseSla | null>(null);
  const [timezone, setTimezone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    api<{ data: { timezone: string; responseSla: ResponseSla } }>('/organization')
      .then((r) => {
        setSaved(r.data.responseSla);
        setForm(r.data.responseSla);
        setTimezone(r.data.timezone);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the response time settings'));
  }, []);

  /** F-21: email yourself what escalation looks like, without waiting for a real deadline. */
  async function sendTest() {
    setTesting(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: { sentTo: string; delivered: boolean; managers: string[] } }>('/sla/test-escalation', { method: 'POST' });
      setNotice(
        r.data.delivered
          ? `Test email sent to ${r.data.sentTo}. It shows the owner reminder and that ${r.data.managers.length ? r.data.managers.join(', ') : 'nobody'} would be alerted next. No lead changed.`
          : 'Email is not connected on this server, so the test was not delivered. No lead changed.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the test');
    } finally {
      setTesting(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: { responseSla: ResponseSla } }>('/organization', {
        method: 'PATCH',
        json: {
          slaResponseMinutes: form.responseMinutes,
          slaEscalateMinutes: form.escalateMinutes,
          slaAutoReassign: form.autoReassign,
          workdayStartMinute: form.workdayStartMinute,
          workdayEndMinute: form.workdayEndMinute,
        },
      });
      setSaved(r.data.responseSla);
      setForm(r.data.responseSla);
      setNotice('Saved. New deadlines use these settings; leads already waiting keep theirs.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  if (error && !form) return <Alert>{error}</Alert>;
  if (!form || !saved) return <Spinner />;
  const set = (patch: Partial<ResponseSla>) => setForm({ ...form, ...patch });
  const off = form.responseMinutes === 0;

  return (
    <Card className="mb-6">
      <form onSubmit={save} className="space-y-4">
        <div>
          <h2 className="font-medium text-slate-900">Response time</h2>
          <p className="text-sm text-slate-500">
            Leads from your lead sources must get a first call within this time. If nobody calls, the owner is reminded, then their team manager (or
            your sales leaders) is alerted. The clock only runs during working hours ({timezone}). Logging any call or moving the lead to another stage
            counts as a response.
          </p>
        </div>
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        <fieldset disabled={!editable} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="First call within (minutes)" htmlFor="sla-response" hint="0 switches response deadlines off.">
            <Input id="sla-response" type="number" min={0} max={10080} value={form.responseMinutes} onChange={(e) => set({ responseMinutes: Number(e.target.value) })} />
          </Field>
          <Field label="Next step after (minutes)" htmlFor="sla-escalate" hint="Time between the reminder, the manager alert and any hand-over.">
            <Input id="sla-escalate" type="number" min={5} max={10080} disabled={off} value={form.escalateMinutes} onChange={(e) => set({ escalateMinutes: Number(e.target.value) })} />
          </Field>
          <Field label="Working day starts" htmlFor="sla-start">
            <Input id="sla-start" type="time" value={toTime(form.workdayStartMinute)} onChange={(e) => set({ workdayStartMinute: fromTime(e.target.value) })} />
          </Field>
          <Field label="Working day ends" htmlFor="sla-end">
            <Input id="sla-end" type="time" value={toTime(form.workdayEndMinute)} onChange={(e) => set({ workdayEndMinute: fromTime(e.target.value, true) })} />
          </Field>
        </fieldset>
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            disabled={!editable || off}
            checked={form.autoReassign}
            onChange={(e) => set({ autoReassign: e.target.checked })}
            className="mt-0.5 h-4 w-4 rounded border-slate-300"
          />
          <span>
            As a last step, hand the lead to someone else using the assignment rules below
            <span className="block text-slate-500">Off by default. The person who missed it is skipped, and the new owner gets a fresh deadline.</span>
          </span>
        </label>
        {editable ? (
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={busy} disabled={JSON.stringify(form) === JSON.stringify(saved)}>
              Save response time
            </Button>
            <Button type="button" variant="secondary" busy={testing} disabled={saved.responseMinutes === 0} onClick={() => void sendTest()}>
              Email me a test escalation
            </Button>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Only people who can change organization settings can edit these.</p>
        )}
      </form>
    </Card>
  );
}
