'use client';

import { useEffect, useState } from 'react';
import { Alert, Badge, Card, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

interface Role { id: string; key: string; name: string; scope: string; isSystem: boolean; permissions: string[] }

export default function RolesPage() {
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ data: Role[] }>('/roles').then((r) => setRoles(r.data)).catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load roles'));
  }, []);

  return (
    <>
      <PageHeader title="Roles" description="What each role can do, and how much data it sees." />
      {error && <Alert>{error}</Alert>}
      {!roles && !error && <Spinner />}
      <div className="grid gap-4 md:grid-cols-2">
        {roles?.map((r) => (
          <Card key={r.id}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-medium">{r.name}</h2>
              <div className="flex gap-1">
                <Badge>{r.scope.toLowerCase()}</Badge>
                {r.isSystem && <Badge tone="amber">system</Badge>}
              </div>
            </div>
            <p className="mt-2 text-sm text-slate-600">{r.permissions.length ? r.permissions.join(', ') : 'No permissions yet'}</p>
          </Card>
        ))}
      </div>
    </>
  );
}
