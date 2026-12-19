'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError, downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ACCEPT, CATEGORY, CustomerDocument, DOC_STATUS, DocumentCategory, docTone, fileSize, StorageStatus } from '@/lib/documents';
import type { LeadDetail } from '@/lib/leads';
import { useOrgTime } from '@/lib/time';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** A customer's documents: upload, download, and review by someone other than the uploader. */
export function LeadDocuments({ lead, onChanged }: { lead: LeadDetail; onChanged: () => Promise<void> }) {
  const { can } = useAuth();
  const [docs, setDocs] = useState<CustomerDocument[] | null>(null);
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const [d, s] = await Promise.all([
        api<{ data: CustomerDocument[] }>(`/leads/${lead.id}/documents${archived ? '?archived=yes' : ''}`),
        api<{ data: StorageStatus }>('/documents/storage'),
      ]);
      setDocs(d.data);
      setStorage(s.data);
      setError(null);
    } catch (e) {
      setError(message(e, 'Could not load documents'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead.id, lead.version, archived]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  const changed = async () => {
    setAdding(false);
    await load();
    await onChanged();
  };
  const canUpload = can('document:upload') && !lead.mergedIntoId;

  return (
    <Card>
      <section id="documents" aria-labelledby="documents-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="documents-heading" className="font-semibold text-slate-900">
            Documents
          </h2>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1 text-xs text-slate-600">
              <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
            </label>
            {canUpload && storage?.connected && (
              <Button variant="secondary" onClick={() => setAdding((v) => !v)}>
                {adding ? 'Close' : 'Upload'}
              </Button>
            )}
          </div>
        </div>
        {storage && !storage.connected && canUpload && (
          <Alert tone="info">
            File storage is not connected, so documents cannot be uploaded. An administrator sets STORAGE_PROVIDER on the server.
          </Alert>
        )}
        {adding && storage && !storage.virusScan.connected && (
          <Alert tone="info">
            {storage.virusScan.provider === 'none'
              ? 'No virus scanner is connected, so this file will be stored and marked "Not virus-scanned". An administrator sets MALWARE_SCAN_PROVIDER on the server.'
              : 'The virus scanner is not answering right now, so uploads are refused until it is back.'}
          </Alert>
        )}
        {adding && storage && <UploadForm leadId={lead.id} maxMegabytes={storage.maxMegabytes} onDone={changed} />}
        {error && <Alert>{error}</Alert>}
        {!docs && !error ? (
          <Spinner />
        ) : docs && docs.length === 0 ? (
          <p className="text-sm text-slate-500">No documents yet.</p>
        ) : (
          <ul className="space-y-2">
            {docs?.map((d) => (
              <DocumentItem key={d.id} doc={d} onChanged={changed} />
            ))}
          </ul>
        )}
      </section>
    </Card>
  );
}

/** Upload form; with `stepId` the file is attached to that onboarding step. */
export function UploadForm({
  leadId,
  maxMegabytes,
  stepId,
  defaultCategory = 'OTHER',
  onDone,
}: {
  leadId: string;
  maxMegabytes: number;
  stepId?: string;
  defaultCategory?: DocumentCategory;
  onDone: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const file = form.get('file');
    if (!(file instanceof File) || !file.size) {
      setError('Choose a file');
      return;
    }
    if (file.size > maxMegabytes * 1024 * 1024) {
      setError(`Files can be at most ${maxMegabytes} MB`);
      return;
    }
    if (!form.get('note')) form.delete('note');
    if (stepId) form.set('onboardingStepId', stepId);
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${leadId}/documents`, { method: 'POST', body: form });
      if (fileRef.current) fileRef.current.value = '';
      await onDone();
    } catch (err) {
      setError(message(err, 'Could not upload the file'));
    } finally {
      setBusy(false);
    }
  }

  const id = stepId ?? 'lead';
  return (
    <form onSubmit={submit} className="mb-3 space-y-3 rounded-md border border-slate-200 bg-white p-3">
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="File" htmlFor={`doc-file-${id}`} hint={`PDF, JPEG, PNG or WebP, up to ${maxMegabytes} MB.`}>
          <input
            ref={fileRef}
            id={`doc-file-${id}`}
            name="file"
            type="file"
            accept={ACCEPT}
            required
            className="block w-full text-sm text-slate-700 file:mr-2 file:rounded file:border-0 file:bg-slate-100 file:px-2 file:py-1"
          />
        </Field>
        <Field label="Type" htmlFor={`doc-cat-${id}`}>
          <Select id={`doc-cat-${id}`} name="category" defaultValue={defaultCategory}>
            {(Object.keys(CATEGORY) as DocumentCategory[]).map((c) => (
              <option key={c} value={c}>
                {CATEGORY[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Note (optional)" htmlFor={`doc-note-${id}`}>
          <Input id={`doc-note-${id}`} name="note" maxLength={500} />
        </Field>
      </div>
      <Button type="submit" disabled={busy}>
        {busy ? 'Uploading…' : 'Upload'}
      </Button>
    </form>
  );
}

type Mode = 'idle' | 'reject' | 'archive';

function DocumentItem({ doc: d, onChanged }: { doc: CustomerDocument; onChanged: () => Promise<void> }) {
  const { can, me } = useAuth();
  const time = useOrgTime();
  const [mode, setMode] = useState<Mode>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reviewer = can('document:verify');
  const mine = d.uploadedBy?.id === me?.membershipId;

  async function post(path: string, json: Record<string, unknown> = {}) {
    setBusy(true);
    setError(null);
    try {
      await api(`/documents/${d.id}/${path}`, { method: 'POST', json, headers: { 'If-Match': String(d.version) } });
      setMode('idle');
      await onChanged();
    } catch (err) {
      setError(message(err, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setError(null);
    try {
      await downloadFile(`/documents/${d.id}/content`, d.fileName);
    } catch (err) {
      setError(message(err, 'Could not download the file'));
    }
  }

  return (
    <li className="rounded-md border border-slate-200 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-slate-900">
            {CATEGORY[d.category]} ·{' '}
            <button
              type="button"
              onClick={() => void download()}
              className="text-left underline decoration-slate-300 hover:decoration-slate-900"
            >
              {d.fileName}
            </button>{' '}
            <span className="text-xs font-normal text-slate-500">({fileSize(d.sizeBytes)})</span>
          </div>
          <div className="text-xs text-slate-500">
            Uploaded by {d.uploadedBy?.fullName ?? 'someone'} on {time.dateTime(d.uploadedAt)}
            {d.onboardingStep && ` · for "${d.onboardingStep.name}"`}
            {d.booking && ` · ${d.booking.number}`}
            {d.reviewedBy &&
              d.reviewedAt &&
              ` · ${d.status === 'REJECTED' ? 'rejected' : 'verified'} by ${d.reviewedBy.fullName} on ${time.dateTime(d.reviewedAt)}`}
          </div>
          {d.note && <p className="mt-1 text-sm text-slate-700">{d.note}</p>}
          {d.rejectionReason && <p className="mt-1 text-sm text-slate-700">Rejected: {d.rejectionReason}</p>}
          {d.archiveReason && <p className="mt-1 text-sm text-slate-700">Archived: {d.archiveReason}</p>}
        </div>
        <div className="flex flex-col items-end gap-1">
          <Badge tone={docTone(d.status)}>{DOC_STATUS[d.status]}</Badge>
          {d.virusScan.status === 'NOT_SCANNED' && (
            <span className="text-xs text-amber-700" title="Stored while no virus scanner was connected">
              Not virus-scanned
            </span>
          )}
        </div>
      </div>
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
      {reviewer && d.status !== 'ARCHIVED' && mode === 'idle' && (
        <div className="mt-2 flex flex-wrap gap-2">
          {d.status === 'UPLOADED' && !mine && (
            <>
              <Button disabled={busy} onClick={() => void post('verify')}>
                Verify
              </Button>
              <Button variant="secondary" onClick={() => setMode('reject')}>
                Reject
              </Button>
            </>
          )}
          {d.status === 'UPLOADED' && mine && (
            <span className="self-center text-xs text-slate-500">Someone else must check your own upload.</span>
          )}
          <Button variant="secondary" onClick={() => setMode('archive')}>
            Archive
          </Button>
        </div>
      )}
      {mode !== 'idle' && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void post(mode, { reason: String(new FormData(e.currentTarget).get('reason') ?? '').trim() });
          }}
        >
          <div className="min-w-64 flex-1">
            <Field label={mode === 'reject' ? 'What is wrong with it?' : 'Why archive it?'} htmlFor={`doc-reason-${d.id}`}>
              <Input id={`doc-reason-${d.id}`} name="reason" required minLength={3} maxLength={500} autoFocus />
            </Field>
          </div>
          <Button type="submit" disabled={busy}>
            {mode === 'reject' ? 'Reject document' : 'Archive document'}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setMode('idle')}>
            Back
          </Button>
        </form>
      )}
    </li>
  );
}
