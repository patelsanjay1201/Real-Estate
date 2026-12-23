'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  amountToMinor,
  Budget,
  BUDGET_STATUS_LABEL,
  BudgetSummary,
  budgetTone,
  PACE_LABEL,
  ROLE_LABEL,
  SpendRow,
} from '@/lib/budgets';
import { Campaign } from '@/lib/campaigns';
import { formatMoney } from '@/lib/money';
import { useOrgTime } from '@/lib/time';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * A campaign's budget (ADR 0036): the version in force with spend and pacing, the versions asked for and
 * decided, the form to ask for a budget or a change, daily spend entry and the alerts raised. Amounts
 * exclude GST; spend is typed in by hand because Meta and Google are not connected yet.
 */
export function BudgetCard({ campaign, onCampaignChange }: { campaign: Campaign; onCampaignChange: () => void }) {
  const { can } = useAuth();
  const [summary, setSummary] = useState<BudgetSummary | null>(null);
  const [versions, setVersions] = useState<Budget[] | null>(null);
  const [spend, setSpend] = useState<SpendRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, v, sp] = await Promise.all([
        api<{ data: BudgetSummary }>(`/campaigns/${campaign.id}/budget-summary`),
        api<{ data: Budget[] }>(`/campaigns/${campaign.id}/budgets`),
        api<{ data: SpendRow[] }>(`/campaigns/${campaign.id}/spend`),
      ]);
      setSummary(s.data);
      setVersions(v.data);
      setSpend(sp.data);
      setError(null);
    } catch (e) {
      setError(message(e, 'Could not load the budget'));
    }
  }, [campaign.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const changed = async () => {
    await load();
    onCampaignChange();
  };

  const mayAsk = can('budget:request') || can('budget:change');
  const closed = campaign.status === 'ARCHIVED' || campaign.status === 'COMPLETED';

  return (
    <Card id="budget">
      <h2 className="font-semibold text-slate-900">Budget and spend</h2>
      <p className="mt-1 text-xs text-slate-500">
        Amounts exclude GST. Spend is entered by hand: Meta and Google are not connected yet, so change budgets and pause ads in Ads Manager
        too.
      </p>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {!summary || !versions || !spend ? (
        !error && (
          <div className="flex justify-center p-4">
            <Spinner small />
          </div>
        )
      ) : (
        <div className="mt-4 space-y-6">
          <Current summary={summary} versions={versions} onChange={changed} />
          {mayAsk && !closed && !summary.waiting && <RequestForm campaign={campaign} summary={summary} onDone={changed} />}
          {summary.waiting && (
            <Alert tone="info">
              Version {summary.waiting.number} ({formatMoney(summary.waiting.requestedTotalMinor, summary.waiting.currency)}) is waiting for
              approval. A new request can be made once it is decided or withdrawn.
            </Alert>
          )}
          <Versions versions={versions} onChange={changed} />
          <Spend campaign={campaign} summary={summary} rows={spend} onDone={changed} />
          <Alerts summary={summary} />
        </div>
      )}
    </Card>
  );
}

