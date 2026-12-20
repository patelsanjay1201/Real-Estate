'use client';

import { useEffect, useState } from 'react';
import { Select } from '@/components/ui';
import { api } from '@/lib/api';
import type { CampaignOption } from '@/lib/campaigns';

/** Campaigns that may be picked for a lead or a lead source (every campaign not archived). */
export function useCampaignOptions(enabled = true) {
  const [options, setOptions] = useState<CampaignOption[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api<{ data: CampaignOption[] }>('/campaigns/options')
      .then((r) => live && setOptions(r.data))
      .catch(() => live && setOptions([]));
    return () => {
      live = false;
    };
  }, [enabled]);
  return options;
}

/**
 * A campaign picker. Shows nothing when there are no campaigns, so forms stay as they were for
 * organizations that do not use campaign records yet.
 */
export function CampaignPicker({
  id,
  name,
  defaultValue,
  options,
  emptyLabel = 'No campaign',
}: {
  id: string;
  name: string;
  defaultValue?: string | null;
  options: CampaignOption[];
  emptyLabel?: string;
}) {
  return (
    <Select id={id} name={name} defaultValue={defaultValue ?? ''}>
      <option value="">{emptyLabel}</option>
      {options.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name} ({c.code}) · {c.company.name}
        </option>
      ))}
    </Select>
  );
}
