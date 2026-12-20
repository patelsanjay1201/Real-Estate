'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { MediaThumb } from '@/components/social/media-thumb';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { MediaAsset } from '@/lib/social';
import { useOrgTime } from '@/lib/time';

const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;

export default function MediaLibraryPage() {
  const { can } = useAuth();
  const { date } = useOrgTime();
  const projects = useProjects();
  const [rows, setRows] = useState<MediaAsset[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [projectId, setProjectId] = useState('');
  const [archived, setArchived] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [meta, setMeta] = useState({ projectId: '', category: '', rightsOwner: '', licence: '', consentNote: '' });
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '48' });
        if (q) params.set('q', q);
        if (projectId) params.set('projectId', projectId);
        if (archived) params.set('archived', 'yes');
        if (after) params.set('cursor', after);
        const page = await api<Page<MediaAsset>>(`/media?${params}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.page.hasMore ? page.page.nextCursor : null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load the media library');
      } finally {
        setLoading(false);
      }
    },
    [q, projectId, archived],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    const files = Array.from(fileRef.current?.files ?? []);
    if (!files.length) return setError('Choose one or more images');
    setUploading(true);
    setError(null);
    setNotice(null);
    const done: string[] = [];
    const problems: string[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      for (const [k, v] of Object.entries(meta)) if (v.trim()) form.append(k, v.trim());
      try {
        await api('/media', { method: 'POST', body: form });
        done.push(file.name);
      } catch (err) {
        problems.push(`${file.name}: ${err instanceof ApiError ? err.message : 'upload failed'}`);
      }
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = '';
    if (done.length) setNotice(`Uploaded ${done.length} ${done.length === 1 ? 'image' : 'images'}`);
    if (problems.length) setError(problems.join('. '));
    await load();
  }

  async function setArchive(m: MediaAsset, value: boolean) {
    setError(null);
    try {
      await api(`/media/${m.id}`, { method: 'PATCH', json: { archived: value }, headers: { 'If-Match': String(m.version) } });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not update the image');
    }
  }

  return (
    <>
      <PageHeader title="Media library" description="Images for posts. Each upload is checked for viruses, and a JPEG copy is made for Instagram." />
      <SocialTabs />
      <div className="space-y-4">
        {can('media:manage') && (
          <Card>
            <form onSubmit={upload} className="space-y-3" aria-label="Upload images">
              <Field label="Images (JPEG, PNG or WebP)" htmlFor="ml-file">
                <input id="ml-file" ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple className="text-sm" />
              </Field>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Project" htmlFor="ml-project">
                  <Select id="ml-project" value={meta.projectId} onChange={(e) => setMeta({ ...meta, projectId: e.target.value })}>
                    <option value="">None</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Category" htmlFor="ml-cat">
                  <Input id="ml-cat" value={meta.category} maxLength={60} onChange={(e) => setMeta({ ...meta, category: e.target.value })} placeholder="Elevation" />
                </Field>
                <Field label="Rights owner" htmlFor="ml-owner">
                  <Input id="ml-owner" value={meta.rightsOwner} maxLength={200} onChange={(e) => setMeta({ ...meta, rightsOwner: e.target.value })} />
                </Field>
                <Field label="Licence" htmlFor="ml-licence">
                  <Input id="ml-licence" value={meta.licence} maxLength={200} onChange={(e) => setMeta({ ...meta, licence: e.target.value })} />
                </Field>
                <Field label="Consent note" htmlFor="ml-consent" hint="For photos of people: whose consent you have.">
                  <Input id="ml-consent" value={meta.consentNote} maxLength={500} onChange={(e) => setMeta({ ...meta, consentNote: e.target.value })} />
                </Field>
              </div>
              <Button type="submit" busy={uploading}>
                Upload
              </Button>
            </form>
          </Card>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Search" htmlFor="ml-q">
            <Input id="ml-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="File name or category" />
          </Field>
          <Field label="Project" htmlFor="ml-fp">
            <Select id="ml-fp" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <label className="flex items-end gap-2 pb-2 text-sm text-slate-700">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
            Include archived
          </label>
        </div>
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {loading && rows.length === 0 ? (
          <Spinner />
        ) : rows.length === 0 && !error ? (
          <EmptyState title={q || projectId ? 'No images match' : 'No images yet'}>{can('media:manage') ? 'Upload images above.' : 'Images your team uploads appear here.'}</EmptyState>
        ) : (
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {rows.map((m) => (
              <li key={m.id} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                <MediaThumb id={m.id} alt={m.originalName} className="aspect-square w-full" />
                <div className="space-y-1 p-2 text-xs">
                  <p className="truncate font-medium text-slate-900" title={m.originalName}>
                    {m.originalName}
                  </p>
                  <p className="text-slate-500">
                    {m.width}×{m.height} · {mb(m.sizeBytes)} · {date(m.uploadedAt)}
                  </p>
                  {(m.project || m.category) && <p className="text-slate-600">{[m.project?.name, m.category].filter(Boolean).join(' · ')}</p>}
                  {m.rightsOwner && <p className="text-slate-500">© {m.rightsOwner}</p>}
                  <div className="flex items-center gap-2">
                    {m.archived && <Badge>Archived</Badge>}
                    {can('media:manage') && (
                      <button type="button" className="text-slate-600 underline" onClick={() => void setArchive(m, !m.archived)}>
                        {m.archived ? 'Restore' : 'Archive'}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {cursor && (
          <div className="flex justify-center">
            <Button variant="secondary" busy={loading} onClick={() => void load(cursor)}>
              Load more
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