function Current({ summary, versions, onChange }: { summary: BudgetSummary; versions: Budget[]; onChange: () => Promise<void> }) {
  const { dateTime } = useOrgTime();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = summary.current;
  if (!c) return <p className="text-sm text-slate-600">No approved budget yet. A paid campaign cannot start until it has one.</p>;
  const p = summary.pacing;
  const inForce = versions.find((v) => v.id === c.id);
  const pct = Math.min(100, p?.percentUsed ?? 0);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await api(`/budgets/${c!.id}/applied`, { method: 'POST' });
      await onChange();
    } catch (e) {
      setError(message(e, 'Could not confirm'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Budget in force">
      {summary.reductionDue && (
        <div className="mb-3">
          <Alert tone={summary.reductionDue.overdue ? 'error' : 'warning'}>
            <p>
              The budget was lowered. Change it in Ads Manager and confirm here by {dateTime(summary.reductionDue.applyDueAt)}
              {summary.reductionDue.overdue ? '. The deadline has passed, so the campaign was paused here.' : ', or the campaign will be paused.'}
            </p>
            {inForce?.allowed.confirmApplied && (
              <Button className="mt-2" variant="secondary" busy={busy} onClick={() => void confirm()}>
                Done in Ads Manager
              </Button>
            )}
          </Alert>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <Item label="Approved total">{formatMoney(c.approvedTotalMinor, c.currency)}</Item>
        <Item label={c.type === 'DAILY' ? 'Approved per day' : 'Type'}>
          {c.type === 'DAILY' ? formatMoney(c.approvedDailyMinor, c.currency) : 'Lifetime'}
        </Item>
        <Item label="Dates">
          {c.startDate} to {c.endDate}
        </Item>
        <Item label="Version">{c.number}</Item>
        <Item label="Spent">{p ? formatMoney(p.spentMinor, c.currency) : '—'}</Item>
        <Item label="Remaining">{p ? formatMoney(p.remainingMinor, c.currency) : '—'}</Item>
        <Item label="Plan to yesterday">{p ? formatMoney(p.expectedToDateMinor, c.currency) : '—'}</Item>
        <Item label="Pace">{p ? PACE_LABEL[p.pace] : '—'}</Item>
      </dl>
      {p && (
        <div className="mt-3">
          <div
            role="progressbar"
            aria-label="Share of the approved budget spent"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
            className="h-2 w-full overflow-hidden rounded bg-slate-100"
          >
            <div className={`h-2 ${p.percentUsed >= 100 ? 'bg-red-600' : p.percentUsed >= 80 ? 'bg-amber-500' : 'bg-emerald-600'}`} style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1 text-xs text-slate-600">{p.percentUsed}% of the approved budget spent.</p>
          {p.missingDays.length > 0 && (
            <p className="mt-1 text-xs text-amber-700">
              No spend entered for {p.missingDays.length} day{p.missingDays.length === 1 ? '' : 's'} ({p.missingDays.slice(0, 5).join(', ')}
              {p.missingDays.length > 5 ? ', …' : ''}). Missing days are shown as missing, never estimated.
            </p>
          )}
          {summary.otherCurrencyDays > 0 && (
            <p className="mt-1 text-xs text-amber-700">
              {summary.otherCurrencyDays} day{summary.otherCurrencyDays === 1 ? ' has' : 's have'} spend in another currency, which is not counted
              against this budget.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function RequestForm({ campaign, summary, onDone }: { campaign: Campaign; summary: BudgetSummary; onDone: () => Promise<void> }) {
  const id = useId();
  const c = summary.current;
  const [type, setType] = useState<'DAILY' | 'LIFETIME'>(c?.type ?? 'DAILY');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const amount = amountToMinor(String(f.get('amount')));
    if (!amount || amount === '0') {
      setError('Enter an amount like 5000 or 5,000.50');
      return;
    }
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await api<{ data: Budget }>(`/campaigns/${campaign.id}/budgets`, {
        method: 'POST',
        json: {
          type,
          currency: String(f.get('currency')),
          ...(type === 'DAILY' ? { dailyMinor: amount } : { lifetimeMinor: amount }),
          startDate: f.get('startDate'),
          endDate: f.get('endDate'),
          note: String(f.get('note')).trim() || undefined,
        },
      });
      setDone(
        res.data.kind === 'REDUCTION'
          ? 'The lower budget applies now. Change it in Ads Manager, then confirm it above.'
          : `Sent for approval: ${formatMoney(res.data.requestedTotalMinor, res.data.currency)} in total.`,
      );
      form.reset();
      await onDone();
    } catch (err) {
      setError(message(err, 'Could not send the request'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label={c ? 'Change the budget' : 'Ask for a budget'} className="rounded-md border border-slate-200 p-3">
      <h3 className="text-sm font-semibold text-slate-900">{c ? 'Change the budget' : 'Ask for a budget'}</h3>
      <p className="mt-1 text-xs text-slate-500">
        More money or a later end date needs someone else&apos;s approval within their role&apos;s limit. A lower amount or an earlier end
        applies at once{c ? '' : ' once a budget is in force'}. A daily budget counts as the daily amount times the days for approval.
      </p>
      {error && <Alert>{error}</Alert>}
      {done && <Alert tone="success">{done}</Alert>}
      <div className="mt-3 grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Field label="Type" htmlFor={`${id}-type`}>
          <Select id={`${id}-type`} value={type} onChange={(e) => setType(e.target.value as 'DAILY' | 'LIFETIME')}>
            <option value="DAILY">Daily</option>
            <option value="LIFETIME">Lifetime</option>
          </Select>
        </Field>
        <Field label={type === 'DAILY' ? 'Amount per day' : 'Total amount'} htmlFor={`${id}-amount`}>
          <Input id={`${id}-amount`} name="amount" required inputMode="decimal" />
        </Field>
        <Field label="Currency" htmlFor={`${id}-currency`} hint="The ad account's">
          <Input id={`${id}-currency`} name="currency" required defaultValue={c?.currency ?? 'INR'} pattern="[A-Z]{3}" maxLength={3} />
        </Field>
        <Field label="Start" htmlFor={`${id}-start`}>
          <Input id={`${id}-start`} name="startDate" type="date" required defaultValue={c?.startDate ?? campaign.startDate ?? summary.today} />
        </Field>
        <Field label="End" htmlFor={`${id}-end`}>
          <Input id={`${id}-end`} name="endDate" type="date" required defaultValue={c?.endDate ?? campaign.endDate ?? ''} />
        </Field>
        <Field label="Note (optional)" htmlFor={`${id}-note`}>
          <Input id={`${id}-note`} name="note" maxLength={1000} />
        </Field>
      </div>
      <Button type="submit" className="mt-3" busy={busy}>
        {c ? 'Save change' : 'Ask for approval'}
      </Button>
    </form>
  );
}

function Versions({ versions, onChange }: { versions: Budget[]; onChange: () => Promise<void> }) {
  if (!versions.length) return null;
  return (
    <section aria-label="Budget versions">
      <h3 className="text-sm font-semibold text-slate-900">Versions</h3>
      <ul className="mt-2 divide-y divide-slate-100">
        {versions.map((v) => (
          <Version key={v.id} v={v} onChange={onChange} />
        ))}
      </ul>
    </section>
  );
}

function Version({ v, onChange }: { v: Budget; onChange: () => Promise<void> }) {
  const id = useId();
  const { dateTime } = useOrgTime();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lower, setLower] = useState('');
  const [note, setNote] = useState('');

  async function act(label: string, path: string, json?: Record<string, unknown>) {
    setBusy(label);
    setError(null);
    try {
      await api(`/budgets/${v.id}/${path}`, { method: 'POST', json: json ?? {}, headers: { 'If-Match': String(v.version) } });
      await onChange();
    } catch (e) {
      setError(
        e instanceof ApiError && e.problem.code === 'STALE_VERSION' ? 'Someone else changed this request. Reload and try again.' : message(e, 'Could not save'),
      );
    } finally {
      setBusy(null);
    }
  }

  function approve() {
    const json: Record<string, unknown> = { note: note.trim() || undefined };
    if (lower.trim()) {
      const minor = amountToMinor(lower);
      if (!minor || minor === '0') return setError('Enter the lower amount like 4000');
      json[v.type === 'DAILY' ? 'approvedDailyMinor' : 'approvedTotalMinor'] = minor;
    }
    void act('approve', 'approve', json);
  }

  const money = (m: string | null) => formatMoney(m, v.currency);
  return (
    <li className="py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Version {v.number}</span>
        <Badge tone={budgetTone(v.status)}>{BUDGET_STATUS_LABEL[v.status]}</Badge>
        {v.kind === 'REDUCTION' && <Badge>Lowered</Badge>}
        <span className="text-slate-600">
          {v.type === 'DAILY' ? `${money(v.requestedDailyMinor)} a day, ` : 'Lifetime, '}
          {v.startDate} to {v.endDate}
        </span>
      </div>
      <p className="mt-1 text-slate-700">
        Asked: {money(v.requestedTotalMinor)} total
        {v.approvedTotalMinor && (
          <>
            {' '}
            · Approved: {money(v.approvedTotalMinor)}
            {v.type === 'DAILY' && ` (${money(v.approvedDailyMinor)} a day)`}
          </>
        )}
      </p>
      <p className="mt-0.5 text-xs text-slate-500">
        By {v.requestedBy?.fullName ?? '—'} on {dateTime(v.requestedAt)}
        {v.requestNote && ` · “${v.requestNote}”`}
        {v.routedTo &&
          v.status === 'REQUESTED' &&
          ` · Sent to ${v.routedTo.ownerFallback ? 'the Owner (no limit covers it)' : v.routedTo.roles.map((r) => ROLE_LABEL[r] ?? r).join(', ')}`}
        {v.decidedBy && ` · Decided by ${v.decidedBy.fullName} on ${dateTime(v.decidedAt)}`}
        {v.decisionNote && ` · “${v.decisionNote}”`}
        {v.appliedAt && ` · Applied in Ads Manager ${dateTime(v.appliedAt)}`}
      </p>
      {error && <Alert>{error}</Alert>}
      {(v.allowed.decide || v.allowed.withdraw) && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          {v.allowed.decide && (
            <>
              <Field label={v.type === 'DAILY' ? 'Approve less per day (optional)' : 'Approve less (optional)'} htmlFor={`${id}-lower`}>
                <Input id={`${id}-lower`} value={lower} onChange={(e) => setLower(e.target.value)} inputMode="decimal" />
              </Field>
              <Field label="Note (needed to reject or send back)" htmlFor={`${id}-note`}>
                <Input id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
              </Field>
              <Button busy={busy === 'approve'} disabled={!!busy} onClick={approve}>
                Approve
              </Button>
              <Button
                variant="secondary"
                busy={busy === 'send-back'}
                disabled={!!busy || !note.trim()}
                onClick={() => void act('send-back', 'send-back', { note: note.trim() })}
              >
                Send back
              </Button>
              <Button variant="danger" busy={busy === 'reject'} disabled={!!busy || !note.trim()} onClick={() => void act('reject', 'reject', { note: note.trim() })}>
                Reject
              </Button>
            </>
          )}
          {v.allowed.withdraw && (
            <Button variant="secondary" busy={busy === 'withdraw'} disabled={!!busy} onClick={() => void act('withdraw', 'withdraw')}>
              Withdraw
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function Spend({ campaign, summary, rows, onDone }: { campaign: Campaign; summary: BudgetSummary; rows: SpendRow[]; onDone: () => Promise<void> }) {
  const id = useId();
  const { can } = useAuth();
  const { dateTime } = useOrgTime();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const editable = can('spend:manage') && campaign.status !== 'DRAFT';

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const amount = amountToMinor(String(f.get('amount')));
    if (amount === null) return setError('Enter an amount like 1500 or 1,500.50 (0 corrects a wrong day)');
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await api<{ data: { changed: number; alertsRaised: string[] } }>(`/campaigns/${campaign.id}/spend`, {
        method: 'PUT',
        json: { entries: [{ date: f.get('date'), amountMinor: amount, currency: String(f.get('currency')), note: String(f.get('note')).trim() || undefined }] },
      });
      setDone(res.data.alertsRaised.length ? `Saved. ${res.data.alertsRaised.length} budget alert(s) raised.` : 'Saved.');
      await onDone();
    } catch (err) {
      setError(message(err, 'Could not save the spend'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Daily spend">
      <h3 className="text-sm font-semibold text-slate-900">Daily spend</h3>
      {summary.lastEntry && (
        <p className="mt-1 text-xs text-slate-500">
          Last entered {dateTime(summary.lastEntry.at)}
          {summary.lastEntry.by && ` by ${summary.lastEntry.by.fullName}`} (by hand).
        </p>
      )}
      {editable && (
        <form onSubmit={submit} aria-label="Enter a day's spend" className="mt-2 grid items-end gap-3 sm:grid-cols-5">
          <Field label="Day" htmlFor={`${id}-date`}>
            <Input id={`${id}-date`} name="date" type="date" required max={summary.today} defaultValue={summary.today} />
          </Field>
          <Field label="Spend, excluding GST" htmlFor={`${id}-amount`} hint="Replaces the day's figure">
            <Input id={`${id}-amount`} name="amount" required inputMode="decimal" />
          </Field>
          <Field label="Currency" htmlFor={`${id}-currency`}>
            <Input id={`${id}-currency`} name="currency" required defaultValue={summary.current?.currency ?? 'INR'} pattern="[A-Z]{3}" maxLength={3} />
          </Field>
          <Field label="Note (optional)" htmlFor={`${id}-note`}>
            <Input id={`${id}-note`} name="note" maxLength={500} />
          </Field>
          <Button type="submit" busy={busy}>
            Save spend
          </Button>
        </form>
      )}
      {error && <Alert>{error}</Alert>}
      {done && <Alert tone="success">{done}</Alert>}
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">No spend entered yet.</p>
      ) : (
        <table className="mt-3 w-full text-left text-sm">
          <caption className="sr-only">Spend by day, newest first</caption>
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th scope="col" className="py-1">
                Day
              </th>
              <th scope="col">Amount</th>
              <th scope="col">Entered by</th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.slice(0, 31).map((r) => (
              <tr key={r.id}>
                <td className="py-1">{r.date}</td>
                <td>{formatMoney(r.amountMinor, r.currency)}</td>
                <td>{r.enteredBy?.fullName ?? (r.source === 'MANUAL' ? '—' : r.source)}</td>
                <td className="text-slate-600">{r.note ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Alerts({ summary }: { summary: BudgetSummary }) {
  const { dateTime } = useOrgTime();
  const s = summary.settings;
  return (
    <section aria-label="Budget alerts">
      <h3 className="text-sm font-semibold text-slate-900">Alerts</h3>
      <p className="mt-1 text-xs text-slate-500">
        At {s.thresholds.join('% and ')}% of the approved budget, at {100 - s.safetyBufferPercent}% (the safety buffer
        {s.autoPause ? ', which also pauses the campaign here' : ''}), when spend goes over it, and when a day is more than {s.dailyOverPlanPercent}%
        above plan.
      </p>
      {summary.alerts.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">No alerts.</p>
      ) : (
        <ul className="mt-2 space-y-1 text-sm">
          {summary.alerts.map((a) => (
            <li key={a.id}>
              <span className="text-slate-500">{dateTime(a.createdAt)}</span> · {a.title}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-slate-900">{children}</dd>
    </div>
  );
}
