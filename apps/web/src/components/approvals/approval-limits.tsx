'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { Alert, Button, Card, Input, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatMoney, toMinor } from '@/lib/money';

interface Role {
  id: string;
  key: string;
  name: string;
}
interface Rule {
  id: string;
  role: Role;
  maxAmountMinor: string | null;
  currency: string;
  version: number;
  createdAt: string;
}
interface ActionRules {
  action: string;
  label: string;
  currency: string;
  ownerUnlimited: boolean;
  rules: Rule[];
}
/** What the form holds per role: cannot approve, up to an amount, or any amount. */
type Choice = { mode: 'none' | 'limit' | 'unlimited'; amount: string };

const OWNER = 'org_owner';
/** Minor units as a typed amount: 5000000 → "50000", 5000050 → "50000.50". */
const rupees = (minor: string) => {
  const v = BigInt(minor);
  const paise = v % BigInt(100);
  return paise === BigInt(0) ? (v / BigInt(100)).toString() : `${v / BigInt(100)}.${paise.toString().padStart(2, '0')}`;
};

/**
 * How much each role may approve, for example campaign budgets (ADR 0032). Saving makes a new version of
 * each changed rule; requests already waiting keep the limit they were sent under if it was stricter.
 */
export function ApprovalLimits() {
  const [actions, setActions] = useState<ActionRules[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [a, r] = await Promise.all([api<{ data: ActionRules[] }>('/approval-rules'), api<{ data: Role[] }>('/roles')]);
      setActions(a.data);
      setRoles(r.data.filter((x) => x.key !== OWNER));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the approval limits');
    }
  }, []);

  useEffect(() => {
    // Fetch on mount; state is set only after the requests resolve.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <Card>
      <h2 className="font-semibold text-slate-900">Approval limits</h2>
      <p className="mb-3 mt-1 text-sm text-slate-500">
        How much each role may approve. The Owner may always approve any amount. Someone never approves their own request.
      </p>
      {error && <Alert>{error}</Alert>}
      {!actions && !error && <Spinner />}
      {actions?.map((a) => <ActionForm key={a.action} rules={a} roles={roles} onSaved={setActions} />)}
    </Card>
  );
}

function ActionForm({ rules, roles, onSaved }: { rules: ActionRules; roles: Role[]; onSaved: (next: ActionRules[]) => void }) {
  const initial = useCallback(
    () =>
      Object.fromEntries(
        roles.map((r) => {
          const rule = rules.rules.find((x) => x.role.id === r.id);
          const c: Choice = !rule
            ? { mode: 'none', amount: '' }
            : rule.maxAmountMinor === null
              ? { mode: 'unlimited', amount: '' }
              : { mode: 'limit', amount: rupees(rule.maxAmountMinor) };
          return [r.id, c];
        }),
      ) as Record<string, Choice>,
    [roles, rules],
  );
  const [choices, setChoices] = useState<Record<string, Choice>>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const headingId = useId();

  useEffect(() => {
    // Reset the form when the saved rules or the roles change.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setChoices(initial());
  }, [initial]);

  const set = (roleId: string, c: Partial<Choice>) => {
    setSaved(false);
    setChoices((prev) => ({ ...prev, [roleId]: { ...(prev[roleId] ?? { mode: 'none', amount: '' }), ...c } }));
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const limits: { roleId: string; maxAmountMinor: string | null }[] = [];
    for (const r of roles) {
      const c = choices[r.id];
      if (!c || c.mode === 'none') continue;
      if (c.mode === 'unlimited') {
        limits.push({ roleId: r.id, maxAmountMinor: null });
        continue;
      }
      const minor = toMinor(c.amount);
      if (!minor) {
        setError(`Enter an amount for ${r.name}, or choose "Cannot approve"`);
        return;
      }
      limits.push({ roleId: r.id, maxAmountMinor: minor });
    }
    setBusy(true);
    try {
      await api(`/approval-rules/${rules.action}`, { method: 'PUT', json: { limits } });
      const r = await api<{ data: ActionRules[] }>('/approval-rules');
      onSaved(r.data);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the limits');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} aria-labelledby={headingId} className="mt-2">
      <h3 id={headingId} className="text-sm font-medium text-slate-800">
        {rules.label} <span className="font-normal text-slate-500">({rules.currency})</span>
      </h3>
      <table className="mt-2 w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
            <th className="py-1 pr-3 font-medium">Role</th>
            <th className="py-1 pr-3 font-medium">May approve</th>
            <th className="py-1 font-medium">Version</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          <tr>
            <td className="py-2 pr-3">Org Owner</td>
            <td className="py-2 pr-3 text-slate-600">Any amount (always)</td>
            <td className="py-2 text-slate-400">—</td>
          </tr>
          {roles.map((r) => {
            const c = choices[r.id] ?? { mode: 'none', amount: '' };
            const rule = rules.rules.find((x) => x.role.id === r.id);
            return (
              <tr key={r.id}>
                <td className="py-2 pr-3">{r.name}</td>
                <td className="py-2 pr-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="sr-only" htmlFor={`mode-${rules.action}-${r.id}`}>
                      What {r.name} may approve
                    </label>
                    <select
                      id={`mode-${rules.action}-${r.id}`}
                      value={c.mode}
                      onChange={(e) => set(r.id, { mode: e.target.value as Choice['mode'] })}
                      className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
                    >
                      <option value="none">Cannot approve</option>
                      <option value="limit">Up to an amount</option>
                      <option value="unlimited">Any amount</option>
                    </select>
                    {c.mode === 'limit' && (
                      <>
                        <label className="sr-only" htmlFor={`amount-${rules.action}-${r.id}`}>
                          Most {r.name} may approve, in {rules.currency}
                        </label>
                        <div className="w-40">
                          <Input
                            id={`amount-${rules.action}-${r.id}`}
                            inputMode="decimal"
                            placeholder="50,000"
                            value={c.amount}
                            onChange={(e) => set(r.id, { amount: e.target.value })}
                          />
                        </div>
                        {toMinor(c.amount) && <span className="text-xs text-slate-500">{formatMoney(toMinor(c.amount), rules.currency)}</span>}
                      </>
                    )}
                  </div>
                </td>
                <td className="py-2 text-slate-500">{rule ? `v${rule.version}` : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error && (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      )}
      {saved && (
        <div className="mt-2">
          <Alert tone="success">Saved. Changed limits are a new version; the old ones are kept.</Alert>
        </div>
      )}
      <div className="mt-3">
        <Button type="submit" busy={busy}>
          Save limits
        </Button>
      </div>
    </form>
  );
}
