'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { InventoryTab } from '@/components/inventory/inventory-tab';
import { PriceListsTab } from '@/components/inventory/price-lists-tab';
import { SetupTab } from '@/components/inventory/setup-tab';
import { Alert, Badge, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { label, Project, ProjectData, PROJECT_STATUSES, Tower, Unit, UnitType } from '@/lib/inventory';

const TABS = [
  { key: 'inventory', label: 'Inventory', permission: 'unit:read' },
  { key: 'price-lists', label: 'Price lists', permission: 'price:read' },
  { key: 'setup', label: 'Setup', permission: 'project:read' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

/** Loads every unit in the project, page by page (the API caps a page at 200). */
async function loadAllUnits(projectId: string): Promise<Unit[]> {
  const out: Unit[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ projectId, limit: '200' });
    if (cursor) params.set('cursor', cursor);
    const page: { data: Unit[]; page: { nextCursor: string | null; hasMore: boolean } } = await api(`/units?${params}`);
    out.push(...page.data);
    cursor = page.page.hasMore ? page.page.nextCursor : null;
  } while (cursor && out.length < 20000);
  return out;
}

export default function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useAuth();
  const [data, setData] = useState<ProjectData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tabs = TABS.filter((t) => can(t.permission));
  const [tab, setTab] = useState<TabKey>(tabs[0]?.key ?? 'setup');

  const reload = useCallback(async () => {
    try {
      const [project, towers, unitTypes, units, org] = await Promise.all([
        api<{ data: Project }>(`/projects/${id}`),
        api<{ data: Tower[] }>(`/projects/${id}/towers`),
        api<{ data: UnitType[] }>(`/projects/${id}/unit-types`),
        can('unit:read') ? loadAllUnits(id) : Promise.resolve([]),
        api<{ data: { currency: string } }>('/organization').catch(() => ({ data: { currency: 'INR' } })),
      ]);
      setData({ project: project.data, towers: towers.data, unitTypes: unitTypes.data, units, currency: org.data.currency });
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the project');
    }
  }, [id, can]);

  useEffect(() => {
    // Fetch on mount and when the id changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  async function changeStatus(status: string) {
    if (!data) return;
    setNotice(null);
    try {
      await api(`/projects/${id}`, { method: 'PATCH', json: { status } });
      await reload();
      setNotice(`Status changed to ${label(status)}.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not change the status');
    }
  }

  if (error && !data) return <Alert>{error}</Alert>;
  if (!data) return <div className="flex justify-center p-10"><Spinner /></div>;
  const { project } = data;
  const current = PROJECT_STATUSES.indexOf(project.status);

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-2 text-sm text-slate-500">
        <Link href="/projects" className="hover:underline">Projects</Link> / <span className="text-slate-700">{project.name}</span>
      </nav>
      <PageHeader
        title={project.name}
        description={[project.locality, project.city, project.reraNumber && `RERA ${project.reraNumber}`].filter(Boolean).join(' · ')}
        actions={
          can('project:manage') ? (
            <div className="w-48">
              <label htmlFor="project-status" className="sr-only">Project status</label>
              <Select id="project-status" value={project.status} onChange={(e) => void changeStatus(e.target.value)}>
                {PROJECT_STATUSES.map((s, i) => (
                  <option key={s} value={s} disabled={i < current}>{label(s)}</option>
                ))}
              </Select>
            </div>
          ) : (
            <Badge>{label(project.status)}</Badge>
          )
        }
      />
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {notice && <div className="mb-4"><Alert tone="success">{notice}</Alert></div>}

      <div role="tablist" aria-label="Project sections" className="mb-5 flex gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            id={`tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`panel-${t.key}`}
            onClick={() => setTab(t.key)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === t.key ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'inventory' && <InventoryTab data={data} reload={reload} />}
        {tab === 'price-lists' && <PriceListsTab data={data} reload={reload} />}
        {tab === 'setup' && <SetupTab data={data} reload={reload} />}
      </div>
    </>
  );
}
