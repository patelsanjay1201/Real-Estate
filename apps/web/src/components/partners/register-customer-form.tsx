'use client';

import { useState } from 'react';
import { Alert, Button, Field, Input, Select } from '@/components/ui';
import { ApiError } from '@/lib/api';

export interface RegisterInput {
  fullName: string;
  phone: string;
  email?: string;
  projectId?: string;
  requirements?: string;
  customerConsent: boolean;
}

/** Registers a customer for a partner; used by staff and in the partner portal. */
export function RegisterCustomerForm({
  projects,
  submit,
}: {
  projects: { id: string; name: string }[];
  /** Saves it and says what to show; throws ApiError on failure. */
  submit: (input: RegisterInput) => Promise<{ tone: 'success' | 'warning'; text: string }>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const str = (k: string) => ((f.get(k) as string) || '').trim();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(
        await submit({
          fullName: str('fullName'),
          phone: str('phone'),
          email: str('email') || undefined,
          projectId: str('projectId') || undefined,
          requirements: str('requirements') || undefined,
          customerConsent: f.get('consent') === 'on',
        }),
      );
      form.reset();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not register the customer');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {error && <Alert>{error}</Alert>}
      {done && <Alert tone={done.tone}>{done.text}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer's name" htmlFor="rc-name">
          <Input id="rc-name" name="fullName" required minLength={2} maxLength={120} autoComplete="off" />
        </Field>
        <Field label="Customer's phone" htmlFor="rc-phone">
          <Input id="rc-phone" name="phone" type="tel" required autoComplete="off" />
        </Field>
        <Field label="Customer's email" htmlFor="rc-email">
          <Input id="rc-email" name="email" type="email" autoComplete="off" />
        </Field>
        <Field label="Project" htmlFor="rc-project">
          <Select id="rc-project" name="projectId" defaultValue="">
            <option value="">Not decided</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="What they are looking for" htmlFor="rc-req">
        <Input id="rc-req" name="requirements" maxLength={2000} placeholder="3 BHK, high floor, budget 1.2 crore" />
      </Field>
      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" name="consent" required className="mt-0.5" />
        The customer agreed that their details are shared and that they may be called.
      </label>
      <Button type="submit" busy={busy}>
        Register customer
      </Button>
    </form>
  );
}
