'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth';

const TABS = [
  { href: '/social', label: 'Planner', permission: 'social:read' },
  { href: '/social/approvals', label: 'Approvals', permission: 'social:approve' },
  { href: '/social/media', label: 'Media library', permission: 'social:read' },
  { href: '/social/accounts', label: 'Accounts', permission: 'social:read' },
  { href: '/social/settings', label: 'Festivals and rules', permission: 'social:read' },
];

/** The social planner's own sections, under its one navigation item. */
export function SocialTabs() {
  const pathname = usePathname();
  const { can } = useAuth();
  const tabs = TABS.filter((t) => can(t.permission));
  const current = (href: string) =>
    href === '/social' ? pathname === '/social' || pathname.startsWith('/social/posts') : pathname.startsWith(href);
  return (
    <nav aria-label="Social planner" className="mb-6 flex flex-wrap gap-1 border-b border-slate-200">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={current(t.href) ? 'page' : undefined}
          className={`-mb-px border-b-2 px-3 py-2 text-sm ${
            current(t.href) ? 'border-slate-900 font-medium text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
