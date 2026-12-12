'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

function AcceptForm() {
  const token = useSearchParams().get('token') ?? '';
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get('password'));
    if (password !== String(form.get('confirm'))) return setError('Passwords do not match');
    setBusy(true);
    setError(null);
    try {
      await api('/invitations/accept', { method: 'POST', json: { token, password } });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server');
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <Alert>This link is missing its invitation token.</Alert>;
  if (done)
    return (
      <Alert tone="success">
        You have joined. <Link href="/login" className="underline">Sign in</Link>
      </Alert>
    );
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <Field label="Password" htmlFor="password" hint="At least 12 characters. If you already have an account, use your existing password.">
        <Input id="password" name="password" type="password" minLength={12} autoComplete="new-password" required />
      </Field>
      <Field label="Confirm password" htmlFor="confirm">
        <Input id="confirm" name="confirm" type="password" minLength={12} autoComplete="new-password" required />
      </Field>
      <Button type="submit" busy={busy} className="w-full">
        Join organization
      </Button>
    </form>
  );
}

export default function AcceptInvitationPage() {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="mb-6 text-xl font-semibold">Accept invitation</h1>
        <Suspense>
          <AcceptForm />
        </Suspense>
      </div>
    </div>
  );
}
