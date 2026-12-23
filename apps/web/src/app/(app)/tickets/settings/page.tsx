'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AssigneeSelect } from '@/components/tickets/fields';
import { Alert, Button, Card, Input, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { TICKET_CATEGORY, TICKET_PRIORITY, type TicketOptions, type TicketSettings } from '@/lib/tickets';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
/** Minutes after midnight -> "09:00". */
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const hours = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100);

export default function TicketSettingsPage() {
  const [settings, setSettings] = useState<TicketSettings | null>(null);
  const [people, setPeople] = useState<TicketOptions['assignees']>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    Promise.all([api<{ data: TicketSettings }>('/tickets/settings'), api<{ data: TicketOptions }>('/tickets/options')])
      .then(([s, o]) => {
        setSettings(s.data);
        setPeople(o.data.assignees);
      })
      .catch((e) => setNotice({ tone: 'error', text: message(e, 'Could not load the settings') }));
  }, []);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!settings) return;
    const f = new FormData(e.currentTarget);
    const minutes = (name: string) => Math.round(Number(f.get(name)) * 60);
    setBusy(true);
    setNotice(null);
    try {
      const r = await api<{ data: TicketSettings }>('/tickets/settings', {
        method: 'PUT',
        json: {
          routes: settings.routes.map(({ category }) => ({ category, assigneeId: f.get(`route-${category}`) || null })),
          targets: settings.targets.map(({ priority }) => ({
            priority,
            firstResponseMinutes: minutes(`first-${priority}`),
            resolveMinutes: minutes(`resolve-${priority}`),
          })),
        },
      });
      setSettings(r.data);
      setNotice({ tone: 'success', text: 'Saved. Tickets raised earlier keep their deadlines.' });
    } catch (err) {
      setNotice({ tone: 'error', text: message(err, 'Could not save') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-2 text-sm text-slate-500">
        <Link href="/tickets" className="hover:underline">
          Support tickets
        </Link>{' '}
        / <span className="text-slate-700">Settings</span>
      </nav>
      <PageHeader title="Support settings" description="Who gets new tickets, and how quickly they must be answered." />
      {!settings ? (
        notice ? (
          <Alert tone={notice.tone}>{notice.text}</Alert>
        ) : (
          <div className="flex justify-center p-8">
            <Spinner />
          </div>
        )
      ) : (
        <form onSubmit={save} className="space-y-6">
          <Card>
            <h2 className="font-semibold text-slate-900">Who gets new tickets</h2>
            <p className="mb-3 mt-1 text-sm text-slate-600">
              A category without a person stays unassigned, and everyone who can handle that customer&apos;s tickets is told.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {settings.routes.map(({ category, assignee }) => (
                <div key={category} className="space-y-1">
                  <label htmlFor={`route-${category}`} className="block text-sm font-medium text-slate-700">
                    {TICKET_CATEGORY[category]}
                  </label>
                  <AssigneeSelect
                    id={`route-${category}`}
                    name={`route-${category}`}
                    people={people}
                    current={assignee}
                    empty="Nobody"
                    defaultValue={assignee?.id ?? ''}
                  />
                </div>
              ))}
            </div>
          </Card>
          <Card>
            <h2 className="font-semibold text-slate-900">Deadlines</h2>
            <p className="mb-3 mt-1 text-sm text-slate-600">
              Hours are working hours, {clock(settings.workday.startMinute)} to {clock(settings.workday.endMinute)} every day, so one working
              day is {hours(settings.workday.endMinute - settings.workday.startMinute)} hours. 0 means no deadline. The time to resolve pauses
              while you wait for the customer.
            </p>
            <table className="w-full max-w-lg text-left text-sm">
              <caption className="sr-only">Working hours to answer and to resolve, for each priority</caption>
              <thead className="text-xs uppercase text-slate-500">
                <tr>
                  <th scope="col" className="py-1 pr-3">
                    Priority
                  </th>
                  <th scope="col" className="py-1 pr-3">
                    First answer (hours)
                  </th>
                  <th scope="col" className="py-1">
                    Resolved (hours)
                  </th>
                </tr>
              </thead>
              <tbody>
                {settings.targets.map((t) => (
                  <tr key={t.priority}>
                    <th scope="row" className="py-1 pr-3 font-medium text-slate-800">
                      {TICKET_PRIORITY[t.priority]}
                    </th>
                    {(
                      [
                        ['first', t.firstResponseMinutes, 'first answer'],
                        ['resolve', t.resolveMinutes, 'resolved'],
                      ] as const
                    ).map(([key, value, what]) => (
                      <td key={key} className="py-1 pr-3">
                        <Input
                          name={`${key}-${t.priority}`}
                          aria-label={`${TICKET_PRIORITY[t.priority]}: hours to ${what}`}
                          type="number"
                          min={0}
                          max={1600}
                          step="any"
                          required
                          defaultValue={hours(value)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </form>
      )}
    </>
  );
}
