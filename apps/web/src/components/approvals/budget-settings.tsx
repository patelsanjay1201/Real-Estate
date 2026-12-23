'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { BudgetSettings } from '@/lib/budgets';

/** Budget alert thresholds, the safety buffer, auto-pause and the deadline for applying a lowered budget (ADR 0036). */
export function BudgetSettingsCard() {
  const id = useId();
  const [s, setS] = useState<BudgetSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setS((await api<{ data: BudgetSettings }>('/marketing/budget-settings')).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the budget settings');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!s) return;
    const f = new FormData(e.currentTarget);
    const thresholds = String(f.get('thresholds'))
      .split(',')
      .map((x) => Number(x.trim()))
      .filter((x) => x);
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await api<{ data: BudgetSettings }>('/marketing/budget-settings', {
        method: 'PUT',
        headers: { 'If-Match': String(s.version) },
        json: {
          thresholds,
          dailyOverPlanPercent: Number(f.get('daily')),
          safetyBufferPercent: Number(f.get('buffer')),
          autoPause: f.get('autoPause') === 'on',
          applyWithinMinutes: Number(f.get('apply')),
          notifyApprovers: f.get('notifyApprovers') === 'on',
          email: f.get('email') === 'on',
        },
      });
      setS(res.data);
      setSaved(true);
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.code === 'STALE_VERSION'
          ? 'Someone else changed these settings. Reload the page and try again.'
          : err instanceof ApiError
            ? err.message
            : 'Could not save',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="font-semibold text-slate-900">Budget alerts and safety</h2>
      <p className="mt-1 text-xs text-slate-500">
        Spend reported by the platforms arrives late, so no budget is a hard cap. These alerts and pauses keep spend close to what was approved.
      </p>
      {error && <Alert>{error}</Alert>}
      {saved && <Alert tone="success">Saved.</Alert>}
      {!s ? (
        !error && (
          <div className="flex justify-center p-4">
            <Spinner small />
          </div>
        )
      ) : (
        <form onSubmit={save} key={s.version} className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Budget alert settings">
          <Field label="Alert at (% of approved)" htmlFor={`${id}-t`} hint="Comma separated, up to 5">
            <Input id={`${id}-t`} name="thresholds" defaultValue={s.thresholds.join(', ')} required />
          </Field>
          <Field label="Day above plan by (%)" htmlFor={`${id}-d`}>
            <Input id={`${id}-d`} name="daily" type="number" min={1} max={1000} defaultValue={s.dailyOverPlanPercent} required />
          </Field>
          <Field label="Safety buffer (%)" htmlFor={`${id}-b`} hint="Alert this far before the approved total">
            <Input id={`${id}-b`} name="buffer" type="number" min={0} max={50} defaultValue={s.safetyBufferPercent} required />
          </Field>
          <Field label="Apply a lowered budget within (minutes)" htmlFor={`${id}-a`} hint="Or the campaign is paused">
            <Input id={`${id}-a`} name="apply" type="number" min={5} max={1440} defaultValue={s.applyWithinMinutes} required />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="autoPause" defaultChecked={s.autoPause} /> Pause the campaign at the safety buffer
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="notifyApprovers" defaultChecked={s.notifyApprovers} /> Tell the approver too
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="email" defaultChecked={s.email} /> Also send alerts by email
          </label>
          <div>
            <Button type="submit" busy={busy}>
              Save
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
