'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Badge, Card } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { daysLeft, LeadRegistration, REGISTRATION_STATUS, registrationTone } from '@/lib/partners';
import { useOrgTime } from '@/lib/time';

/** On the lead page: which channel partner this customer is protected for, and for how long. Hidden when there is none. */
export function LeadPartner({ leadId, version }: { leadId: string; version: number }) {
  const { can } = useAuth();
  const time = useOrgTime();
  const [rows, setRows] = useState<LeadRegistration[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api<{ data: LeadRegistration[] }>(`/leads/${leadId}/partner-registrations`)
      .then((r) => {
        if (!live) return;
        setRows(r.data);
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [leadId, version]);

  if (failed)
    return (
      <Card>
        <h2 className="font-semibold text-slate-900">Channel partner</h2>
        <p className="mt-1 text-sm text-slate-500">Could not load the channel partner of this customer.</p>
      </Card>
    );
  if (!rows.length) return null;
  return (
    <Card>
      <h2 className="mb-2 font-semibold text-slate-900">Channel partner</h2>
      <ul className="space-y-3 text-sm">
        {rows.map((r) => (
          <li key={r.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {can('partner:read') ? (
                <Link href={`/partners/${r.partner.id}`} className="font-medium underline">
                  {r.partner.firmName}
                </Link>
              ) : (
                <span className="font-medium">{r.partner.firmName}</span>
              )}
              <Badge tone={registrationTone(r.status)}>{REGISTRATION_STATUS[r.status]}</Badge>
            </div>
            <p className="text-slate-600">
              Registered {time.date(r.registeredAt)}
              {r.status === 'PROTECTED' &&
                r.protectedUntil &&
                ` · until ${time.date(r.protectedUntil)} (${daysLeft(r.protectedUntil)} days left)`}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
