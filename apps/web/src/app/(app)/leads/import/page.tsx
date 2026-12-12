'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  IMPORT_FIELD_LABELS,
  IMPORT_FIELDS,
  ImportField,
  ImportOwner,
  ImportReport,
  ImportResult,
  ImportRowResult,
  ImportSummary,
  MAX_IMPORT_ROWS,
  ParsedFile,
  parseImportFile,
  ROW_STATUS_TEXT,
  toImportRows,
} from '@/lib/lead-import';
import { SOURCES } from '@/lib/leads';
import { useOrgTime } from '@/lib/time';

const SAMPLE = 'Name,Phone,Email,City,Source,Project,Requirement,Consent\nRavi Kumar,9876543210,ravi@example.com,Pune,99acres,,2 BHK under 80 lakh,yes';

export default function LeadImportPage() {
  const { can } = useAuth();
  const allowed = can('lead:import');
  const projects = useProjects(allowed);
  const [owners, setOwners] = useState<ImportOwner[]>([]);
  const [fileName, setFileName] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [mapping, setMapping] = useState<Partial<Record<ImportField, string>>>({});
  const [source, setSource] = useState('CSV_IMPORT');
  const [projectId, setProjectId] = useState('');
  const [campaign, setCampaign] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ImportSummary[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setHistoryError(null);
    try {
      setHistory((await api<Page<ImportSummary>>('/lead-imports?limit=20')).data);
    } catch (e) {
      setHistoryError(e instanceof ApiError ? e.message : 'Could not load past imports');
    }
  }, []);

  useEffect(() => {
    if (!allowed) return;
    api<{ data: ImportOwner[] }>('/lead-imports/owners')
      .then((r) => setOwners(r.data))
      .catch(() => setOwners([]));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch of past imports
    void loadHistory();
  }, [allowed, loadHistory]);

  const rows = useMemo(() => (file ? toImportRows(file, mapping) : []), [file, mapping]);

  function loadText(name: string, body: string) {
    const parsed = parseImportFile(body);
    setFileName(name);
    setText(body);
    setFile(parsed.records.length ? parsed : null);
    setMapping(parsed.mapping);
    setPreview(null);
    setDone(null);
    setError(parsed.records.length ? null : 'No rows found. The first line must be the column headers, with one lead per line below it.');
  }

  async function onFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 5_000_000) {
      setError('That file is larger than 5 MB. Split it into smaller files of up to 2,000 rows.');
      return;
    }
    loadText(f.name, await f.text());
  }

  async function submit(dryRun: boolean) {
    setBusy(dryRun ? 'preview' : 'import');
    setError(null);
    try {
      const res = await api<{ data: ImportResult }>('/leads/import', {
        method: 'POST',
        json: {
          fileName: fileName || 'pasted.csv',
          dryRun,
          defaults: { source, projectId: projectId || undefined, campaign: campaign || undefined, ownerId: ownerId || undefined },
          rows,
        },
      });
      if (dryRun) setPreview(res.data);
      else {
        setDone(res.data);
        setPreview(null);
        setFile(null);
        setText('');
        void loadHistory();
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The import failed. Nothing was saved from this attempt.');
    } finally {
      setBusy(null);
    }
  }

  if (!allowed) {
    return (
      <>
        <PageHeader title="Import leads" />
        <EmptyState title="You can’t import leads">Ask an administrator for the “Import leads” permission.</EmptyState>
      </>
    );
  }

  const tooMany = rows.length > MAX_IMPORT_ROWS;
  const nameOrPhoneMissing = file && (!mapping.name || !mapping.phone);

  return (
    <>
      <PageHeader
        title="Import leads"
        description="Bring in past leads or a portal export from a CSV file. Each row is checked, repeats join the existing lead, and nothing is saved until you press Import."
        actions={<Link href="/leads" className="text-sm text-slate-600 hover:underline">Back to leads</Link>}
      />

      {done && (
        <div className="mb-6 space-y-3">
          <Alert tone="success">
            Imported “{done.fileName}”: {done.created} new {done.created === 1 ? 'lead' : 'leads'}, {done.repeated} repeat{' '}
            {done.repeated === 1 ? 'inquiry' : 'inquiries'}, {done.rejected} rejected.
          </Alert>
          <Results results={done.results} />
        </div>
      )}

      <Card className="mb-6 space-y-4">
        <h2 className="font-medium text-slate-900">1. Choose a file</h2>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="CSV file" htmlFor="csv-file" hint="Comma or tab separated, first line is the header, up to 2,000 rows.">
            <input
              id="csv-file"
              type="file"
              accept=".csv,.tsv,.txt,text/csv"
              onChange={(e) => void onFile(e.target.files?.[0])}
              className="block text-sm text-slate-700 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm"
            />
          </Field>
        </div>
        <Field label="Or paste rows from a spreadsheet" htmlFor="csv-text">
          <textarea
            id="csv-text"
            rows={5}
            value={text}
            placeholder={SAMPLE}
            onChange={(e) => setText(e.target.value)}
            className="block w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          />
        </Field>
        <Button variant="secondary" disabled={!text.trim()} onClick={() => loadText(fileName || 'pasted.csv', text)}>
          Read rows
        </Button>
      </Card>

      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      {file && (
        <>
          <Card className="mb-6 space-y-4">
            <h2 className="font-medium text-slate-900">2. Match the columns</h2>
            <p className="text-sm text-slate-500">
              {file.records.length} {file.records.length === 1 ? 'row' : 'rows'} in “{fileName}”. Columns were matched by their names; change any that are wrong.
            </p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {IMPORT_FIELDS.map((f) => (
                <Field key={f} label={IMPORT_FIELD_LABELS[f]} htmlFor={`map-${f}`}>
                  <Select
                    id={`map-${f}`}
                    value={mapping[f] ?? ''}
                    onChange={(e) => {
                      setMapping((m) => ({ ...m, [f]: e.target.value || undefined }));
                      setPreview(null);
                    }}
                  >
                    <option value="">Not in file</option>
                    {file.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </Select>
                </Field>
              ))}
            </div>
            {nameOrPhoneMissing && <Alert tone="info">Every lead needs a name and a phone number. Pick the columns that hold them.</Alert>}
          </Card>

          <Card className="mb-6 space-y-4">
            <h2 className="font-medium text-slate-900">3. Defaults for rows that leave these blank</h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Source" htmlFor="d-source">
                <Select id="d-source" value={source} onChange={(e) => { setSource(e.target.value); setPreview(null); }}>
                  {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <Field label="Project" htmlFor="d-project">
                <Select id="d-project" value={projectId} onChange={(e) => { setProjectId(e.target.value); setPreview(null); }}>
                  <option value="">None</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
              <Field label="Campaign" htmlFor="d-campaign">
                <Input id="d-campaign" maxLength={120} value={campaign} onChange={(e) => { setCampaign(e.target.value); setPreview(null); }} />
              </Field>
              <Field label="Owner" htmlFor="d-owner" hint="Leave empty to let your lead assignment rules decide.">
                <Select id="d-owner" value={ownerId} onChange={(e) => { setOwnerId(e.target.value); setPreview(null); }}>
                  <option value="">Unassigned</option>
                  {owners.map((o) => <option key={o.id} value={o.id}>{o.fullName}</option>)}
                </Select>
              </Field>
            </div>
          </Card>

          <Card className="mb-6 space-y-4">
            <h2 className="font-medium text-slate-900">4. Check, then import</h2>
            {tooMany && <Alert>This file has {rows.length} rows. Split it into files of up to {MAX_IMPORT_ROWS} rows.</Alert>}
            <div className="flex flex-wrap gap-3">
              <Button variant="secondary" busy={busy === 'preview'} disabled={!!busy || tooMany || !!nameOrPhoneMissing} onClick={() => void submit(true)}>
                Check rows
              </Button>
              <Button busy={busy === 'import'} disabled={!!busy || tooMany || !preview} onClick={() => void submit(false)}>
                Import {preview ? `${preview.created + preview.repeated} ${preview.created + preview.repeated === 1 ? 'row' : 'rows'}` : ''}
              </Button>
            </div>
            {!preview && <p className="text-sm text-slate-500">Check the rows first. The check saves nothing.</p>}
            {preview && (
              <>
                <p className="text-sm text-slate-700" role="status">
                  Check result: {preview.created} would become new leads, {preview.repeated} would be added to existing leads as repeat inquiries, and{' '}
                  {preview.rejected} would be rejected.
                </p>
                <Results results={preview.results} />
              </>
            )}
          </Card>
        </>
      )}

      <section aria-labelledby="past-imports">
        <h2 id="past-imports" className="mb-3 font-medium text-slate-900">Past imports</h2>
        <PastImports history={history} error={historyError} />
      </section>
    </>
  );
}

function Results({ results }: { results: ImportRowResult[] }) {
  const [all, setAll] = useState(false);
  const notable = results.filter((r) => r.status !== 'CREATED');
  const shown = all ? results : notable;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3 text-sm">
        <span className="text-slate-500">{all ? 'All rows' : notable.length ? 'Rows that are repeats or were rejected' : 'Every row is a new lead.'}</span>
        <button type="button" onClick={() => setAll((v) => !v)} className="text-slate-700 underline">
          {all ? 'Show only repeats and rejections' : 'Show all rows'}
        </button>
      </div>
      {shown.length > 0 && (
        <div className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-2">Row</th>
                <th scope="col" className="px-4 py-2">Result</th>
                <th scope="col" className="px-4 py-2">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((r) => (
                <tr key={r.row}>
                  <td className="px-4 py-2 tabular-nums">{r.row}</td>
                  <td className="px-4 py-2">
                    <Badge tone={r.status === 'CREATED' ? 'green' : r.status === 'REPEAT' ? 'amber' : 'red'}>{ROW_STATUS_TEXT[r.status]}</Badge>
                  </td>
                  <td className="px-4 py-2">
                    {r.reason && <span className="text-slate-700">{r.reason}</span>}
                    {r.leadId && (
                      <Link href={`/leads/${r.leadId}`} className="ml-2 text-slate-900 underline">
                        Open lead
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function PastImports({ history, error }: { history: ImportSummary[] | null; error: string | null }) {
  const time = useOrgTime();
  const [open, setOpen] = useState<ImportReport | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);

  async function show(id: string) {
    if (open?.id === id) return setOpen(null);
    setLoadingId(id);
    setReportError(null);
    try {
      setOpen((await api<{ data: ImportReport }>(`/lead-imports/${id}`)).data);
    } catch (e) {
      setReportError(e instanceof ApiError ? e.message : 'Could not load that report');
    } finally {
      setLoadingId(null);
    }
  }

  if (error) return <Alert>{error}</Alert>;
  if (!history) return <Spinner />;
  if (!history.length) return <EmptyState title="No imports yet">Imports you run appear here with their row-by-row report.</EmptyState>;
  return (
    <div className="space-y-3">
      {reportError && <Alert>{reportError}</Alert>}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
            <tr>
              <th scope="col" className="px-4 py-3">File</th>
              <th scope="col" className="px-4 py-3">When</th>
              <th scope="col" className="px-4 py-3 text-right">Rows</th>
              <th scope="col" className="px-4 py-3 text-right">New</th>
              <th scope="col" className="px-4 py-3 text-right">Repeats</th>
              <th scope="col" className="px-4 py-3 text-right">Rejected</th>
              <th scope="col" className="px-4 py-3"><span className="sr-only">Report</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {history.map((h) => (
              <tr key={h.id}>
                <td className="px-4 py-3 font-medium text-slate-900">{h.fileName}</td>
                <td className="px-4 py-3 text-slate-600">{time.dateTime(h.createdAt)}</td>
                <td className="px-4 py-3 text-right tabular-nums">{h.total}</td>
                <td className="px-4 py-3 text-right tabular-nums">{h.created}</td>
                <td className="px-4 py-3 text-right tabular-nums">{h.repeated}</td>
                <td className="px-4 py-3 text-right tabular-nums">{h.rejected}</td>
                <td className="px-4 py-3 text-right">
                  <Button variant="secondary" busy={loadingId === h.id} aria-expanded={open?.id === h.id} onClick={() => void show(h.id)}>
                    {open?.id === h.id ? 'Hide report' : 'Report'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && (
        <Card className="space-y-2">
          <h3 className="font-medium text-slate-900">Report for “{open.fileName}”</h3>
          <Results results={open.results} />
        </Card>
      )}
    </div>
  );
}
