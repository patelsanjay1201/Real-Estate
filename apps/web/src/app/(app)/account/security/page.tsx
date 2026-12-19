'use client';

import QRCode from 'qrcode';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

type Method = 'totp' | 'email' | 'sms';
interface MethodStatus {
  method: Method;
  label: string;
  /** The organization lets members use it. */
  allowed: boolean;
  /** The server can deliver it. */
  works: boolean;
  enabled: boolean;
  to: string | null;
}
interface MfaStatus {
  enabled: boolean;
  required: boolean;
  recoveryCodesLeft: number;
  methods: MethodStatus[];
}

const message = (err: unknown) => (err instanceof ApiError ? err.message : 'Could not reach the server');
const sentNotice = (r: { sentTo: string; delivered: boolean }) =>
  r.delivered ? `We sent a code to ${r.sentTo}. It works for 10 minutes.` : `Development mode: the code is in the server log. Nothing was sent to ${r.sentTo}.`;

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

function AppSetup({ onEnabled }: { onEnabled: (codes: string[] | null) => void }) {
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
      const res = await api<{ recoveryCodes: string[] | null }>('/me/mfa/enable', { method: 'POST', json: { code } });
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
          Set up the authenticator app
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

/** Email or SMS: send a code, then confirm it. */
function CodeSetup({ method, email, onEnabled }: { method: 'email' | 'sms'; email: string; onEnabled: (codes: string[] | null) => void }) {
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const phone = method === 'sms' ? String(new FormData(e.currentTarget).get('phone')).trim() : undefined;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ sentTo: string; delivered: boolean }>(`/me/mfa/${method}/setup`, {
        method: 'POST',
        json: method === 'sms' ? { phone } : undefined,
      });
      setSent(sentNotice(r));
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
      const res = await api<{ recoveryCodes: string[] | null }>(`/me/mfa/${method}/enable`, { method: 'POST', json: { code } });
      onEnabled(res.recoveryCodes);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const id = `${method}-setup`;
  return (
    <div className="space-y-3">
      {error && <Alert>{error}</Alert>}
      <form onSubmit={send} className="space-y-3">
        {method === 'email' ? (
          <p className="text-sm text-slate-600">We will send a 6-digit code to {email} each time you sign in.</p>
        ) : (
          <Field label="Mobile number" htmlFor={`${id}-phone`} hint="Codes arrive by text message or WhatsApp, depending on how your company set it up.">
            <Input id={`${id}-phone`} name="phone" type="tel" autoComplete="tel" required maxLength={25} className="max-w-xs" />
          </Field>
        )}
        <Button type="submit" variant="secondary" busy={busy && !sent}>
          {sent ? 'Send a new code' : 'Send a code'}
        </Button>
      </form>
      {sent && (
        <form onSubmit={confirm} className="space-y-3">
          <p role="status" className="text-sm text-emerald-800">
            {sent}
          </p>
          <Field label="Code" htmlFor={`${id}-code`}>
            <Input id={`${id}-code`} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required className="max-w-40" />
          </Field>
          <Button type="submit" busy={busy}>
            Turn on
          </Button>
        </form>
      )}
    </div>
  );
}

