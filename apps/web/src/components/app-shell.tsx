'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { NotificationBell } from './notifications/notification-bell';
import { useTaskSummary } from './tasks/use-task-summary';
import { Spinner } from './ui';

const NAV = [
  { href: '/', label: 'Overview', permission: null },
  { href: '/tasks', label: 'Tasks', permission: 'task:read' },
  { href: '/site-visits', label: 'Site visits', permission: 'visit:read' },
  { href: '/bookings', label: 'Bookings', permission: 'booking:read' },
  { href: '/onboarding', label: 'Onboarding', permission: 'onboarding:read' },
  { href: '/payments', label: 'Payments', permission: 'payment:read' },
  { href: '/tickets', label: 'Support', permission: 'ticket:read' },
  { href: '/partners', label: 'Channel partners', permission: 'partner:read' },
  { href: '/campaigns', label: 'Campaigns', permission: 'campaign:read' },
  { href: '/budgets', label: 'Budget approvals', permission: 'budget:approve' },
  { href: '/social', label: 'Social planner', permission: 'social:read' },
  { href: '/analytics', label: 'Analytics', permission: 'analytics:read' },
  { href: '/assistant', label: 'Assistant', permission: 'assistant:use' },
  { href: '/leads', label: 'Leads', permission: 'lead:read' },
  { href: '/pipeline', label: 'Pipeline', permission: 'lead:read' },
  { href: '/lead-scoring', label: 'Likely to book', permission: 'lead:read' },
  { href: '/projects', label: 'Projects', permission: 'project:read' },
  { href: '/lead-sources', label: 'Lead sources', permission: 'intake:read' },
  { href: '/assignment-rules', label: 'Lead assignment', permission: 'assignment:read' },
  { href: '/workflows', label: 'Workflows', permission: 'workflow:manage' },
  { href: '/organization', label: 'Organization', permission: 'org:read' },
  { href: '/members', label: 'Members', permission: 'member:read' },
  { href: '/roles', label: 'Roles', permission: 'role:read' },
  { href: '/audit', label: 'Audit log', permission: 'audit:read' },
] as const;

export function AppShell({ children }: { children: React.ReactNode }) {
  const { status, me, can, logout, switchOrganization } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);
  // A role that requires two-step sign-in keeps everything closed until it is set up (the API enforces this too).
  const mfaSetupNeeded = !!me?.mfa?.required && !me.mfa.enabled;
  const summary = useTaskSummary(status === 'authenticated' && !mfaSetupNeeded && !!me?.permissions.includes('task:read'));

  useEffect(() => {
    if (status === 'anonymous') router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    else if (status === 'authenticated' && mfaSetupNeeded && pathname !== '/account/security') router.replace('/account/security');
  }, [status, router, pathname, mfaSetupNeeded]);

  if (status !== 'authenticated' || !me) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const nav = mfaSetupNeeded ? [] : NAV.filter((n) => !n.permission || can(n.permission));
  const activeOrg = me.organizations.find((o) => o.id === me.activeOrganizationId);

  return (
    <div className="flex min-h-screen bg-slate-50">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <aside
        className={`print:hidden fixed inset-y-0 left-0 z-30 w-60 transform border-r border-slate-200 bg-white transition md:static md:translate-x-0 ${navOpen ? 'translate-x-0' : '-translate-x-full'}`}
        aria-label="Main navigation"
      >
        <div className="flex h-14 items-center border-b border-slate-200 px-4 font-semibold text-slate-900">Real Estate OS</div>
        <nav className="space-y-1 p-3">
          {nav.map((n) => {
            const active = n.href === '/' ? pathname === '/' : pathname.startsWith(n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                onClick={() => setNavOpen(false)}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center justify-between rounded-md px-3 py-2 text-sm ${active ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'}`}
              >
                {n.label}
                {n.href === '/tasks' && summary && summary.overdue > 0 && (
                  <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-xs font-medium text-white">
                    {summary.overdue}
                    <span className="sr-only"> overdue</span>
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center gap-3 border-b border-slate-200 bg-white px-4 print:hidden">
          <button
            className="rounded p-2 md:hidden"
            aria-label="Open navigation"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((v) => !v)}
          >
            ☰
          </button>
          {me.organizations.length > 1 ? (
            <label className="flex items-center gap-2 text-sm">
              <span className="sr-only">Organization</span>
              <select
                value={me.activeOrganizationId}
                onChange={(e) => void switchOrganization(e.target.value).then(() => router.push('/'))}
                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
              >
                {me.organizations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="text-sm font-medium text-slate-800">{activeOrg?.name}</span>
          )}
          <div className="ml-auto flex items-center gap-3 text-sm">
            {!mfaSetupNeeded && <NotificationBell />}
            <Link href="/account/security" className="hidden text-slate-600 hover:underline sm:inline" title="Account security">
              {me.user.fullName}
            </Link>
            <button onClick={() => void logout()} className="rounded-md border border-slate-300 px-3 py-1 hover:bg-slate-50">
              Sign out
            </button>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 p-4 md:p-8">
          {children}
        </main>
      </div>
    </div>
  );
}
