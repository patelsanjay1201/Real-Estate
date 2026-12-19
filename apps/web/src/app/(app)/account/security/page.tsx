'use client';

import QRCode from 'qrcode';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface MfaStatus {
  available: boolean;
  enabled: boolean;
  enabledAt: string | null;
  required: boolean;
  recoveryCodesLeft: number;
}

const message = (err: unknown) => (err instanceof ApiError ? err.message : 'Could not reach the server');

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="space-y-3">
      <Alert tone="info">
        Save these recovery codes somewhere safe, such as a password manager. Each one signs you in once if you lose your phone. They are
        shown only now.
      </Alert>
      <ul className="grid grid-cols-2 gap-2 rounded-md bg-slate-50 p-3 font-mono text-sm" aria-label="Recovery codes">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>
          Copy codes
        </Button>
        <Button type="button" onClick={onDone}>
          I have saved them
        </Button>
      </div>
    </div>
  );
}

function Setup({ onEnabled }: { onEnabled: (codes: string[]) => void }) {
  const [secret, setSecret] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const s = await api<{ secret: string; otpauthUrl: string }>('/me/mfa/setup', { method: 'POST' });
      setSecret(s);
      setQr(await QRCode.toDataURL(s.otpauthUrl, { margin: 1, width: 192 }));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code')).trim();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ recoveryCodes: string[] }>('/me/mfa/enable', { method: 'POST', json: { code } });
      onEnabled(res.recoveryCodes);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  if (!secret)
    return (
      <div className="space-y-3">
        {error && <Alert>{error}</Alert>}
        <p className="text-sm text-slate-600">
          You will need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or 1Password.
        </p>
        <Button type="button" busy={busy} onClick={() => void start()}>
          Set up two-step sign-in
        </Button>
      </div>
    );

  return (
    <form onSubmit={confirm} className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-700">
        <li>
          Scan this QR code with your authenticator app.
          {/* eslint-disable-next-line @next/next/no-img-element -- a generated data URL, nothing to optimize */}
          {qr && <img src={qr} alt="QR code for your authenticator app" width={192} height={192} className="mt-2 rounded border border-slate-200" />}
          <p className="mt-2">
            Cannot scan? Enter this key instead: <code className="break-all rounded bg-slate-100 px-1 py-0.5 font-mono">{secret.secret}</code>
          </p>
        </li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <Field label="Code from the app" htmlFor="code">
        <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required className="max-w-40" />
      </Field>
      <Button type="submit" busy={busy}>
        Turn on
      </Button>
    </form>
  );
}

function Manage({ status, onChanged }: { status: MfaStatus; onChanged: (codes?: string[]) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'codes' | 'disable' | null>(null);

  async function regenerate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code')).trim();
    setBusy('codes');
    setError(null);
    try {
      const res = await api<{ recoveryCodes: string[] }>('/me/mfa/recovery-codes', { method: 'POST', json: { code } });
      onChanged(res.recoveryCodes);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  async function disable(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy('disable');
    setError(null);
    try {
      await api('/me/mfa/disable', { method: 'POST', json: { password: String(form.get('password')), code: String(form.get('disableCode')).trim() } });
      onChanged();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">
        {status.recoveryCodesLeft} of 10 recovery codes left.{status.recoveryCodesLeft <= 3 && ' Make new ones soon.'}
      </p>
      <form onSubmit={regenerate} className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-800">New recovery codes</h3>
        <p className="text-sm text-slate-600">Makes ten new codes. The old ones stop working.</p>
        <Field label="Code from the app" htmlFor="code">
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required className="max-w-40" />
        </Field>
        <Button type="submit" variant="secondary" busy={busy === 'codes'}>
          Make new recovery codes
        </Button>
      </form>
      {status.required ? (
        <p className="text-sm text-slate-600">Your role requires two-step sign-in, so it cannot be turned off.</p>
      ) : (
        <form onSubmit={disable} className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-800">Turn off two-step sign-in</h3>
          <Field label="Password" htmlFor="password">
            <Input id="password" name="password" type="password" autoComplete="current-password" required className="max-w-xs" />
          </Field>
          <Field label="Code from the app or a recovery code" htmlFor="disableCode">
            <Input id="disableCode" name="disableCode" autoComplete="one-time-code" maxLength={16} required className="max-w-xs" />
          </Field>
          <Button type="submit" variant="danger" busy={busy === 'disable'}>
            Turn off
          </Button>
        </form>
      )}
    </div>
  );
}

export default function AccountSecurityPage() {
  const { me, reload } = useAuth();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  const load = useCallback(
    () =>
      api<MfaStatus>('/me/mfa').then(
        (s) => {
          setStatus(s);
          setError(null);
        },
        (err: unknown) => setError(message(err)),
      ),
    [],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  async function changed(newCodes?: string[]) {
    setCodes(newCodes ?? null);
    await load();
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Account security" description={me?.user.email} />
      {me?.mfa.required && !me.mfa.enabled && !codes && (
        <Alert tone="info">Your role requires two-step sign-in. Set it up to continue using Real Estate OS.</Alert>
      )}
      <Card className="max-w-2xl space-y-4 p-6">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-semibold text-slate-900">Two-step sign-in</h2>
          {status && (status.enabled ? <Badge tone="green">On</Badge> : <Badge tone="amber">Off</Badge>)}
        </div>
        {error && <Alert>{error}</Alert>}
        {!status && !error && <Spinner />}
        {status && !status.available && (
          <Alert tone="info">Two-step sign-in is not available on this server yet: SECRETS_KEY is not set. Ask your administrator.</Alert>
        )}
        {codes ? (
          <RecoveryCodes
            codes={codes}
            onDone={() => {
              setCodes(null);
              void reload();
            }}
          />
        ) : (
          status?.available &&
          (status.enabled ? <Manage status={status} onChanged={(c) => void changed(c)} /> : <Setup onEnabled={(c) => void changed(c)} />)
        )}
      </Card>
    </div>
  );
}
