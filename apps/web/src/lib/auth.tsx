'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, refreshSession, Session, setAccessToken } from './api';

export interface Me {
  user: { id: string; email: string; fullName: string };
  activeOrganizationId: string;
  membershipId: string;
  permissions: string[];
  scope: string;
  organizations: { id: string; name: string; slug: string; timezone: string }[];
  /** required and not enabled: everything except Account security is closed until it is set up. */
  mfa: { enabled: boolean; required: boolean };
}

/** The password was right and the account uses two-step sign-in: a code is needed next. */
export interface MfaChallenge {
  mfaRequired: true;
  mfaToken: string;
  expiresIn: number;
  /** The methods this account can use here; `to` is a masked email or phone for code methods. */
  methods: { method: 'totp' | 'email' | 'sms'; to: string | null }[];
}

interface AuthState {
  status: 'loading' | 'authenticated' | 'anonymous';
  me: Me | null;
  can: (permission: string) => boolean;
  /** Resolves to a challenge token when the account needs a code; then call verifyMfa. */
  login: (email: string, password: string) => Promise<MfaChallenge | null>;
  verifyMfa: (mfaToken: string, code: string) => Promise<void>;
  reload: () => Promise<void>;
  logout: () => Promise<void>;
  switchOrganization: (organizationId: string) => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthState['status']>('loading');
  const [me, setMe] = useState<Me | null>(null);

  const loadMe = useCallback(async () => {
    const m = await api<Me>('/me');
    setMe(m);
    setStatus('authenticated');
  }, []);

  useEffect(() => {
    void refreshSession().then((s) => (s ? loadMe() : setStatus('anonymous')));
  }, [loadMe]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      me,
      can: (p) => !!me?.permissions.includes(p),
      login: async (email, password) => {
        const s = await api<Session | MfaChallenge>('/auth/login', { method: 'POST', json: { email, password } });
        if ('mfaRequired' in s) return s;
        setAccessToken(s.accessToken);
        await loadMe();
        return null;
      },
      verifyMfa: async (mfaToken, code) => {
        const s = await api<Session>('/auth/mfa/verify', { method: 'POST', json: { mfaToken, code } });
        setAccessToken(s.accessToken);
        await loadMe();
      },
      reload: loadMe,
      logout: async () => {
        await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
        setAccessToken(null);
        setMe(null);
        setStatus('anonymous');
      },
      switchOrganization: async (organizationId) => {
        const s = await api<Session>('/me/switch-organization', { method: 'POST', json: { organizationId } });
        setAccessToken(s.accessToken);
        await loadMe();
      },
    }),
    [status, me, loadMe],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
