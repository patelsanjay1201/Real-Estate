'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface FollowUps {
  whatsappReplyMinutes: number;
  afterAgentCallMinutes: number;
}

/** Automatic follow-up tasks after a WhatsApp message or an AI voice agent call. */
export function FollowUpSettings() {
  const { can } = useAuth();
  const editable = can('org:update');
  const [saved, setSaved] = useState<FollowUps | null>(null);
  const [form, setForm] = useState<FollowUps | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: { followUps: FollowUps } }>('/organization')
      .then((r) => {
        setSaved(r.data.followUps);
        setForm(r.data.followUps);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the follow-up settings'));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: { followUps: FollowUps } }>('/organization', {
        method: 'PATCH',
        json: { followUpReplyMinutes: form.whatsappReplyMinutes, followUpCallMinutes: form.afterAgentCallMinutes },
      });
      setSaved(r.data.followUps);
      setForm(r.data.followUps);
      setNotice('Saved. New tasks use these settings; tasks already made keep their due time.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  if (error && !form) return <Alert>{error}</Alert>;
  if (!form || !saved) return <Spinner />;
  const set = (patch: Partial<FollowUps>) => setForm({ ...form, ...patch });

  return (
    <Card className="mb-6">
      <form onSubmit={save} className="space-y-4">
        <div>
          <h2 className="font-medium text-slate-900">Automatic follow-ups</h2>
          <p className="text-sm text-slate-500">
            The lead&apos;s owner gets a task when a customer writes on WhatsApp, and after the AI voice agent finishes an answered call.
            Times count working minutes only. A lead gets one open task of each kind; a WhatsApp reply sent from the app completes its task.
            Leads without an active owner, and brand-new leads (which already get a first-call task), are left out.
          </p>
        </div>
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        <fieldset disabled={!editable} className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Reply to a WhatsApp message within (minutes)"
            htmlFor="fu-reply"
            hint="Never later than WhatsApp's 24-hour reply window. 0 switches this off."
          >
            <Input
              id="fu-reply"
              type="number"
              min={0}
              max={10080}
              value={form.whatsappReplyMinutes}
              onChange={(e) => set({ whatsappReplyMinutes: Number(e.target.value) })}
            />
          </Field>
          <Field
            label="Call back after a voice agent call (minutes)"
            htmlFor="fu-call"
            hint="Skipped when the caller asked for a person (they get an urgent call-back). 0 switches this off."
          >
            <Input
              id="fu-call"
              type="number"
              min={0}
              max={10080}
              value={form.afterAgentCallMinutes}
              onChange={(e) => set({ afterAgentCallMinutes: Number(e.target.value) })}
            />
          </Field>
        </fieldset>
        {editable ? (
          <Button type="submit" busy={busy} disabled={JSON.stringify(form) === JSON.stringify(saved)}>
            Save follow-ups
          </Button>
        ) : (
          <p className="text-xs text-slate-500">Only people who can change organization settings can edit these.</p>
        )}
      </form>
    </Card>
  );
}
