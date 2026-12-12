'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface Member {
  id: string;
  status: 'INVITED' | 'ACTIVE' | 'DEACTIVATED';
  employeeCode: string | null;
  user: { id: string; email: string; fullName: string };
  roles: { key: string; name: string }[];
}
interface Role { id: string; key: string; name: string }

const statusTone = { ACTIVE: 'green', INVITED: 'amber', DEACTIVATED: 'red' } as const;

export default function MembersPage() {
  const { can, me } = useAuth();
  const [rows, setRows] = useState<Member[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [showInvite, setShowInvite] = useState(false);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '25' });
        if (q) params.set('q', q);
        if (status) params.set('status', status);
        if (after) params.set('cursor', after);
        const page = await api<Page<Member>>(`/members?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.nextCursor);
        setHasMore(page.page.hasMore);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load members');
      } finally {
        setLoading(false);
      }
    },
    [q, status],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  async function deactivate(m: Member) {
    if (!window.confirm(`Deactivate ${m.user.fullName}? They will be signed out immediately.`)) return;
    try {
      await api(`/members/${m.id}/deactivate`, { method: 'POST' });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not deactivate');
    }
  }

  return (
    <>
      <PageHeader
        title="Members"
        description="People who can sign in to this organization."
        actions={can('member:manage') && <Button onClick={() => setShowInvite((v) => !v)}>{showInvite ? 'Close' : 'Invite member'}</Button>}
      />
      {showInvite && <InviteForm onDone={() => { setShowInvite(false); void load(); }} />}

      <div className="mb-4 flex flex-wrap gap-3">
        <div className="w-64">
          <label htmlFor="q" className="sr-only">Search</label>
          <Input id="q" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="w-44">
          <label htmlFor="status" className="sr-only">Status</label>
          <Select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="INVITED">Invited</option>
            <option value="DEACTIVATED">Deactivated</option>
          </Select>
        </div>
      </div>

      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      {!loading && rows.length === 0 && !error ? (
        <EmptyState title="No members match">Try another search or status.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3">Name</th>
                <th scope="col" className="px-4 py-3">Roles</th>
                <th scope="col" className="px-4 py-3">Status</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{m.user.fullName}</div>
                    <div className="text-slate-500">{m.user.email}</div>
                  </td>
                  <td className="px-4 py-3">{m.roles.map((r) => r.name).join(', ')}</td>
                  <td className="px-4 py-3"><Badge tone={statusTone[m.status]}>{m.status.toLowerCase()}</Badge></td>
                  <td className="px-4 py-3 text-right">
                    {can('member:manage') && m.status !== 'DEACTIVATED' && m.id !== me?.membershipId && (
                      <Button variant="danger" onClick={() => void deactivate(m)}>Deactivate</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-4 flex justify-center">
        {loading ? <Spinner /> : hasMore && cursor && <Button variant="secondary" onClick={() => void load(cursor)}>Load more</Button>}
      </div>
    </>
  );
}

function InviteForm({ onDone }: { onDone: () => void }) {
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ data: Role[] }>('/roles').then((r) => setRoles(r.data)).catch(() => setError('Could not load roles'));
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api('/members', {
        method: 'POST',
        json: { email: f.get('email'), fullName: f.get('fullName'), roleKeys: [f.get('role')], employeeCode: f.get('employeeCode') || undefined },
      });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the invitation');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mb-6 grid gap-4 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-2">
      {error && <div className="sm:col-span-2"><Alert>{error}</Alert></div>}
      <Field label="Full name" htmlFor="fullName"><Input id="fullName" name="fullName" required minLength={2} /></Field>
      <Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" required /></Field>
      <Field label="Role" htmlFor="role">
        <Select id="role" name="role" required defaultValue="">
          <option value="" disabled>Choose a role</option>
          {roles.map((r) => <option key={r.id} value={r.key}>{r.name}</option>)}
        </Select>
      </Field>
      <Field label="Employee code" htmlFor="employeeCode"><Input id="employeeCode" name="employeeCode" /></Field>
      <div className="sm:col-span-2"><Button type="submit" busy={busy}>Send invitation</Button></div>
    </form>
  );
}
