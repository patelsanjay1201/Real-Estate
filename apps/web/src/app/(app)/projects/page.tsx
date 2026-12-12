'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { label, Project, PROJECT_STATUSES } from '@/lib/inventory';

const tone = { PLANNED: 'neutral', PRE_LAUNCH: 'amber', LAUNCHED: 'green', READY_TO_MOVE: 'green', COMPLETED: 'neutral' } as const;

export default function ProjectsPage() {
  const { can } = useAuth();
  const [rows, setRows] = useState<Project[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '25' });
        if (q) params.set('q', q);
        if (status) params.set('status', status);
        if (after) params.set('cursor', after);
        const page = await api<Page<Project>>(`/projects?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.hasMore ? page.page.nextCursor : null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load projects');
      } finally {
        setLoading(false);
      }
    },
    [q, status],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      <PageHeader
        title="Projects"
        description="Real estate projects and their unit inventory."
        actions={can('project:manage') && <Button onClick={() => setShowCreate((v) => !v)}>{showCreate ? 'Close' : 'New project'}</Button>}
      />
      {showCreate && (
        <CreateProject
          onDone={() => {
            setShowCreate(false);
            void load();
          }}
        />
      )}

      <div className="mb-4 flex flex-wrap gap-3">
        <div className="w-64">
          <label htmlFor="q" className="sr-only">Search</label>
          <Input id="q" placeholder="Search name or city" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="w-48">
          <label htmlFor="status" className="sr-only">Status</label>
          <Select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {PROJECT_STATUSES.map((s) => (
              <option key={s} value={s}>{label(s)}</option>
            ))}
          </Select>
        </div>
      </div>

      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      {!loading && rows.length === 0 && !error ? (
        <EmptyState title="No projects yet">{can('project:manage') ? 'Create your first project to start adding inventory.' : 'Projects will appear here once they are added.'}</EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((p) => (
            <Link key={p.id} href={`/projects/${p.id}`} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm transition hover:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-semibold text-slate-900">{p.name}</h2>
                <Badge tone={tone[p.status]}>{label(p.status)}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-500">{[p.locality, p.city].filter(Boolean).join(', ')}</p>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-slate-600">
                <div><dt className="text-slate-400">RERA</dt><dd>{p.reraNumber ?? '—'}</dd></div>
                <div><dt className="text-slate-400">Possession</dt><dd>{p.possessionDate ?? '—'}</dd></div>
              </dl>
            </Link>
          ))}
        </div>
      )}
      <div className="mt-4 flex justify-center">
        {loading ? <Spinner /> : cursor && <Button variant="secondary" onClick={() => void load(cursor)}>Load more</Button>}
      </div>
    </>
  );
}

function CreateProject({ onDone }: { onDone: () => void }) {
  const [companies, setCompanies] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ data: { id: string; name: string }[] }>('/companies')
      .then((r) => setCompanies(r.data))
      .catch(() => setError('Could not load companies'));
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const opt = (k: string) => (f.get(k) as string) || undefined;
    setBusy(true);
    setError(null);
    try {
      await api('/projects', {
        method: 'POST',
        json: {
          companyId: f.get('companyId'),
          name: f.get('name'),
          city: f.get('city'),
          locality: opt('locality'),
          reraNumber: opt('reraNumber'),
          status: f.get('status'),
          possessionDate: opt('possessionDate'),
        },
      });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the project');
    } finally {
      setBusy(false);
    }
  }

  if (companies && companies.length === 0) {
    return (
      <div className="mb-6">
        <Alert tone="info">Add a company under <Link className="underline" href="/organization">Organization</Link> first; every project belongs to a company.</Alert>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="mb-6 grid gap-4 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-3">
      {error && <div className="sm:col-span-2 lg:col-span-3"><Alert>{error}</Alert></div>}
      <Field label="Project name" htmlFor="name"><Input id="name" name="name" required minLength={2} maxLength={120} /></Field>
      <Field label="Company" htmlFor="companyId">
        <Select id="companyId" name="companyId" required defaultValue="">
          <option value="" disabled>{companies ? 'Choose a company' : 'Loading…'}</option>
          {companies?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
      <Field label="Status" htmlFor="status">
        <Select id="status" name="status" defaultValue="PLANNED">
          {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </Select>
      </Field>
      <Field label="City" htmlFor="city"><Input id="city" name="city" required minLength={2} /></Field>
      <Field label="Locality" htmlFor="locality"><Input id="locality" name="locality" /></Field>
      <Field label="RERA number" htmlFor="reraNumber"><Input id="reraNumber" name="reraNumber" /></Field>
      <Field label="Possession date" htmlFor="possessionDate"><Input id="possessionDate" name="possessionDate" type="date" /></Field>
      <div className="flex items-end sm:col-span-2 lg:col-span-2"><Button type="submit" busy={busy}>Create project</Button></div>
    </form>
  );
}
