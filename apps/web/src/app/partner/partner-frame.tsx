'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { clearPartnerSession, partnerApi, PartnerMe, partnerSession } from '@/lib/partner-portal';

/** The signed-in partner portal frame. Sends signed-out visitors to sign in. */
export function PartnerFrame({ children }: { children: (me: PartnerMe) => React.ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<PartnerMe | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const s = partnerSession();
    if (!s) {
      router.replace('/partner/login');
      return;
    }
    partnerApi<{ data: PartnerMe }>('/me')
      .then((r) => setMe(r.data))
      .catch((e) => {
        if (e instanceof ApiError && e.problem.status === 401) router.replace(`/partner/login?org=${encodeURIComponent(s.organization)}`);
        else setError(e instanceof ApiError ? e.message : 'Could not reach the server');
      });
  }, [router]);

  async function signOut() {
    const org = me?.organization.slug ?? '';
    await partnerApi('/auth/sign-out', { method: 'POST' }).catch(() => undefined);
    clearPartnerSession();
    router.replace(`/partner/login?org=${encodeURIComponent(org)}`);
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2 p-4">
          <Link href="/partner" className="font-semibold text-slate-900">
            {me ? `${me.organization.name} partners` : 'Partner portal'}
          </Link>
          {me && (
            <div className="flex items-center gap-3 text-sm text-slate-600">
              <span>
                {me.name}, {me.firmName}
              </span>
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
