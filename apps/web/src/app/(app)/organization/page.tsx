'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { ApprovalLimits } from '@/components/approvals/approval-limits';
import { BudgetSettingsCard } from '@/components/approvals/budget-settings';
import { SignInSecurity } from '@/components/sign-in-security';
import { TeamPeople } from '@/components/team-people';
import { Alert, Button, Card, EmptyState, Input, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface Node { id: string; name: string }
interface Company extends Node { reraNumber: string | null }
interface Branch extends Node { companyId: string; city: string | null }
interface Department extends Node { branchId: string }
interface Team extends Node { departmentId: string; managerId: string | null; managerName?: string | null }

interface Tree { companies: Company[]; branches: Branch[]; departments: Department[]; teams: Team[] }

export default function OrganizationPage() {
  const { can } = useAuth();
  const editable = can('org:update');
  const [tree, setTree] = useState<Tree | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [c, b, d, t] = await Promise.all([
        api<{ data: Company[] }>('/companies'),
        api<{ data: Branch[] }>('/branches'),
        api<{ data: Department[] }>('/departments'),
        api<{ data: Team[] }>('/teams'),
      ]);
      setTree({ companies: c.data, branches: b.data, departments: d.data, teams: t.data });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the hierarchy');
    }
  }, []);

  useEffect(() => {
    // Fetch on mount; state is only set after the requests resolve.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function create(path: string, body: Record<string, string>) {
    setError(null);
    try {
      await api(path, { method: 'POST', json: body });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save');
    }
  }

  return (
    <>
      <PageHeader title="Organization" description="Companies, branches, departments and teams." />
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {!tree && !error && <Spinner />}
      {tree && (
        <div className="space-y-4">
          {tree.companies.length === 0 && <EmptyState title="No companies yet">Add your first company to start building the structure.</EmptyState>}
          {tree.companies.map((c) => (
            <Card key={c.id}>
              <h2 className="font-semibold">{c.name}{c.reraNumber && <span className="ml-2 text-xs font-normal text-slate-500">RERA {c.reraNumber}</span>}</h2>
              <ul className="ml-4 mt-2 space-y-2 border-l border-slate-200 pl-4">
                {tree.branches.filter((b) => b.companyId === c.id).map((b) => (
                  <li key={b.id}>
                    <span className="font-medium">{b.name}</span>{b.city && <span className="text-sm text-slate-500"> · {b.city}</span>}
                    <ul className="ml-4 mt-1 space-y-1 border-l border-slate-200 pl-4">
                      {tree.departments.filter((d) => d.branchId === b.id).map((d) => (
                        <li key={d.id}>
                          <span>{d.name}</span>
                          <ul className="ml-4 border-l border-slate-200 pl-4 text-sm text-slate-600">
                            {tree.teams.filter((t) => t.departmentId === d.id).map((t) => <li key={t.id}><TeamPeople team={t} editable={editable} onChanged={load} /></li>)}
                            {editable && <li><AddInline label="team" onAdd={(name) => create('/teams', { departmentId: d.id, name })} /></li>}
                          </ul>
                        </li>
                      ))}
                      {editable && <li><AddInline label="department" onAdd={(name) => create('/departments', { branchId: b.id, name })} /></li>}
                    </ul>
                  </li>
                ))}
                {editable && <li><AddInline label="branch" onAdd={(name) => create('/branches', { companyId: c.id, name })} /></li>}
              </ul>
            </Card>
          ))}
          {editable && <AddInline label="company" onAdd={(name) => create('/companies', { name })} />}
        </div>
      )}
      <div className="mt-6">
        <SignInSecurity editable={editable} />
      </div>
      {can('approval_rule:manage') && (
        <div className="mt-6">
          <ApprovalLimits />
        </div>
      )}
      {can('approval_rule:manage') && (
        <div className="mt-6">
          <BudgetSettingsCard />
        </div>
      )}
    </>
  );
}

function AddInline({ label, onAdd }: { label: string; onAdd: (name: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  if (!open) {
    return (
      <button className="text-sm text-slate-600 underline hover:text-slate-900" onClick={() => setOpen(true)}>
        + Add {label}
      </button>
    );
  }
  return (
    <form
      className="flex max-w-md items-center gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await onAdd(name.trim());
        setBusy(false);
        setName('');
        setOpen(false);
      }}
    >
      <label htmlFor={inputId} className="sr-only">New {label} name</label>
      <Input id={inputId} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={`New ${label} name`} minLength={2} required />
      <Button type="submit" busy={busy}>Add</Button>
      <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
    </form>
  );
}
