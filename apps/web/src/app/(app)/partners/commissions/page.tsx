'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CommissionList } from '@/components/partners/commission-list';
import { PageHeader } from '@/components/ui';
import { useAuth } from '@/lib/auth';

export default function CommissionsPage() {
  const { can } = useAuth();
  const views = [
    ...(can('partner:commission:manage')
      ? [
          { key: 'draft', label: 'To check', query: '&status=DRAFT', empty: 'A commission appears here when a protected customer’s booking is confirmed.' },
          { key: 'pay', label: 'To pay', query: '&status=APPROVED', empty: 'Approved commissions wait here until they are marked as paid.' },
        ]
      : []),
    ...(can('partner:commission:approve')
      ? [{ key: 'mine', label: 'Waiting for my decision', query: '&awaitingMyDecision=yes', empty: 'No commission is waiting for you.' }]
      : []),
    { key: 'recover', label: 'To get back', query: '&toRecover=yes', empty: 'Commissions paid on a booking that was cancelled later show here.' },
    { key: 'all', label: 'All', query: '', empty: 'No commissions yet.' },
  ];
  const [key, setKey] = useState<string | null>(null);
  const view = views.find((v) => v.key === key) ?? views[0];

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/partners" className="underline">
          Channel partners
        </Link>
      </p>
      <PageHeader
        title="Partner commissions"
        description="One person checks and sends a commission, another approves it, and it is marked paid once your bank has paid it."
      />
      <div role="group" aria-label="Show commissions" className="mb-4 flex flex-wrap gap-2">
        {views.map((v) => (
          <button
            key={v.key}
            type="button"
            aria-pressed={v.key === view.key}
            onClick={() => setKey(v.key)}
            className={`rounded-full px-3 py-1 text-sm ${v.key === view.key ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700'}`}
          >
            {v.label}
          </button>
        ))}
      </div>
      <CommissionList key={view.key} query={view.query} empty={view.empty} />
    </>
  );
}
