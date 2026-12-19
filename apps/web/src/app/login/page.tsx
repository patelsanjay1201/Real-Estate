'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { MfaChallenge, useAuth } from '@/lib/auth';

const SEND_LABEL = { email: 'Email me a code', sms: 'Text me a code' } as const;

function LoginForm() {
  const { login, verifyMfa, status } = useAuth();
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mfaToken = challenge?.mfaToken ?? null;
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next');
  const target = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (status === 'authenticated') router.replace(target);
  }, [status, router, target]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      if (mfaToken) {
        await verifyMfa(mfaToken, String(form.get('code')).trim());
      } else {
        const next = await login(String(form.get('email')), String(form.get('password')));
        if (next) setChallenge(next);
      }
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'MFA_CHALLENGE_INVALID') setChallenge(null);
      setError(err instanceof ApiError ? err.message : 'Could not reach the server');
    } finally {
      setBusy(false);
    }
  }

  async function sendCode(method: 'email' | 'sms') {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ sentTo: string; delivered: boolean }>('/auth/mfa/send', {
        method: 'POST',
        json: { mfaToken: challenge.mfaToken, method },
      });
      setNotice(
        r.delivered
          ? `We sent a code to ${r.sentTo}. It works for 10 minutes.`
          : `The code was written to the server log only (development mode). Nothing was sent to ${r.sentTo}.`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'MFA_CHALLENGE_INVALID') setChallenge(null);
      setError(err instanceof ApiError ? err.message : 'Could not reach the server');
    } finally {
      setBusy(false);
    }
  }

  if (challenge) {
    const sendable = challenge.methods.filter((m): m is { method: 'email' | 'sms'; to: string | null } => m.method !== 'totp');
    const hasApp = challenge.methods.some((m) => m.method === 'totp');
    const hint = [hasApp ? 'the 6-digit code from your authenticator app' : null, sendable.length ? 'a code we send you' : null, 'one of your recovery codes']
      .filter(Boolean)
      .join(', or ');
    return (
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <Alert>{error}</Alert>}
        {notice && (
          <p role="status" className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">
            {notice}
          </p>
        )}
        {sendable.length > 0 && (
          <div className="space-y-2">
            {sendable.map((m) => (
              <Button key={m.method} type="button" variant="secondary" className="w-full" disabled={busy} onClick={() => sendCode(m.method)}>
                {SEND_LABEL[m.method]}
                {m.to ? ` (${m.to})` : ''}
              </Button>
            ))}
          </div>
        )}
        <Field label="Authentication code" htmlFor="code" hint={`Enter ${hint}.`}>
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required maxLength={16} />
        </Field>
        <Button type="submit" busy={busy} className="w-full">
          Verify
        </Button>
        <p className="text-center text-sm">
          <button
            type="button"
            className="text-slate-600 underline hover:text-slate-900"
            onClick={() => {
              setChallenge(null);
              setError(null);
              setNotice(null);
            }}
          >
            Start again
          </button>
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {error && <Alert>{error}</Alert>}
      <Field label="Email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Button type="submit" busy={busy} className="w-full">
        Sign in
      </Button>
      <p className="text-center text-sm">
        <Link href="/forgot-password" className="text-slate-600 underline hover:text-slate-900">
          Forgot your password?
        </Link>
      </p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="mb-1 text-xl font-semibold">Sign in</h1>
        <p className="mb-6 text-sm text-slate-500">Real Estate OS</p>
        <Suspense>
          <LoginForm />
        </Suspense>
      </div>
    </div>
  );
}
