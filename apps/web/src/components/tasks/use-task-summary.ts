'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { TaskSummary, TASKS_CHANGED } from '@/lib/tasks';

/** The signed-in member's own open tasks by due bucket. Refreshes on navigation and after any task change. */
export function useTaskSummary(enabled: boolean) {
  const pathname = usePathname();
  const [summary, setSummary] = useState<TaskSummary | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    window.addEventListener(TASKS_CHANGED, bump);
    return () => window.removeEventListener(TASKS_CHANGED, bump);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api<{ data: TaskSummary }>('/tasks/summary')
      .then((r) => live && setSummary(r.data))
      .catch(() => live && setSummary(null));
    return () => {
      live = false;
    };
  }, [enabled, pathname, tick]);

  return enabled ? summary : null;
}
