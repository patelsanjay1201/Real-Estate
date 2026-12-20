'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { NOTIFICATIONS_CHANGED } from '@/lib/notifications';

/** How often the unread count is refreshed while the app is open. */
const POLL_MS = 60_000;

/**
 * The top bar's link to the member's notices, with the unread count. Refreshes on navigation, every
 * minute, and whenever notices are marked read. A failed refresh keeps the last count.
 */
export function NotificationBell() {
  const pathname = usePathname();
  const [count, setCount] = useState<number | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    window.addEventListener(NOTIFICATIONS_CHANGED, bump);
    const timer = window.setInterval(bump, POLL_MS);
    return () => {
      window.removeEventListener(NOTIFICATIONS_CHANGED, bump);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let live = true;
    api<{ data: { count: number } }>('/notifications/unread-count')
      .then((r) => live && setCount(r.data.count))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [pathname, tick]);

  const unread = count ?? 0;
  const label = unread ? `Notifications, ${unread} unread` : 'Notifications';
  return (
    <Link
      href="/notifications"
      aria-label={label}
      title={label}
      aria-current={pathname === '/notifications' ? 'page' : undefined}
      className="relative rounded-md p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.4-1.4A2 2 0 0 1 18 14.2V11a6 6 0 1 0-12 0v3.2a2 2 0 0 1-.6 1.4L4 17h5m6 0a3 3 0 1 1-6 0m6 0H9" />
      </svg>
      {unread > 0 && (
        <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 min-w-[1.1rem] rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
