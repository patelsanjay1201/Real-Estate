'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, Button, Card, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { LoginSelection, SocialAccount } from '@/lib/social';

type Choice = { platform: 'FACEBOOK_PAGE' | 'INSTAGRAM'; externalId: string };

/** Where Facebook Login returns: exchanges the code on the server, then lets the person choose accounts. */
function FacebookReturn() {
  const params = useSearchParams();
  const router = useRouter();
  const [selection, setSelection] = useState<LoginSelection | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sent = useRef(false);
  const simulated = params.get('simulated') === '1';

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const code = params.get('code');
    const state = params.get('state');
    if (params.get('error') || !code || !state) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- runs once, on return from Facebook
      setError(params.get('error_description') ?? 'Facebook Login was cancelled or did not finish.');
      return;
    }
    // Drop the code from the address bar; it works only once anyway.
    window.history.replaceState(null, '', `/social/accounts/facebook${params.get('simulated') === '1' ? '?simulated=1' : ''}`);
    api<{ data: LoginSelection }>('/social/accounts/facebook/callback', { method: 'POST', json: { code, state } })
      .then((r) => {
        setSelection(r.data);
        setChosen(
          r.data.pages.flatMap((p) => [
            ...(p.alreadyConnected ? [] : [`FACEBOOK_PAGE:${p.id}`]),
            ...(p.instagram && !p.instagram.alreadyConnected ? [`INSTAGRAM:${p.instagram.id}`] : []),
          ]),
        );
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not finish Facebook Login'));
  }, [params]);

  const toggle = (k: string) => setChosen((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]));

  async function connect() {
    if (!selection) return;
    setBusy(true);
    setError(null);
    try {
      const accounts: Choice[] = chosen.map((k) => {
        const [platform, externalId] = k.split(':') as [Choice['platform'], string];
        return { platform, externalId };
      });
      await api<{ data: SocialAccount[] }>('/social/accounts/connect', { method: 'POST', json: { selectionId: selection.selectionId, accounts } });
      router.push('/social/accounts');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not connect the accounts');
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="space-y-3">
        <Alert>{error}</Alert>
        <Link href="/social/accounts" className="text-sm underline">
          Back to accounts
        </Link>
      </div>
    );
  }
  if (!selection) return <Spinner />;
  if (selection.pages.length === 0) {
    return (
      <Alert tone="warning">
        Facebook did not share any Pages. Sign in again and, when Facebook asks, choose the Pages to share.{' '}
        <Link href="/social/accounts" className="underline">
          Back to accounts
        </Link>
      </Alert>
    );
  }
  return (
    <Card>
      {simulated && (
        <Alert tone="warning">Simulated sign-in: no Facebook account was used, and these are test accounts. Nothing will be posted to Facebook or Instagram.</Alert>
      )}
      {selection.missingPermissions.length > 0 && (
        <Alert tone="warning">
          Facebook did not grant {selection.missingPermissions.join(', ')}. Accounts that need it cannot publish until you sign in again and allow it.
        </Alert>
      )}
      <fieldset className="mt-2">
        <legend className="mb-2 text-sm font-semibold text-slate-900">Choose accounts to connect</legend>
        <ul className="space-y-2">
          {selection.pages.map((p) => (
            <li key={p.id} className="text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" disabled={p.alreadyConnected} checked={chosen.includes(`FACEBOOK_PAGE:${p.id}`)} onChange={() => toggle(`FACEBOOK_PAGE:${p.id}`)} />
                {p.name} <span className="text-slate-500">· Facebook Page{p.alreadyConnected && ' · already connected'}</span>
              </label>
              {p.instagram && (
                <label className="ml-6 mt-1 flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={p.instagram.alreadyConnected}
                    checked={chosen.includes(`INSTAGRAM:${p.instagram.id}`)}
                    onChange={() => toggle(`INSTAGRAM:${p.instagram!.id}`)}
                  />
                  {p.instagram.username ? `@${p.instagram.username}` : (p.instagram.name ?? 'Instagram account')}{' '}
                  <span className="text-slate-500">· Instagram{p.instagram.alreadyConnected && ' · already connected'}</span>
                </label>
              )}
            </li>
          ))}
        </ul>
      </fieldset>
      <p className="mt-3 text-xs text-slate-500">This choice expires in {Math.round(selection.expiresInSeconds / 60)} minutes.</p>
      <div className="mt-3 flex gap-2">
        <Button busy={busy} disabled={chosen.length === 0} onClick={() => void connect()}>
          Connect {chosen.length || ''}
        </Button>
        <Link href="/social/accounts" className="rounded-md border border-slate-300 px-3 py-2 text-sm">
          Cancel
        </Link>
      </div>
    </Card>
  );
}

export default function FacebookReturnPage() {
  return (
    <>
      <PageHeader title="Connect Facebook and Instagram" />
      <SocialTabs />
      <Suspense fallback={<Spinner />}>
        <FacebookReturn />
      </Suspense>
    </>
  );
}
