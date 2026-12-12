'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { label, PriceList, TabProps } from '@/lib/inventory';
import { formatMoney, toMinor } from '@/lib/money';
import { parseCsv } from '@/lib/csv';

const tone = { DRAFT: 'neutral', PENDING_APPROVAL: 'amber', APPROVED: 'green', REJECTED: 'red' } as const;

interface Item {
  unitId: string;
  unitNumber: string;
  unitStatus: string;
  priceMinor: string;
  currentListPriceMinor: string | null;
}

export function PriceListsTab({ data, reload }: TabProps) {
  const { can } = useAuth();
  const pid = data.project.id;
  const [lists, setLists] = useState<PriceList[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      setLists((await api<{ data: PriceList[] }>(`/projects/${pid}/price-lists`)).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load price lists');
    }
  }, [pid]);

  useEffect(() => {
    // Fetch on mount and when the id changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const refresh = async () => {
    await Promise.all([load(), reload()]);
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[22rem_1fr]">
      <div className="space-y-3">
        {can('price:manage') && (
          <Button onClick={() => { setCreating(true); setOpenId(null); }} disabled={data.units.length === 0}>New price list</Button>
        )}
        {error && <Alert>{error}</Alert>}
        {!lists ? <Spinner /> : lists.length === 0 ? (
          <EmptyState title="No price lists">Units get a list price only when a price list is approved.</EmptyState>
        ) : (
          <ul className="space-y-2">
            {lists.map((l) => (
              <li key={l.id}>
                <button
                  onClick={() => { setOpenId(l.id); setCreating(false); }}
                  aria-pressed={openId === l.id}
                  className={`w-full rounded-lg border bg-white p-3 text-left text-sm transition hover:border-slate-400 ${openId === l.id ? 'border-slate-900' : 'border-slate-200'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900">{l.name}</span>
                    <Badge tone={tone[l.status]}>{label(l.status)}</Badge>
                  </div>
                  <div className="mt-1 text-xs text-slate-500">{l.itemCount} units · {new Date(l.createdAt).toLocaleDateString()}</div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        {creating && <PriceListEditor data={data} onDone={async (id) => { setCreating(false); await refresh(); setOpenId(id); }} onCancel={() => setCreating(false)} />}
        {openId && !creating && <PriceListDetail key={openId} id={openId} data={data} onChanged={refresh} />}
        {!openId && !creating && <Card><p className="text-sm text-slate-500">Select a price list to review it.</p></Card>}
      </div>
    </div>
  );
}

/** Builds price items from pasted "unitNumber, price" rows; prices are typed in rupees. */
function PriceListEditor({ data, listId, initial, onDone, onCancel }: { data: TabProps['data']; listId?: string; initial?: string; onDone: (id: string) => void; onCancel: () => void }) {
  const [csv, setCsv] = useState(initial ?? '');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const byNumber = new Map(data.units.map((u) => [u.unitNumber.toLowerCase(), u]));

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get('name');
    const problems: string[] = [];
    const items = parseCsv(csv).flatMap((r, i) => {
      const unit = byNumber.get((r.unitnumber ?? '').toLowerCase());
      const priceMinor = toMinor(r.price ?? '');
      if (!unit) problems.push(`Row ${i + 1}: unknown unit "${r.unitnumber ?? ''}"`);
      if (!priceMinor) problems.push(`Row ${i + 1}: "${r.price ?? ''}" is not a valid price`);
      return unit && priceMinor ? [{ unitId: unit.id, priceMinor }] : [];
    });
    if (!items.length && !problems.length) problems.push('Paste a header line "unitNumber,price" and at least one row.');
    setErrors(problems);
    if (problems.length) return;
    setBusy(true);
    try {
      if (listId) {
        await api(`/price-lists/${listId}/items`, { method: 'PATCH', json: { items } });
        onDone(listId);
      } else {
        const res = await api<{ data: { id: string } }>(`/projects/${data.project.id}/price-lists`, { method: 'POST', json: { name, items } });
        onDone(res.data.id);
      }
    } catch (err) {
      setErrors([err instanceof ApiError ? err.message : 'Could not save the price list']);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-3">
        <h3 className="font-semibold text-slate-900">{listId ? 'Revise prices' : 'New price list'}</h3>
        {!listId && <Field label="Name" htmlFor="pl-name"><Input id="pl-name" name="name" required minLength={2} maxLength={120} placeholder="Launch price, Phase 1" /></Field>}
        <Field label="Prices" htmlFor="pl-csv" hint={`Header "unitNumber,price". Prices in ${data.currency}, e.g. 7500000 or 75,00,000.50.`}>
          <textarea id="pl-csv" value={csv} onChange={(e) => setCsv(e.target.value)} rows={8} required className="block w-full rounded-md border border-slate-300 p-2 font-mono text-xs" placeholder={'unitNumber,price\nA-101,7500000'} />
        </Field>
        {errors.length > 0 && <Alert><ul>{errors.slice(0, 20).map((e, i) => <li key={i}>{e}</li>)}</ul></Alert>}
        <div className="flex gap-2"><Button type="submit" busy={busy}>{listId ? 'Save prices' : 'Save as draft'}</Button><Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button></div>
      </form>
    </Card>
  );
}

function PriceListDetail({ id, data, onChanged }: { id: string; data: TabProps['data']; onChanged: () => Promise<void> }) {
  const { can, me } = useAuth();
  const [pl, setPl] = useState<(PriceList & { items: Item[] }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'reject' | 'edit' | null>(null);

  const load = useCallback(async () => {
    try {
      setPl((await api<{ data: PriceList & { items: Item[] } }>(`/price-lists/${id}`)).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the price list');
    }
  }, [id]);

  useEffect(() => {
    // Fetch on mount and when the id changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function act(path: string, json?: unknown) {
    setBusy(true);
    setError(null);
    try {
      await api(`/price-lists/${id}/${path}`, { method: 'POST', json });
      setMode(null);
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The action failed');
    } finally {
      setBusy(false);
    }
  }

  if (!pl) return error ? <Alert>{error}</Alert> : <Spinner />;
  const editable = pl.status === 'DRAFT' || pl.status === 'REJECTED';
  const preparedByMe = pl.createdById === me?.user.id || pl.submittedById === me?.user.id;

  if (mode === 'edit') {
    const initial = 'unitNumber,price\n' + pl.items.map((i) => `${i.unitNumber},${(BigInt(i.priceMinor) / BigInt(100)).toString()}.${i.priceMinor.padStart(3, '0').slice(-2)}`).join('\n');
    return <PriceListEditor data={data} listId={id} initial={initial} onDone={async () => { setMode(null); await Promise.all([load(), onChanged()]); }} onCancel={() => setMode(null)} />;
  }

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-slate-900">{pl.name}</h3>
          <p className="text-sm text-slate-500">{pl.items.length} units</p>
        </div>
        <Badge tone={tone[pl.status]}>{label(pl.status)}</Badge>
      </div>
      {pl.rejectionReason && <Alert tone="info">Rejected: {pl.rejectionReason}</Alert>}
      {error && <Alert>{error}</Alert>}

      <div className="flex flex-wrap gap-2">
        {editable && can('price:manage') && <Button variant="secondary" onClick={() => setMode('edit')}>Revise prices</Button>}
        {editable && can('price:manage') && <Button busy={busy} onClick={() => void act('submit')}>Submit for approval</Button>}
        {pl.status === 'PENDING_APPROVAL' && can('price:approve') && !preparedByMe && (
          <>
            <Button busy={busy} onClick={() => void act('approve')}>Approve and apply prices</Button>
            <Button variant="danger" onClick={() => setMode('reject')}>Reject</Button>
          </>
        )}
        {pl.status === 'PENDING_APPROVAL' && can('price:approve') && preparedByMe && (
          <p className="text-sm text-slate-500">You prepared this list, so someone else must approve it.</p>
        )}
      </div>
      {mode === 'reject' && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act('reject', { reason: new FormData(e.currentTarget).get('reason') });
          }}
        >
          <div className="min-w-64 flex-1"><Field label="Reason" htmlFor="reject-reason"><Input id="reject-reason" name="reason" required minLength={3} maxLength={500} /></Field></div>
          <Button type="submit" variant="danger" busy={busy}>Reject</Button>
          <Button type="button" variant="secondary" onClick={() => setMode(null)}>Cancel</Button>
        </form>
      )}

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
            <tr>
              <th scope="col" className="py-2 pr-4">Unit</th>
              <th scope="col" className="py-2 pr-4">Status</th>
              <th scope="col" className="py-2 pr-4 text-right">Current price</th>
              <th scope="col" className="py-2 text-right">This list</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pl.items.map((i) => (
              <tr key={i.unitId}>
                <td className="py-2 pr-4 font-medium">{i.unitNumber}</td>
                <td className="py-2 pr-4">{label(i.unitStatus)}</td>
                <td className="py-2 pr-4 text-right text-slate-500">{formatMoney(i.currentListPriceMinor, data.currency)}</td>
                <td className="py-2 text-right">{formatMoney(i.priceMinor, data.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
