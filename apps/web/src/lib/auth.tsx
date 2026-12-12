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
}

interface AuthState {
  status: 'loading' | 'authenticated' | 'anonymous';
  me: Me | null;
  can: (permission: string) => boolean;
  login: (email: string, password: string) => Promise<void>;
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
        const s = await api<Session>('/auth/login', { method: 'POST', json: { email, password } });
        setAccessToken(s.accessToken);
        await loadMe();
      },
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
