'use client';

import { useCallback, useEffect, useState } from 'react';
import { BarList, Stat } from '@/components/analytics/bar-list';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { duration, Money, Overview, pct } from '@/lib/analytics';
import { SOURCES } from '@/lib/leads';
import { formatMoney } from '@/lib/money';
import { useOrgTime } from '@/lib/time';

const ymd = (d: Date, timeZone?: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(d);
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const money = (m: Money) => (m.length ? m.map((x) => formatMoney(x.amountMinor, x.currency)).join(' + ') : formatMoney('0'));

const RANGES = [
  { key: '7', label: 'Last 7 days' },
  { key: '30', label: 'Last 30 days' },
  { key: '90', label: 'Last 90 days' },
  { key: '365', label: 'Last 12 months' },
  { key: 'custom', label: 'Custom' },
];

/** Sales and marketing reports for the leads you can see. */
export default function AnalyticsPage() {
  const { timeZone } = useOrgTime();
  const projects = useProjects();
  const [range, setRange] = useState('30');
  const [to, setTo] = useState(() => ymd(new Date(), timeZone));
  const [from, setFrom] = useState(() => shift(ymd(new Date(), timeZone), -29));
  const [projectId, setProjectId] = useState('');
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const pick = (key: string) => {
    setRange(key);
    if (key === 'custom') return;
    const end = ymd(new Date(), timeZone);
    setTo(end);
    setFrom(shift(end, -(Number(key) - 1)));
  };

  const load = useCallback(async () => {
    if (!from || !to) return;
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ from, to });
      if (projectId) q.set('projectId', projectId);
      setData((await api<{ data: Overview }>(`/analytics/overview?${q}`)).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the reports');
    } finally {
      setLoading(false);
    }
  }, [from, to, projectId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Live from the CRM, for the leads you can see. Lead numbers follow the leads that arrived in the period; bookings, visits and money count what happened in it."
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-44">
          <Select aria-label="Period" value={range} onChange={(e) => pick(e.target.value)}>
            {RANGES.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </Select>
        </div>
        {range === 'custom' && (
          <>
            <Field label="From" htmlFor="an-from">
              <Input id="an-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To" htmlFor="an-to">
              <Input id="an-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </>
        )}
        <div className="w-52">
          <Select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
        {data && (
          <Button variant="secondary" onClick={() => downloadCsv(data, from, to)}>
            Download CSV
          </Button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {loading && !data ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : data ? (
        <Report data={data} busy={loading} />
      ) : null}
    </>
  );
}

function Report({ data: d, busy }: { data: Overview; busy: boolean }) {
  const f = d.funnel;
  const r = d.response;
  return (
    <div className={`space-y-4 ${busy ? 'opacity-60' : ''}`} aria-busy={busy}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="New leads" value={String(f.created)} />
        <Stat label="Bookings approved" value={String(d.sales.booked)} hint={money(d.sales.bookedValue)} />
        <Stat
          label="Answered on time"
          value={pct(r.respondedOnTime, r.leadsWithDeadline)}
          hint={`${r.respondedOnTime} of ${r.leadsWithDeadline} with a deadline`}
        />
        {d.collections ? (
          <Stat label="Money received" value={money(d.collections.received)} hint={`${d.collections.payments} confirmed payments`} />
        ) : (
          <Stat label="Site visits done" value={String(d.visits.completed)} hint={`of ${d.visits.scheduled} scheduled`} />
        )}
      </div>

      <Card>
        <h2 className="mb-1 font-semibold text-slate-900">How far this period’s leads got</h2>
        <p className="mb-3 text-xs text-slate-500">Each step counts leads that reached it, with the share of all new leads.</p>
        {f.created === 0 ? (
          <EmptyState title="No new leads in this period" />
        ) : (
          <BarList
            label="Lead funnel"
            max={f.created}
            rows={[
              { key: 'created', label: 'New leads', value: f.created },
              { key: 'contacted', label: 'Contacted', value: f.contacted, note: pct(f.contacted, f.created) },
              { key: 'qualified', label: 'Qualified', value: f.qualified, note: pct(f.qualified, f.created) },
              { key: 'visitScheduled', label: 'Visit scheduled', value: f.visitScheduled, note: pct(f.visitScheduled, f.created) },
              { key: 'visitCompleted', label: 'Visited the site', value: f.visitCompleted, note: pct(f.visitCompleted, f.created) },
              { key: 'bookingRequested', label: 'Booking requested', value: f.bookingRequested, note: pct(f.bookingRequested, f.created) },
              { key: 'booked', label: 'Booked', value: f.booked, note: pct(f.booked, f.created) },
            ]}
          />
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold text-slate-900">Lead sources</h2>
          {d.sources.length === 0 ? (
            <p className="text-sm text-slate-500">No leads in this period.</p>
          ) : (
            <Table
              caption="Leads by source"
              head={['Source', 'Leads', 'Qualified', 'Visited', 'Booked', 'Booked %', 'Merged']}
              rows={d.sources.map((s) => [
                SOURCES[s.source] ?? s.source,
                s.leads,
                s.qualified,
                s.visited,
                s.booked,
                pct(s.booked, s.leads),
                s.merged,
              ])}
            />
          )}
          <p className="mt-2 text-xs text-slate-500">
            Each person counts once, under the source of the lead they are on now, so the Leads column adds up to the funnel. Merged shows
            inquiries from that source that were merged into another lead: the source still gets the credit, without counting the person twice.
          </p>
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold text-slate-900">Campaigns</h2>
          {d.campaigns.length === 0 ? (
            <p className="text-sm text-slate-500">No leads with a campaign in this period.</p>
          ) : (
            <Table
              caption="Top campaigns"
              head={['Campaign', 'Source', 'Leads', 'Booked', 'Merged']}
              rows={d.campaigns.map((c) => [c.campaign, SOURCES[c.source] ?? c.source, c.leads, c.booked, c.merged])}
            />
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold text-slate-900">First response</h2>
          {r.leadsWithDeadline === 0 ? (
            <p className="text-sm text-slate-500">No leads with a response deadline in this period.</p>
          ) : (
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <Pair label="Typical (median) time" value={duration(r.medianMinutes)} />
              <Pair label="Slowest 10% took over" value={duration(r.p90Minutes)} />
              <Pair label="On time" value={`${r.respondedOnTime}`} />
              <Pair label="Late" value={`${r.respondedLate}`} />
              <Pair label="Never answered, deadline passed" value={`${r.missed}`} warn={r.missed > 0} />
              <Pair label="Waiting, still in time" value={`${r.waiting}`} />
            </dl>
          )}
          {r.sampled && <p className="mt-2 text-xs text-slate-500">Times are from the most recent 20,000 answered leads.</p>}
        </Card>
        <Card>
          <h2 className="mb-1 font-semibold text-slate-900">Open pipeline now</h2>
          <p className="mb-3 text-xs text-slate-500">All open leads by stage today, not only this period’s.</p>
          <BarList label="Open leads by stage" rows={d.pipeline.map((p) => ({ key: p.key, label: p.name, value: p.leads }))} />
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold text-slate-900">Bookings and visits in the period</h2>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <Pair label="Bookings approved" value={`${d.sales.booked} · ${money(d.sales.bookedValue)}`} />
            <Pair label="Discounts given" value={money(d.sales.discounts)} />
            <Pair label="Cancellations approved" value={`${d.sales.cancelled} · ${money(d.sales.cancelledValue)}`} />
            <Pair label="Waiting for approval now" value={`${d.sales.waitingForApproval}`} />
            <Pair label="Site visits scheduled" value={`${d.visits.scheduled}`} />
            <Pair label="Visited" value={`${d.visits.completed}`} />
            <Pair label="No-shows" value={`${d.visits.noShow}`} warn={d.visits.noShow > 0} />
            <Pair label="Cancelled visits" value={`${d.visits.cancelled}`} />
          </dl>
          {d.collections && (
            <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 text-sm">
              <Pair label="Payments confirmed" value={money(d.collections.received)} />
              <Pair label="Refunds paid" value={money(d.collections.refunded)} />
              <Pair label="Recorded, waiting for confirmation" value={money(d.collections.awaitingConfirmation)} />
            </dl>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold text-slate-900">Team</h2>
          {d.team.length === 0 ? (
            <p className="text-sm text-slate-500">No leads in this period.</p>
          ) : (
            <Table
              caption="Leads by owner"
              head={['Owner', 'Leads', 'Contacted', 'Visited', 'Booked']}
              rows={d.team.map((m) => [m.owner?.fullName ?? 'Unassigned', m.leads, m.contacted, m.visited, m.booked])}
            />
          )}
        </Card>
      </div>
    </div>
  );
}

function Pair({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`font-medium tabular-nums ${warn ? 'text-red-700' : 'text-slate-900'}`}>{value}</dd>
    </div>
  );
}

function Table({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-xs text-slate-500">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={`py-1 font-medium ${i ? 'text-right' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, n) => (
            <tr key={n} className="border-t border-slate-100">
              {r.map((c, i) => (
                <td key={i} className={`py-1.5 ${i ? 'text-right tabular-nums' : 'text-slate-800'}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** F-26: the report's tables as one CSV file, built from what is on screen (no extra data is fetched). */
function downloadCsv(d: Overview, from: string, to: string) {
  const cell = (v: unknown) => {
    const t = v === null || v === undefined ? '' : String(v);
    // Quote every cell; a leading = + - @ is prefixed so a spreadsheet never runs it as a formula.
    return `"${(/^[=+\-@]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
  };
  const rows: unknown[][] = [
    [`Report ${from} to ${to}`],
    [],
    ['Funnel', 'Leads'],
    ...Object.entries(d.funnel).map(([k, v]) => [k, v]),
    [],
    ['Source', 'Leads', 'Qualified', 'Visited', 'Booked', 'Merged'],
    ...d.sources.map((s) => [SOURCES[s.source] ?? s.source, s.leads, s.qualified, s.visited, s.booked, s.merged]),
    [],
    ['Campaign', 'Source', 'Leads', 'Booked', 'Merged'],
    ...d.campaigns.map((c) => [c.campaign, SOURCES[c.source] ?? c.source, c.leads, c.booked, c.merged]),
    [],
    ['Open pipeline stage', 'Leads now'],
    ...d.pipeline.map((p) => [p.name, p.leads]),
    [],
    ['Owner', 'Leads', 'Contacted', 'Visited', 'Booked'],
    ...d.team.map((m) => [m.owner?.fullName ?? 'Unassigned', m.leads, m.contacted, m.visited, m.booked]),
  ];
  const csv = rows.map((r) => r.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `analytics-${from}-to-${to}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
