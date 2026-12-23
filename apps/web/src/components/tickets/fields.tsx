'use client';

import { Select } from '@/components/ui';
import { TICKET_CATEGORY, TICKET_PRIORITY, type TicketCategory, type TicketPriority } from '@/lib/tickets';

type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement>;

export const TextArea = ({ className = '', ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea
    rows={4}
    {...props}
    className={`block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500 ${className}`}
  />
);

/** Categories; `empty` adds a first choice with no value. */
export const CategorySelect = ({ empty, ...props }: SelectProps & { empty?: string }) => (
  <Select {...props}>
    {empty && <option value="">{empty}</option>}
    {(Object.keys(TICKET_CATEGORY) as TicketCategory[]).map((c) => (
      <option key={c} value={c}>
        {TICKET_CATEGORY[c]}
      </option>
    ))}
  </Select>
);

export const PrioritySelect = ({ empty, ...props }: SelectProps & { empty?: string }) => (
  <Select {...props}>
    {empty && <option value="">{empty}</option>}
    {(Object.keys(TICKET_PRIORITY) as TicketPriority[]).map((p) => (
      <option key={p} value={p}>
        {TICKET_PRIORITY[p]}
      </option>
    ))}
  </Select>
);

/** Members who can take tickets. A current person who no longer can stays visible until someone else is chosen. */
export const AssigneeSelect = ({
  people,
  current,
  empty,
  ...props
}: SelectProps & { people: { id: string; fullName: string }[]; current?: { id: string; fullName: string } | null; empty: string }) => (
  <Select {...props}>
    <option value="">{empty}</option>
    {current && !people.some((p) => p.id === current.id) && <option value={current.id}>{current.fullName} (cannot take tickets now)</option>}
    {people.map((p) => (
      <option key={p.id} value={p.id}>
        {p.fullName}
      </option>
    ))}
  </Select>
);
