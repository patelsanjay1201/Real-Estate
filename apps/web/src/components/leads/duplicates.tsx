'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { ago, Lead, SOURCES } from '@/lib/leads';

const REASONS: Record<string, string> = {
  SAME_EMAIL: 'Same email',
  SAME_PHONE: 'Shares a phone number',
  SAME_NAME: 'Same name',
};

interface Candidate {
  lead: Lead;
  reasons: string[];
}

/** Open leads that look like the same person, with a merge that keeps this lead. */
export function Duplicates({ lead, onMerged }: { lead: Lead & { version: number }; onMerged: () => Promise<void> }) {
  const [found, setFound] = useState<Candidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<{ data: Candidate[] }>(`/leads/${lead.id}/duplicates`)
      .then((r) => live && setFound(r.data))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not check for duplicates'));
    return () => {
      live = false;
    };
  }, [lead.id, lead.version]);

  async function merge(other: Candidate) {
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${lead.id}/merge`, { method: 'POST', headers: { 'If-Match': String(lead.version) }, json: { otherLeadId: other.lead.id } });
      setConfirming(null);
      setDone(`Merged ${other.lead.contact.fullName}'s lead into this one.`);
      await onMerged();
    } catch (e) {
      setError(
        e instanceof ApiError && e.problem.code === 'STALE_VERSION'
          ? 'This lead changed while you were looking. Reload the page and try again.'
          : e instanceof ApiError
            ? e.message
            : 'The merge did not go through',
      );
    } finally {
      setBusy(false);
    }
  }

  if (error && !found) return null;
  if (!found) return <Card><Spinner small /></Card>;
  if (!found.length && !done) return null;

  return (
    <Card>
      <h2 className="mb-1 font-semibold text-slate-900">Possible duplicates</h2>
      <p className="mb-3 text-xs text-slate-500">Open leads that may be the same person. Merging keeps this lead and its owner, and closes the other one.</p>
      {done && <div className="mb-3"><Alert tone="success">{done}</Alert></div>}
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <ul className="space-y-3">
        {found.map((c) => (
          <li key={c.lead.id} className="rounded-md border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/leads/${c.lead.id}`} className="font-medium text-slate-900 underline">{c.lead.contact.fullName}</Link>
              {c.reasons.map((r) => <Badge key={r} tone="amber">{REASONS[r] ?? r}</Badge>)}
            </div>
            <div className="mt-1 text-slate-600">
              {c.lead.contact.phone}
              {c.lead.contact.email && <> · {c.lead.contact.email}</>}
            </div>
            <div className="text-slate-500">
              {SOURCES[c.lead.source] ?? c.lead.source}
              {c.lead.project && <> · {c.lead.project.name}</>} · {c.lead.stage.name} · {c.lead.owner?.fullName ?? 'Unassigned'} · {ago(c.lead.createdAt)} ago
            </div>
            {confirming === c.lead.id ? (
              <div className="mt-2 space-y-2">
                <p className="text-slate-700">
                  Merge {c.lead.contact.fullName}&apos;s lead into this one? Its history, source and open tasks move here, and its number is kept as a second
                  number. This cannot be undone.
                </p>
                <div className="flex gap-2">
                  <Button variant="danger" busy={busy} onClick={() => void merge(c)}>Yes, merge</Button>
                  <Button variant="secondary" onClick={() => setConfirming(null)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <Button variant="secondary" className="mt-2" disabled={busy} onClick={() => setConfirming(c.lead.id)}>
                Merge into this lead
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
