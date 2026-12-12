'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Button, Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Lead, SOURCES } from '@/lib/leads';
import { toMinor } from '@/lib/money';
import { localInputToIso } from '@/lib/time';
import { useProjects, useUnitTypes } from './use-projects';

export function NewLeadForm({ onCreated }: { onCreated: (lead: Lead) => void }) {
  const { can } = useAuth();
  const projects = useProjects();
  const [projectId, setProjectId] = useState('');
  const unitTypes = useUnitTypes(projectId);
  const [assignees, setAssignees] = useState<{ id: string; fullName: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!can('lead:assign')) return;
    api<{ data: { id: string; fullName: string }[] }>('/leads/assignees')
      .then((r) => setAssignees(r.data))
      .catch(() => setAssignees([]));
  }, [can]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const str = (k: string) => ((f.get(k) as string) || '').trim() || undefined;
    setError(null);
    setDuplicateId(null);
    const budgetMin = str('budgetMin');
    const budgetMax = str('budgetMax');
    const budgetMinMinor = budgetMin ? toMinor(budgetMin) : undefined;
    const budgetMaxMinor = budgetMax ? toMinor(budgetMax) : undefined;
    if (budgetMin && !budgetMinMinor) return setError('The minimum budget is not a valid amount');
    if (budgetMax && !budgetMaxMinor) return setError('The maximum budget is not a valid amount');
    setBusy(true);
    try {
      const res = await api<{ data: Lead }>('/leads', {
        method: 'POST',
        json: {
          contact: {
            fullName: str('fullName'),
            phone: str('phone'),
            email: str('email'),
            city: str('city'),
            callOptIn: f.get('callOptIn') === 'on',
            whatsappOptIn: f.get('whatsappOptIn') === 'on',
            smsOptIn: f.get('smsOptIn') === 'on',
            emailOptIn: f.get('emailOptIn') === 'on',
          },
          source: f.get('source'),
          sourceDetail: str('sourceDetail'),
          campaign: str('campaign'),
          projectId: str('projectId'),
          preferredUnitTypeId: str('preferredUnitTypeId'),
          budgetMinMinor,
          budgetMaxMinor,
          requirements: str('requirements'),
          nextFollowUpAt: localInputToIso((f.get('nextFollowUpAt') as string) || '') ?? undefined,
          ownerId: str('ownerId'),
        },
      });
      onCreated(res.data);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.problem.code === 'DUPLICATE_LEAD' && typeof err.problem.leadId === 'string') setDuplicateId(err.problem.leadId);
      } else setError('Could not save the lead');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mb-6 space-y-4 rounded-lg border border-slate-200 bg-white p-4">
      {error && (
        <Alert>
          {error} {duplicateId && <Link className="font-medium underline" href={`/leads/${duplicateId}`}>Open the existing lead</Link>}
        </Alert>
      )}
      <fieldset className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="mb-2 text-sm font-semibold text-slate-900">Customer</legend>
        <Field label="Full name" htmlFor="fullName"><Input id="fullName" name="fullName" required minLength={2} maxLength={120} /></Field>
        <Field label="Phone" htmlFor="phone" hint="With or without +91"><Input id="phone" name="phone" type="tel" required minLength={6} maxLength={25} /></Field>
        <Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" /></Field>
        <Field label="City" htmlFor="city"><Input id="city" name="city" maxLength={80} /></Field>
      </fieldset>
      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-slate-900">Consent the customer gave</legend>
        <div className="flex flex-wrap gap-4 text-sm text-slate-700">
          {[
            ['callOptIn', 'Calls', true],
            ['whatsappOptIn', 'WhatsApp', false],
            ['smsOptIn', 'SMS', false],
            ['emailOptIn', 'Email', false],
          ].map(([name, label, def]) => (
            <label key={name as string} className="flex items-center gap-2">
              <input type="checkbox" name={name as string} defaultChecked={def as boolean} className="h-4 w-4 rounded border-slate-300" />
              {label as string}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="mb-2 text-sm font-semibold text-slate-900">Inquiry</legend>
        <Field label="Source" htmlFor="source">
          <Select id="source" name="source" required defaultValue="WALK_IN">
            {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Source detail" htmlFor="sourceDetail" hint="Listing id, referrer, partner"><Input id="sourceDetail" name="sourceDetail" maxLength={200} /></Field>
        <Field label="Campaign" htmlFor="campaign"><Input id="campaign" name="campaign" maxLength={200} /></Field>
        {assignees.length > 0 ? (
          <Field label="Owner" htmlFor="ownerId">
            <Select id="ownerId" name="ownerId" defaultValue="">
              <option value="">Me</option>
              {assignees.map((a) => <option key={a.id} value={a.id}>{a.fullName}</option>)}
            </Select>
          </Field>
        ) : <div />}
        <Field label="Project" htmlFor="projectId">
          <Select id="projectId" name="projectId" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Not decided</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Preferred unit type" htmlFor="preferredUnitTypeId">
          <Select id="preferredUnitTypeId" name="preferredUnitTypeId" disabled={!projectId} defaultValue="">
            <option value="">Any</option>
            {unitTypes.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </Select>
        </Field>
        <Field label="Budget from (₹)" htmlFor="budgetMin"><Input id="budgetMin" name="budgetMin" inputMode="decimal" placeholder="50,00,000" /></Field>
        <Field label="Budget up to (₹)" htmlFor="budgetMax"><Input id="budgetMax" name="budgetMax" inputMode="decimal" placeholder="80,00,000" /></Field>
        <div className="sm:col-span-2 lg:col-span-3">
          <Field label="Requirements" htmlFor="requirements"><Input id="requirements" name="requirements" maxLength={4000} placeholder="East facing, higher floor, ready by 2028" /></Field>
        </div>
        <Field label="Next follow-up" htmlFor="nextFollowUpAt"><Input id="nextFollowUpAt" name="nextFollowUpAt" type="datetime-local" /></Field>
      </fieldset>
      <Button type="submit" busy={busy}>Save lead</Button>
    </form>
  );
}
