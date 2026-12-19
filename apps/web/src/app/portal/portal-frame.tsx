'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { clearPortalSession, portalApi, PortalMe, portalSession } from '@/lib/portal';

/** The signed-in portal frame: the developer's name, the customer, and sign out. Sends signed-out visitors to sign in. */
export function PortalFrame({ children }: { children: (me: PortalMe) => React.ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<PortalMe | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const s = portalSession();
    if (!s) {
      router.replace('/portal/login');
      return;
    }
    portalApi<{ data: PortalMe }>('/me')
      .then((r) => setMe(r.data))
      .catch((e) => {
        if (e instanceof ApiError && e.problem.status === 401) router.replace(`/portal/login?org=${encodeURIComponent(s.organization)}`);
        else setError(e instanceof ApiError ? e.message : 'Could not reach the server');
      });
  }, [router]);

  async function signOut() {
    const org = me?.organization.slug ?? '';
    await portalApi('/auth/sign-out', { method: 'POST' }).catch(() => undefined);
    clearPortalSession();
    router.replace(`/portal/login?org=${encodeURIComponent(org)}`);
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white print:hidden">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 p-4">
          <Link href="/portal" className="font-semibold text-slate-900">
            {me?.organization.name ?? 'Customer portal'}
          </Link>
          {me && (
            <div className="flex items-center gap-3 text-sm text-slate-600">
              <span>{me.name}</span>
              <button type="button" className="underline" onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-3xl p-4">
        {error ? (
          <Alert>{error}</Alert>
        ) : !me ? (
          <div className="flex justify-center p-10">
            <Spinner />
          </div>
        ) : (
          children(me)
        )}
      </main>
    </div>
  );
}
