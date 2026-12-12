'use client';

import { useState } from 'react';
import { Alert, Button, Card, Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { label, TabProps, UNIT_CATEGORIES } from '@/lib/inventory';
import { parseCsv } from '@/lib/csv';

interface RowError {
  row: number;
  field: string;
  message: string;
}

function useAction(reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<RowError[]>([]);
  const [done, setDone] = useState<string | null>(null);
  async function run(fn: () => Promise<string | void>, form?: HTMLFormElement) {
    setBusy(true);
    setError(null);
    setRowErrors([]);
    setDone(null);
    try {
      const msg = await fn();
      form?.reset();
      if (msg) setDone(msg);
      await reload();
    } catch (e) {
      if (e instanceof ApiError) {
        setError(e.message);
        if (e.problem.code === 'IMPORT_INVALID') setRowErrors((e.problem.errors ?? []) as unknown as RowError[]);
      } else setError('Something went wrong');
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, rowErrors, done, run };
}

export function SetupTab({ data, reload }: TabProps) {
  const { can } = useAuth();
  const manageProject = can('project:manage');
  const manageUnits = can('unit:manage');
  const pid = data.project.id;
  const towerAct = useAction(reload);
  const typeAct = useAction(reload);
  const unitAct = useAction(reload);
  const importAct = useAction(reload);
  const [csv, setCsv] = useState('');

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <h3 className="mb-3 font-semibold text-slate-900">Towers</h3>
        {data.towers.length === 0 ? <p className="mb-3 text-sm text-slate-500">No towers yet. Plotted and villa projects may not need any.</p> : (
          <ul className="mb-3 divide-y divide-slate-100 text-sm">
            {data.towers.map((t) => <li key={t.id} className="flex justify-between py-2"><span>{t.name}</span><span className="text-slate-500">{t.floors ? `${t.floors} floors` : ''}</span></li>)}
          </ul>
        )}
        {manageProject && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              void towerAct.run(() => api(`/projects/${pid}/towers`, { method: 'POST', json: { name: f.get('name'), floors: f.get('floors') ? Number(f.get('floors')) : undefined } }).then(() => undefined), form);
            }}
          >
            <div className="w-32"><Field label="Name" htmlFor="tower-name"><Input id="tower-name" name="name" required maxLength={60} /></Field></div>
            <div className="w-24"><Field label="Floors" htmlFor="tower-floors"><Input id="tower-floors" name="floors" type="number" min={1} max={300} /></Field></div>
            <Button type="submit" busy={towerAct.busy}>Add tower</Button>
          </form>
        )}
        {towerAct.error && <div className="mt-3"><Alert>{towerAct.error}</Alert></div>}
      </Card>

      <Card>
        <h3 className="mb-3 font-semibold text-slate-900">Unit types</h3>
        {data.unitTypes.length === 0 ? <p className="mb-3 text-sm text-slate-500">Add at least one unit type, such as 2 BHK, before adding units.</p> : (
          <ul className="mb-3 divide-y divide-slate-100 text-sm">
            {data.unitTypes.map((t) => <li key={t.id} className="flex justify-between py-2"><span>{t.name}</span><span className="text-slate-500">{label(t.category)}</span></li>)}
          </ul>
        )}
        {manageProject && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              void typeAct.run(
                () => api(`/projects/${pid}/unit-types`, { method: 'POST', json: { name: f.get('name'), category: f.get('category'), bedrooms: f.get('bedrooms') ? Number(f.get('bedrooms')) : undefined } }).then(() => undefined),
                form,
              );
            }}
          >
            <div className="w-28"><Field label="Name" htmlFor="type-name"><Input id="type-name" name="name" required placeholder="2 BHK" maxLength={60} /></Field></div>
            <div className="w-36">
              <Field label="Category" htmlFor="type-category">
                <Select id="type-category" name="category" defaultValue="APARTMENT">{UNIT_CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</Select>
              </Field>
            </div>
            <div className="w-24"><Field label="Bedrooms" htmlFor="type-bedrooms"><Input id="type-bedrooms" name="bedrooms" type="number" min={0} max={20} /></Field></div>
            <Button type="submit" busy={typeAct.busy}>Add type</Button>
          </form>
        )}
        {typeAct.error && <div className="mt-3"><Alert>{typeAct.error}</Alert></div>}
      </Card>

      {manageUnits && data.unitTypes.length > 0 && (
        <Card>
          <h3 className="mb-3 font-semibold text-slate-900">Add a unit</h3>
          <form
            className="grid gap-3 sm:grid-cols-3"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              const opt = (k: string) => (f.get(k) as string) || undefined;
              void unitAct.run(
                () =>
                  api(`/projects/${pid}/units`, {
                    method: 'POST',
                    json: {
                      unitNumber: f.get('unitNumber'),
                      unitTypeId: f.get('unitTypeId'),
                      towerId: opt('towerId'),
                      floor: opt('floor') !== undefined ? Number(f.get('floor')) : undefined,
                      carpetAreaSqft: f.get('carpetAreaSqft'),
                      facing: opt('facing'),
                    },
                  }).then(() => `Unit ${f.get('unitNumber')} added.`),
                form,
              );
            }}
          >
            <Field label="Unit number" htmlFor="u-number"><Input id="u-number" name="unitNumber" required maxLength={30} /></Field>
            <Field label="Unit type" htmlFor="u-type">
              <Select id="u-type" name="unitTypeId" required>{data.unitTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
            </Field>
            <Field label="Tower" htmlFor="u-tower">
              <Select id="u-tower" name="towerId" defaultValue=""><option value="">None</option>{data.towers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
            </Field>
            <Field label="Floor" htmlFor="u-floor"><Input id="u-floor" name="floor" type="number" min={-5} max={300} /></Field>
            <Field label="Carpet area (sq ft)" htmlFor="u-area"><Input id="u-area" name="carpetAreaSqft" required inputMode="decimal" pattern="\d{1,8}(\.\d{1,2})?" /></Field>
            <Field label="Facing" htmlFor="u-facing"><Input id="u-facing" name="facing" maxLength={30} /></Field>
            <div className="sm:col-span-3"><Button type="submit" busy={unitAct.busy}>Add unit</Button></div>
          </form>
          {unitAct.error && <div className="mt-3"><Alert>{unitAct.error}</Alert></div>}
          {unitAct.done && <div className="mt-3"><Alert tone="success">{unitAct.done}</Alert></div>}
        </Card>
      )}

      {manageUnits && data.unitTypes.length > 0 && (
        <Card>
          <h3 className="mb-1 font-semibold text-slate-900">Import units</h3>
          <p className="mb-3 text-sm text-slate-500">
            Paste rows from a spreadsheet with a header line: <code className="text-xs">unitNumber, unitType, tower, floor, carpetAreaSqft, builtUpAreaSqft, facing</code>.
            Unit types and towers are matched by name. If any row has a problem, nothing is imported.
          </p>
          <label htmlFor="import-csv" className="sr-only">Units to import</label>
          <textarea
            id="import-csv"
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
            rows={6}
            className="mb-3 block w-full rounded-md border border-slate-300 p-2 font-mono text-xs"
            placeholder={'unitNumber,unitType,tower,floor,carpetAreaSqft\nA-101,2 BHK,A,1,850'}
          />
          <Button
            busy={importAct.busy}
            disabled={!csv.trim()}
            onClick={() => {
              const rows = parseCsv(csv).map((r) => ({
                unitNumber: r.unitnumber ?? '',
                unitType: r.unittype ?? '',
                tower: r.tower || undefined,
                floor: r.floor || undefined,
                carpetAreaSqft: r.carpetareasqft ?? '',
                builtUpAreaSqft: r.builtupareasqft || undefined,
                facing: r.facing || undefined,
              }));
              void importAct.run(async () => {
                if (!rows.length) throw new ApiError({ status: 400, code: 'EMPTY', title: 'Nothing to import', detail: 'Paste a header line and at least one row.' });
                const res = await api<{ data: { imported: number } }>(`/projects/${pid}/units/import`, { method: 'POST', json: { rows } });
                setCsv('');
                return `${res.data.imported} units imported.`;
              });
            }}
          >
            Import
          </Button>
          {importAct.error && <div className="mt-3"><Alert>{importAct.error}</Alert></div>}
          {importAct.rowErrors.length > 0 && (
            <ul className="mt-2 max-h-48 overflow-y-auto text-sm text-red-800">
              {importAct.rowErrors.map((r, i) => <li key={i}>Row {r.row} ({r.field}): {r.message}</li>)}
            </ul>
          )}
          {importAct.done && <div className="mt-3"><Alert tone="success">{importAct.done}</Alert></div>}
        </Card>
      )}
    </div>
  );
}
