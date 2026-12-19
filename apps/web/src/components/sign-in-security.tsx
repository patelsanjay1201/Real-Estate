'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

type Method = 'totp' | 'email' | 'sms';
interface Settings {
  methods: { method: Method; label: string; enabled: boolean; works: boolean; notConnected: string | null }[];
  requiredRoleKeys: string[];
  customized: boolean;
  roles: { key: string; name: string; isSystem: boolean }[];
}

const HELP: Record<Method, string> = {
  totp: 'Free. Members scan a QR code with Google Authenticator, Microsoft Authenticator or similar.',
  email: 'Free. A 6-digit code is emailed at each sign-in.',
  sms: 'A code by SMS or WhatsApp. Each message is charged by the provider.',
};

/** Organization settings: which two-step sign-in methods members may use, and which roles must use one. */
export function SignInSecurity({ editable }: { editable: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [methods, setMethods] = useState<Method[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const show = useCallback((s: Settings) => {
    setSettings(s);
    setMethods(s.methods.filter((m) => m.enabled).map((m) => m.method));
    setRoles(s.requiredRoleKeys);
  }, []);

  useEffect(() => {
    const t = setTimeout(
      () =>
        void api<{ data: Settings }>('/organization/security').then(
          (r) => show(r.data),
          (e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load the sign-in settings'),
        ),
      0,
    );
    return () => clearTimeout(t);
  }, [show]);

  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const r = await api<{ data: Settings }>('/organization/security', { method: 'PATCH', json: { methods, requiredRoleKeys: roles } });
      show(r.data);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="font-semibold">Sign-in security</h2>
      <p className="mb-4 text-sm text-slate-500">
        Choose how members prove it is them after their password, and which roles must do so. Recovery codes always work as a backup.
      </p>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {!settings && !error && <Spinner />}
      {settings && (
        <form onSubmit={save} className="space-y-5">
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-slate-800">Methods members may use</legend>
            <ul className="space-y-2">
              {settings.methods.map((m) => (
                <li key={m.method} className="flex items-start gap-2">
                  <input
                    id={`method-${m.method}`}
                    type="checkbox"
                    className="mt-1"
                    checked={methods.includes(m.method)}
                    disabled={!editable}
                    onChange={() => setMethods(toggle(methods, m.method))}
                  />
                  <label htmlFor={`method-${m.method}`} className="text-sm">
                    <span className="font-medium">{m.label}</span>
                    {!m.works && (
                      <span className="ml-2">
                        <Badge tone="amber">Not connected</Badge>
                      </span>
                    )}
                    <span className="block text-slate-500">
                      {HELP[m.method]}
                      {m.notConnected && ` Not available yet: ${m.notConnected}.`}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-slate-800">Roles that must use two-step sign-in</legend>
            {!settings.customized && (
              <p className="mb-2 text-sm text-slate-500">These are the server defaults until you save your own choice.</p>
            )}
            <ul className="grid gap-1 sm:grid-cols-2">
              {settings.roles.map((r) => (
                <li key={r.key} className="flex items-center gap-2 text-sm">
                  <input
                    id={`role-${r.key}`}
                    type="checkbox"
                    checked={roles.includes(r.key)}
                    disabled={!editable}
                    onChange={() => setRoles(toggle(roles, r.key))}
                  />
                  <label htmlFor={`role-${r.key}`}>{r.name}</label>
                </li>
              ))}
            </ul>
          </fieldset>
          {editable && (
            <div className="flex items-center gap-3">
              <Button type="submit" busy={busy} disabled={methods.length === 0}>
                Save sign-in settings
              </Button>
              {methods.length === 0 && <span className="text-sm text-slate-500">Choose at least one method.</span>}
              {saved && (
                <span role="status" className="text-sm text-emerald-700">
                  Saved
                </span>
              )}
            </div>
          )}
        </form>
      )}
    </Card>
  );
}
