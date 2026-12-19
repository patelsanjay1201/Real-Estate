'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, Page } from '@/lib/api';
import { Alert, Button, Select } from './ui';

interface Person {
  membershipId: string;
  fullName: string;
}

/**
 * A team's manager and members. Team membership decides what a team-scoped role
 * (such as Sales Manager) sees: the leads owned by people in their teams.
 */
export function TeamPeople({ team, editable, onChanged }: { team: { id: string; name: string; managerId: string | null; managerName?: string | null }; editable: boolean; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [all, setAll] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ data: Person[] }>(`/teams/${team.id}/members`);
      setPeople(r.data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the team');
    }
  }, [team.id]);

  useEffect(() => {
    if (!open) return;
    // Fetch when the panel opens; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    if (editable) {
      api<Page<{ id: string; status: string; user: { fullName: string } }>>('/members?limit=200&status=ACTIVE')
        .then((r) => setAll(r.data.map((m) => ({ membershipId: m.id, fullName: m.user.fullName }))))
        .catch(() => setAll([]));
    }
  }, [open, editable, load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save');
    }
  }

  const manager = team.managerName ?? all.find((p) => p.membershipId === team.managerId)?.fullName;

  return (
    <div>
      <button className="text-left hover:underline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {team.name}
      </button>
      <span className="ml-2 text-xs text-slate-500">{manager ? `managed by ${manager}` : 'no manager yet'}</span>
      {open && (
        <div className="my-2 space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
          {error && <Alert>{error}</Alert>}
          {editable ? (
            <label className="flex items-center gap-2 text-sm">
              <span className="w-20 text-slate-500">Manager</span>
              <Select
                className="max-w-56"
                value={team.managerId ?? ''}
                onChange={(e) => void run(() => api(`/teams/${team.id}`, { method: 'PATCH', json: { managerId: e.target.value } }))}
              >
                <option value="" disabled>Choose a manager</option>
                {all.map((p) => <option key={p.membershipId} value={p.membershipId}>{p.fullName}</option>)}
              </Select>
            </label>
          ) : (
            <p className="text-sm text-slate-600">Manager: {manager ?? (team.managerId ? 'set' : 'none')}</p>
          )}
          <ul className="space-y-1 text-sm">
            {people === null && <li className="text-slate-500">Loading…</li>}
            {people?.length === 0 && <li className="text-slate-500">No members yet.</li>}
            {people?.map((p) => (
              <li key={p.membershipId} className="flex items-center justify-between gap-2">
                <span>{p.fullName}</span>
                {editable && (
                  <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => void run(() => api(`/teams/${team.id}/members/${p.membershipId}`, { method: 'DELETE' }))}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {editable && (
            <label className="flex items-center gap-2 text-sm">
              <span className="w-20 text-slate-500">Add</span>
              <Select
                className="max-w-56"
                value=""
                onChange={(e) => e.target.value && void run(() => api(`/teams/${team.id}/members`, { method: 'POST', json: { membershipId: e.target.value } }))}
              >
                <option value="">Choose a person</option>
                {all.filter((p) => !people?.some((x) => x.membershipId === p.membershipId)).map((p) => <option key={p.membershipId} value={p.membershipId}>{p.fullName}</option>)}
              </Select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
