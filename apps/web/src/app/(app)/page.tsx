'use client';

import Link from 'next/link';
import { Card, PageHeader } from '@/components/ui';
import { useAuth } from '@/lib/auth';

export default function OverviewPage() {
  const { me, can } = useAuth();
  const org = me?.organizations.find((o) => o.id === me.activeOrganizationId);
  return (
    <>
      <PageHeader title={`Welcome, ${me?.user.fullName ?? ''}`} description={org ? `You are working in ${org.name}.` : undefined} />
      <div className="grid gap-4 sm:grid-cols-2">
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
