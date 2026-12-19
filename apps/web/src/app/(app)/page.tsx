'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Card, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useTaskSummary } from '@/components/tasks/use-task-summary';
import { useAuth } from '@/lib/auth';

export default function OverviewPage() {
  const { me, can } = useAuth();
  const tasks = useTaskSummary(can('task:read'));
  const org = me?.organizations.find((o) => o.id === me.activeOrganizationId);
  const setup = useSetupSteps(can('org:update'), can('member:manage'));
  return (
    <>
      <PageHeader title={`Welcome, ${me?.user.fullName ?? ''}`} description={org ? `You are working in ${org.name}.` : undefined} />
      <div className="grid gap-4 sm:grid-cols-2">
        {can('task:read') && (
          <Card className="sm:col-span-2">
            <div className="flex items-center justify-between">
              <h2 className="font-medium">My tasks</h2>
              <Link className="text-sm text-slate-900 underline" href="/tasks">Open tasks</Link>
            </div>
            {tasks ? (
              <dl className="mt-3 grid grid-cols-3 gap-3 text-center">
                <div className="rounded-md bg-red-50 p-3">
                  <dt className="text-xs text-red-800">Overdue</dt>
                  <dd className="text-2xl font-semibold text-red-800">{tasks.overdue}</dd>
                </div>
                <div className="rounded-md bg-amber-50 p-3">
                  <dt className="text-xs text-amber-800">Due today</dt>
                  <dd className="text-2xl font-semibold text-amber-800">{tasks.today}</dd>
                </div>
                <div className="rounded-md bg-slate-50 p-3">
                  <dt className="text-xs text-slate-600">Upcoming</dt>
                  <dd className="text-2xl font-semibold text-slate-800">{tasks.upcoming}</dd>
                </div>
              </dl>
            ) : (
              <p className="mt-2 text-sm text-slate-500">Loading…</p>
            )}
          </Card>
        )}
        <Card>
          <h2 className="font-medium">Your access</h2>
          <p className="mt-1 text-sm text-slate-600">Data scope: {me?.scope.toLowerCase()}</p>
          <p className="mt-1 text-sm text-slate-600">{me?.permissions.length} permissions</p>
        </Card>
        {setup && setup.length > 0 && (
          <Card>
            <h2 className="font-medium">Set up</h2>
            <ul className="mt-2 space-y-1 text-sm">
              {setup.map((s) => (
                <li key={s.href}>
                  <Link className="text-slate-900 underline" href={s.href}>
                    {s.label}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}

/**
 * Set-up steps still to do (F-17): only for people who can do them, and only while they are not done.
 * A team means the structure exists; a second member means someone was invited.
 */
function useSetupSteps(canStructure: boolean, canInvite: boolean) {
  const [steps, setSteps] = useState<{ href: string; label: string }[] | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const out: { href: string; label: string }[] = [];
      if (canStructure) {
        const teams = await api<{ data: unknown[] }>('/teams').catch(() => null);
        if (teams && teams.data.length === 0) out.push({ href: '/organization', label: 'Build your company, branch and team structure' });
      }
      if (canInvite) {
        const members = await api<{ data: unknown[] }>('/members?limit=2').catch(() => null);
        if (members && members.data.length < 2) out.push({ href: '/members', label: 'Invite your team' });
      }
      if (live) setSteps(out);
    })();
    return () => {
      live = false;
    };
  }, [canStructure, canInvite]);
  return steps;
}