/** A code field for confirming a change, with buttons to get a code by email or SMS when those are on. */
function ConfirmCode({ id, label, status }: { id: string; label: string; status: MfaStatus }) {
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sendable = status.methods.filter((m) => m.enabled && m.works && m.method !== 'totp');

  async function send(method: Method) {
    setError(null);
    try {
      setNotice(sentNotice(await api<{ sentTo: string; delivered: boolean }>('/me/mfa/send-code', { method: 'POST', json: { method } })));
    } catch (err) {
      setError(message(err));
    }
  }

  return (
    <div className="space-y-2">
      <Field label={label} htmlFor={id}>
        <Input id={id} name="code" autoComplete="one-time-code" maxLength={16} required className="max-w-xs" />
      </Field>
      {sendable.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {sendable.map((m) => (
            <Button key={m.method} type="button" variant="secondary" onClick={() => void send(m.method)}>
              {m.method === 'email' ? 'Email me a code' : 'Text me a code'}
            </Button>
          ))}
        </div>
      )}
      {notice && (
        <p role="status" className="text-sm text-emerald-800">
          {notice}
        </p>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

function TurnOff({ method, status, onDone }: { method: MethodStatus; status: MfaStatus; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api('/me/mfa/disable', {
        method: 'POST',
        json: { method: method.method, password: String(form.get('password')), code: String(form.get('code')).trim() },
      });
      onDone();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Turn off
      </Button>
    );
  const id = `off-${method.method}`;
  return (
    <form onSubmit={submit} className="space-y-3 rounded-md border border-slate-200 p-3">
      {error && <Alert>{error}</Alert>}
      <Field label="Password" htmlFor={`${id}-password`}>
        <Input id={`${id}-password`} name="password" type="password" autoComplete="current-password" required className="max-w-xs" />
      </Field>
      <ConfirmCode id={`${id}-code`} label="A sign-in code or a recovery code" status={status} />
      <div className="flex gap-2">
        <Button type="submit" variant="danger" busy={busy}>
          Turn off {method.label.toLowerCase()}s
        </Button>
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Recovery({ status, onCodes }: { status: MfaStatus; onCodes: (codes: string[]) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function regenerate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code')).trim();
    setBusy(true);
    setError(null);
    try {
      onCodes((await api<{ recoveryCodes: string[] }>('/me/mfa/recovery-codes', { method: 'POST', json: { code } })).recoveryCodes);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={regenerate} className="space-y-3">
      <h3 className="text-sm font-semibold text-slate-800">Recovery codes</h3>
      <p className="text-sm text-slate-600">
        {status.recoveryCodesLeft} of 10 left.{status.recoveryCodesLeft <= 3 && ' Make new ones soon.'} Making new codes stops the old ones.
      </p>
      {error && <Alert>{error}</Alert>}
      <ConfirmCode id="recovery-code" label="A sign-in code" status={status} />
      <Button type="submit" variant="secondary" busy={busy}>
        Make new recovery codes
      </Button>
    </form>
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

  async function changed(newCodes?: string[] | null) {
    setCodes(newCodes ?? null);
    await load();
    if (!newCodes) await reload();
  }

  const shown = status?.methods.filter((m) => m.allowed || m.enabled) ?? [];
  return (
    <div className="space-y-6">
      <PageHeader title="Account security" description={me?.user.email} />
      {me?.mfa.required && !me.mfa.enabled && !codes && (
        <Alert tone="info">Your role requires two-step sign-in. Turn on one of the methods below to continue using Real Estate OS.</Alert>
      )}
      <Card className="max-w-2xl space-y-4 p-6">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-semibold text-slate-900">Two-step sign-in</h2>
          {status && (status.enabled ? <Badge tone="green">On</Badge> : <Badge tone="amber">Off</Badge>)}
        </div>
        {error && <Alert>{error}</Alert>}
        {!status && !error && <Spinner />}
        {codes ? (
          <RecoveryCodes
            codes={codes}
            onDone={() => {
              setCodes(null);
              void reload();
            }}
          />
        ) : (
          status && (
            <>
              {shown.length === 0 && <p className="text-sm text-slate-600">Your organization has not chosen any two-step sign-in methods.</p>}
              <ul className="divide-y divide-slate-200">
                {shown.map((m) => (
                  <li key={m.method} className="space-y-3 py-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-800">{m.label}</h3>
                      {m.enabled ? <Badge tone="green">On</Badge> : <Badge tone="neutral">Off</Badge>}
                      {!m.works && <Badge tone="amber">Not connected</Badge>}
                      {m.enabled && m.to && <span className="text-sm text-slate-500">{m.to}</span>}
                    </div>
                    {m.enabled ? (
                      <TurnOff method={m} status={status} onDone={() => void changed()} />
                    ) : !m.works ? (
                      <p className="text-sm text-slate-600">This server cannot deliver it yet. Ask your administrator.</p>
                    ) : m.method === 'totp' ? (
                      <AppSetup onEnabled={(c) => void changed(c)} />
                    ) : (
                      <CodeSetup method={m.method} email={me?.user.email ?? ''} onEnabled={(c) => void changed(c)} />
                    )}
                  </li>
                ))}
              </ul>
              {status.enabled && <Recovery status={status} onCodes={(c) => setCodes(c)} />}
            </>
          )
        )}
      </Card>
    </div>
  );
}
