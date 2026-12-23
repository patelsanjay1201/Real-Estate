'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { partnerApi, savePartnerSession } from '@/lib/partner-portal';

function PartnerLoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [organization, setOrganization] = useState(params.get('org') ?? '');
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function sendCode(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await partnerApi<{ data: { message: string } }>('/auth/request-code', { method: 'POST', json: { organization, email } });
      setNotice(`${r.data.message} The code works for 10 minutes.`);
      setStep('code');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server');
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code') ?? '').trim();
    setBusy(true);
    setError(null);
    try {
      const r = await partnerApi<{ data: { accessToken: string; expiresAt: string } }>('/auth/verify', {
        method: 'POST',
        json: { organization, email, code },
      });
      savePartnerSession({ ...r.data, organization });
      router.replace('/partner');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server');
    } finally {
      setBusy(false);
    }
  }

  if (step === 'code') {
    return (
      <form onSubmit={verify} className="space-y-4" noValidate>
        {notice && <Alert tone="info">{notice}</Alert>}
        {error && <Alert>{error}</Alert>}
        <Field label="Sign-in code" htmlFor="code" hint={`Sent to ${email}`}>
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus />
        </Field>
        <Button type="submit" busy={busy} className="w-full">
          Sign in
        </Button>
        <div className="flex justify-between text-sm">
          <button type="button" className="text-slate-600 underline" onClick={() => setStep('email')}>
            Use another email
          </button>
          <button type="button" className="text-slate-600 underline" disabled={busy} onClick={() => void sendCode()}>
            Send a new code
          </button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={sendCode} className="space-y-4" noValidate>
      {error && <Alert>{error}</Alert>}
      {!params.get('org') && (
        <Field label="Developer code" htmlFor="org" hint="It is in the link your developer sent you">
          <Input id="org" value={organization} onChange={(e) => setOrganization(e.target.value)} required />
        </Field>
      )}
      <Field label="Email" htmlFor="email">
        <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </Field>
      <Button type="submit" busy={busy} className="w-full" disabled={!organization || !email}>
        Email me a sign-in code
      </Button>
    </form>
  );
}

export default function PartnerLoginPage() {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="mb-1 text-xl font-semibold">Channel partner portal</h1>
        <p className="mb-6 text-sm text-slate-500">Register customers and follow them and your commissions.</p>
        <Suspense>
          <PartnerLoginForm />
        </Suspense>
      </div>
    </div>
  );
}
