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
  const [ownerId, setOwnerId] = useState<string | null>(null);

  /** The owner the merge defaults to: whoever owns the lead that came in first. */
  function startConfirm(c: Candidate) {
    const first = Date.parse(c.lead.createdAt) < Date.parse(lead.createdAt) ? c.lead : lead;
    const second = first === lead ? c.lead : lead;
    setOwnerId(first.owner?.id ?? second.owner?.id ?? null);
    setConfirming(c.lead.id);
  }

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
      await api(`/leads/${lead.id}/merge`, { method: 'POST', headers: { 'If-Match': String(lead.version) }, json: { otherLeadId: other.lead.id, ...(ownerId ? { ownerId } : {}) } });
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
      <p className="mb-3 text-xs text-slate-500">
        Open leads that may be the same person. Merging keeps this lead, closes the other one, and lets you choose who owns the result.
      </p>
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
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">The two leads side by side</caption>
                  <thead>
                    <tr className="text-slate-500">
                      <th scope="col" className="py-1 pr-2 font-medium"></th>
                      <th scope="col" className="py-1 pr-2 font-medium">This lead (kept)</th>
                      <th scope="col" className="py-1 font-medium">Other lead (closed)</th>
                    </tr>
                  </thead>
                  <tbody className="text-slate-700">
                    {(
                      [
                        ['Name', (l: Lead) => l.contact.fullName],
                        ['Source', (l: Lead) => [SOURCES[l.source] ?? l.source, l.campaign].filter(Boolean).join(' · ')],
                        ['Owner', (l: Lead) => l.owner?.fullName ?? 'Unassigned'],
                        ['Came in', (l: Lead) => `${ago(l.createdAt)} ago`],
                      ] as const
                    ).map(([label, value]) => (
                      <tr key={label} className="border-t border-slate-100">
                        <th scope="row" className="py-1 pr-2 font-medium text-slate-500">{label}</th>
                        <td className="py-1 pr-2">{value(lead)}</td>
                        <td className="py-1">{value(c.lead)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {lead.owner && c.lead.owner && lead.owner.id !== c.lead.owner.id && (
                  <fieldset>
                    <legend className="mb-1 font-medium text-slate-700">Who owns the merged lead?</legend>
                    {[lead.owner, c.lead.owner].map((o) => (
                      <label key={o.id} className="mr-4 inline-flex items-center gap-1">
                        <input type="radio" name={`merge-owner-${c.lead.id}`} value={o.id} checked={ownerId === o.id} onChange={() => setOwnerId(o.id)} />
                        {o.fullName}
                      </label>
                    ))}
                  </fieldset>
                )}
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
              <Button variant="secondary" className="mt-2" disabled={busy} onClick={() => startConfirm(c)}>
                Merge into this lead
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
