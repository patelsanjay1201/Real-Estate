'use client';

import Link from 'next/link';
import { Card, PageHeader } from '@/components/ui';
import { useTaskSummary } from '@/components/tasks/use-task-summary';
import { useAuth } from '@/lib/auth';

export default function OverviewPage() {
  const { me, can } = useAuth();
  const tasks = useTaskSummary(can('task:read'));
  const org = me?.organizations.find((o) => o.id === me.activeOrganizationId);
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
        <Card>
          <h2 className="font-medium">Set up</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {can('org:update') && (
              <li>
                <Link className="text-slate-900 underline" href="/organization">Build your company, branch and team structure</Link>
              </li>
            )}
            {can('member:manage') && (
              <li>
                <Link className="text-slate-900 underline" href="/members">Invite your team</Link>
              </li>
            )}
          </ul>
        </Card>
      </div>
    </>
  );
}
