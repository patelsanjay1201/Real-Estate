'use client';

import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { label, TabProps, Unit, unitCell, UNIT_STATUSES, unitTone, UnitStatus } from '@/lib/inventory';
import { formatMoney } from '@/lib/money';

const NO_TOWER = '__none__';

export function InventoryTab({ data, reload }: TabProps) {
  const { units, towers, unitTypes, currency } = data;
  const [status, setStatus] = useState<UnitStatus | ''>('');
  const [unitTypeId, setUnitTypeId] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const typeName = useMemo(() => new Map(unitTypes.map((t) => [t.id, t.name])), [unitTypes]);
  const counts = useMemo(() => {
    const c: Partial<Record<UnitStatus, number>> = {};
    for (const u of units) c[u.status] = (c[u.status] ?? 0) + 1;
    return c;
  }, [units]);

  const visible = units.filter((u) => (!status || u.status === status) && (!unitTypeId || u.unitTypeId === unitTypeId));

  /** Tower → floor (top floor first) → units sorted by number. */
  const grouped = useMemo(() => {
    const byTower = new Map<string, Map<number | null, Unit[]>>();
    for (const u of visible) {
      const tk = u.towerId ?? NO_TOWER;
      if (!byTower.has(tk)) byTower.set(tk, new Map());
      const floors = byTower.get(tk)!;
      if (!floors.has(u.floor)) floors.set(u.floor, []);
      floors.get(u.floor)!.push(u);
    }
    const towerOrder = [...towers.map((t) => t.id), NO_TOWER].filter((id) => byTower.has(id));
    return towerOrder.map((tid) => ({
      id: tid,
      name: tid === NO_TOWER ? 'No tower' : `Tower ${towers.find((t) => t.id === tid)?.name ?? ''}`,
      floors: [...byTower.get(tid)!.entries()]
        .sort(([a], [b]) => (b ?? -999) - (a ?? -999))
        .map(([floor, list]) => ({ floor, units: list.sort((x, y) => x.unitNumber.localeCompare(y.unitNumber, undefined, { numeric: true })) })),
    }));
  }, [visible, towers]);

  const selected = units.find((u) => u.id === selectedId) ?? null;

  if (units.length === 0) {
    return <EmptyState title="No units yet">Add towers, unit types and units on the Setup tab, or import them from a spreadsheet.</EmptyState>;
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div>
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {UNIT_STATUSES.map((s) => (
            <button
              key={s}
              onClick={() => setStatus(status === s ? '' : s)}
              aria-pressed={status === s}
              className={`rounded-lg border p-3 text-left transition ${status === s ? 'ring-2 ring-slate-900' : ''} ${unitCell[s]}`}
            >
              <div className="text-xs uppercase tracking-wide">{label(s)}</div>
              <div className="text-xl font-semibold">{counts[s] ?? 0}</div>
            </button>
          ))}
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="w-48">
            <label htmlFor="unit-type-filter" className="sr-only">Unit type</label>
            <Select id="unit-type-filter" value={unitTypeId} onChange={(e) => setUnitTypeId(e.target.value)}>
              <option value="">All unit types</option>
              {unitTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </div>
          <span className="text-sm text-slate-500">
            Showing {visible.length} of {units.length} units
          </span>
        </div>

        {grouped.length === 0 && <EmptyState title="No units match these filters" />}
        <div className="space-y-6">
          {grouped.map((tower) => (
            <section key={tower.id} aria-labelledby={`tower-${tower.id}`}>
              <h3 id={`tower-${tower.id}`} className="mb-2 text-sm font-semibold text-slate-800">{tower.name}</h3>
              <div className="space-y-1.5 overflow-x-auto rounded-lg border border-slate-200 bg-white p-3">
                {tower.floors.map(({ floor, units: list }) => (
                  <div key={String(floor)} className="flex items-center gap-2">
                    <div className="w-14 shrink-0 text-right text-xs text-slate-400">{floor === null ? '—' : floor === 0 ? 'G' : `F${floor}`}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {list.map((u) => (
                        <button
                          key={u.id}
                          onClick={() => setSelectedId(u.id)}
                          aria-pressed={selectedId === u.id}
                          aria-label={`Unit ${u.unitNumber}, ${label(u.status)}, ${typeName.get(u.unitTypeId) ?? ''}`}
                          title={`${u.unitNumber} · ${typeName.get(u.unitTypeId) ?? ''} · ${u.carpetAreaSqft} sq ft`}
                          className={`min-w-16 rounded border px-2 py-1 text-xs font-medium transition hover:shadow ${unitCell[u.status]} ${selectedId === u.id ? 'ring-2 ring-slate-900' : ''}`}
                        >
                          {u.unitNumber}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
      <aside aria-label="Unit details">
        {selected ? (
          <UnitPanel key={selected.id + selected.version} unit={selected} typeName={typeName.get(selected.unitTypeId) ?? ''} towerName={towers.find((t) => t.id === selected.towerId)?.name} currency={currency} reload={reload} />
        ) : (
          <Card><p className="text-sm text-slate-500">Select a unit to see its details and act on it.</p></Card>
        )}
      </aside>
    </div>
  );
}

function UnitPanel({ unit, typeName, towerName, currency, reload }: { unit: Unit; typeName: string; towerName?: string; currency: string; reload: () => Promise<void> }) {
  const { can, me } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'hold' | 'block' | null>(null);

  async function act(path: string, method: string, json?: unknown) {
    setBusy(true);
    setError(null);
    try {
      await api(path, { method, json });
      setMode(null);
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The action failed');
      await reload();
    } finally {
      setBusy(false);
    }
  }

  const hold = unit.activeHold;
  const canRelease = hold && can('unit:hold') && (hold.heldById === me?.user.id || can('unit:manage'));

  return (
    <Card className="sticky top-4 space-y-4">
      <div className="flex items-start justify-between">
        <div>
          <h3 className="text-lg font-semibold text-slate-900">{unit.unitNumber}</h3>
          <p className="text-sm text-slate-500">{[typeName, towerName && `Tower ${towerName}`, unit.floor !== null && `Floor ${unit.floor}`].filter(Boolean).join(' · ')}</p>
        </div>
        <Badge tone={unitTone[unit.status]}>{label(unit.status)}</Badge>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-xs text-slate-400">Carpet area</dt><dd>{unit.carpetAreaSqft} sq ft</dd></div>
        <div><dt className="text-xs text-slate-400">Facing</dt><dd>{unit.facing ?? '—'}</dd></div>
        {'listPriceMinor' in unit && (
          <div className="col-span-2">
            <dt className="text-xs text-slate-400">Approved list price</dt>
            <dd className="font-medium">{unit.listPriceMinor ? formatMoney(unit.listPriceMinor, currency) : <span className="text-slate-500">Not priced yet</span>}</dd>
          </div>
        )}
        {unit.blockedReason && <div className="col-span-2"><dt className="text-xs text-slate-400">Blocked because</dt><dd>{unit.blockedReason}</dd></div>}
        {hold && (
          <div className="col-span-2">
            <dt className="text-xs text-slate-400">Held until</dt>
            <dd>{new Date(hold.expiresAt).toLocaleString()} {hold.heldById === me?.user.id && <span className="text-slate-500">(your hold)</span>}</dd>
            {hold.note && <dd className="text-slate-500">{hold.note}</dd>}
          </div>
        )}
      </dl>
      {error && <Alert>{error}</Alert>}

      {mode === 'hold' && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void act(`/units/${unit.id}/holds`, 'POST', { hours: Number(f.get('hours')), note: (f.get('note') as string) || undefined });
          }}
        >
          <Field label="Hold for (hours)" htmlFor="hours"><Input id="hours" name="hours" type="number" min={1} max={48} defaultValue={24} required /></Field>
          <Field label="Note" htmlFor="note" hint="For example, the customer's name"><Input id="note" name="note" maxLength={300} /></Field>
          <div className="flex gap-2"><Button type="submit" busy={busy}>Place hold</Button><Button type="button" variant="secondary" onClick={() => setMode(null)}>Cancel</Button></div>
        </form>
      )}
      {mode === 'block' && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(`/units/${unit.id}/block`, 'POST', { reason: new FormData(e.currentTarget).get('reason') });
          }}
        >
          <Field label="Reason" htmlFor="reason"><Input id="reason" name="reason" required minLength={3} maxLength={300} /></Field>
          <div className="flex gap-2"><Button type="submit" busy={busy}>Block unit</Button><Button type="button" variant="secondary" onClick={() => setMode(null)}>Cancel</Button></div>
        </form>
      )}
      {!mode && (
        <div className="flex flex-wrap gap-2">
          {unit.status === 'AVAILABLE' && can('unit:hold') && <Button onClick={() => setMode('hold')}>Hold</Button>}
          {canRelease && <Button variant="secondary" busy={busy} onClick={() => void act(`/units/${unit.id}/holds/${hold.id}`, 'DELETE')}>Release hold</Button>}
          {unit.status === 'AVAILABLE' && can('unit:manage') && <Button variant="secondary" onClick={() => setMode('block')}>Block</Button>}
          {unit.status === 'BLOCKED' && can('unit:manage') && <Button variant="secondary" busy={busy} onClick={() => void act(`/units/${unit.id}/unblock`, 'POST')}>Unblock</Button>}
        </div>
      )}
    </Card>
  );
}
