'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { toMinor } from '@/lib/money';
import { Partner, percentToBps } from '@/lib/partners';

/** "5000000" paise as the rupees a person would type: "50000". */
const rupees = (minor: string | null | undefined) => (minor ? `${minor.slice(0, -2) || '0'}${minor.endsWith('00') ? '' : `.${minor.slice(-2)}`}` : '');

/** Adds a partner, or changes one. Only changed fields are sent, so a masked tax number is never saved back. */
export function PartnerForm({ partner, onSaved, onCancel }: { partner?: Partner; onSaved: (p: Partner) => void; onCancel: () => void }) {
  const { can } = useAuth();
  const [type, setType] = useState<string>(partner?.commission?.type ?? 'PERCENT');
  const [members, setMembers] = useState<{ id: string; fullName: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taxVisible = can('partner:commission:manage');

  useEffect(() => {
    if (!can('lead:assign')) return;
    api<{ data: { id: string; fullName: string }[] }>('/leads/assignees')
      .then((r) => setMembers(r.data))
      .catch(() => setMembers([]));
  }, [can]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const str = (k: string) => ((f.get(k) as string) || '').trim();
    const json: Record<string, unknown> = {};
    const before: Record<string, string> = {
      firmName: partner?.firmName ?? '',
      reraNumber: partner?.reraNumber ?? '',
      contactName: partner?.contactName ?? '',
      phone: partner?.phone ?? '',
      email: partner?.email ?? '',
      city: partner?.city ?? '',
      pan: partner?.pan ?? '',
      gstin: partner?.gstin ?? '',
      notes: partner?.notes ?? '',
      managerId: partner?.manager?.id ?? '',
    };
    for (const [k, old] of Object.entries(before)) if (f.has(k) && str(k) !== old) json[k] = str(k) || null;
    const rate = str('rate');
    const old = partner?.commission;
    const unchanged = old?.type === type && rate === (type === 'PERCENT' ? String((old.rateBps ?? 0) / 100) : rupees(old.fixedMinor));
    if (rate && !unchanged) {
      json.commissionType = type;
      if (type === 'PERCENT') {
        const bps = percentToBps(rate);
        if (!bps) return setError('Enter a percentage between 0.01 and 100, such as 2 or 1.75');
        json.commissionRateBps = bps;
      } else {
        const minor = toMinor(rate);
        if (!minor || minor === '0') return setError('Enter the commission as an amount in rupees');
        json.commissionFixedMinor = minor;
      }
    } else if (!rate && old) return setError('Enter the commission; it can be changed but not removed');
    setBusy(true);
    setError(null);
    try {
      const r = partner
        ? await api<{ data: Partner }>(`/partners/${partner.id}`, { method: 'PATCH', json, headers: { 'If-Match': String(partner.version) } })
        : await api<{ data: Partner }>('/partners', { method: 'POST', json });
      onSaved(r.data);
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this partner. Reload the page and try again.'
          : err instanceof ApiError
            ? err.message
            : 'Could not save the partner',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-4">
        <h2 className="font-semibold text-slate-900">{partner ? 'Edit partner' : 'New partner'}</h2>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Firm name" htmlFor="p-firm">
            <Input id="p-firm" name="firmName" required minLength={2} maxLength={150} defaultValue={partner?.firmName} />
          </Field>
          <Field label="RERA agent registration number" htmlFor="p-rera" hint="Needed before the partner can be activated">
            <Input id="p-rera" name="reraNumber" maxLength={60} defaultValue={partner?.reraNumber ?? ''} />
          </Field>
          <Field label="Contact person" htmlFor="p-contact">
            <Input id="p-contact" name="contactName" required minLength={2} maxLength={120} defaultValue={partner?.contactName} />
          </Field>
          <Field label="Phone" htmlFor="p-phone">
            <Input id="p-phone" name="phone" type="tel" required defaultValue={partner?.phone} />
          </Field>
          <Field label="Email" htmlFor="p-email">
            <Input id="p-email" name="email" type="email" defaultValue={partner?.email ?? ''} />
          </Field>
          <Field label="City" htmlFor="p-city">
            <Input id="p-city" name="city" maxLength={100} defaultValue={partner?.city ?? ''} />
          </Field>
          {taxVisible && (
            <>
              <Field label="PAN" htmlFor="p-pan">
                <Input id="p-pan" name="pan" placeholder="ABCDE1234F" defaultValue={partner?.pan ?? ''} />
              </Field>
              <Field label="GSTIN" htmlFor="p-gstin">
                <Input id="p-gstin" name="gstin" placeholder="27ABCDE1234F1Z5" defaultValue={partner?.gstin ?? ''} />
              </Field>
            </>
          )}
          <Field label="Commission is" htmlFor="p-ctype">
            <Select id="p-ctype" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="PERCENT">A percentage of the agreed price</option>
              <option value="FIXED">A fixed amount per booking</option>
            </Select>
          </Field>
          <Field
            label={type === 'PERCENT' ? 'Percentage' : 'Amount in rupees'}
            htmlFor="p-rate"
            hint={partner ? 'A change applies to customers registered from now on' : undefined}
          >
            <Input
              key={type}
              id="p-rate"
              name="rate"
              inputMode="decimal"
              placeholder={type === 'PERCENT' ? '2' : '50,000'}
              defaultValue={
                partner?.commission?.type !== type
                  ? ''
                  : type === 'PERCENT'
                    ? String((partner.commission.rateBps ?? 0) / 100)
                    : rupees(partner.commission.fixedMinor)
              }
            />
          </Field>
          {members.length > 0 && (
            <Field label="Looked after by" htmlFor="p-manager" hint="Told about new customers, and gets their leads when no assignment rule fits">
              <Select key={members.length} id="p-manager" name="managerId" defaultValue={partner?.manager?.id ?? ''}>
                <option value="">Nobody</option>
                {partner?.manager && !members.some((m) => m.id === partner.manager!.id) && (
                  <option value={partner.manager.id}>{partner.manager.fullName}</option>
                )}
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.fullName}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Notes" htmlFor="p-notes">
            <Input id="p-notes" name="notes" maxLength={2000} defaultValue={partner?.notes ?? ''} />
          </Field>
        </div>
        <div className="flex gap-2">
          <Button type="submit" busy={busy}>
            {partner ? 'Save' : 'Add partner'}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
