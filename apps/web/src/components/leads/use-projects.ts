'use client';

import { useEffect, useState } from 'react';
import { api, Page } from '@/lib/api';

export interface ProjectOption {
  id: string;
  name: string;
}

/** Projects for pickers (first 200, which covers any realistic developer). */
export function useProjects(enabled = true) {
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  useEffect(() => {
    if (!enabled) return;
    api<Page<ProjectOption>>('/projects?limit=200')
      .then((r) => setProjects(r.data))
      .catch(() => setProjects([]));
  }, [enabled]);
  return projects;
}

/** Unit types of one project, for the "preferred unit type" picker. */
export function useUnitTypes(projectId: string) {
  const [types, setTypes] = useState<ProjectOption[]>([]);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    api<{ data: ProjectOption[] }>(`/projects/${projectId}/unit-types`)
      .then((r) => live && setTypes(r.data))
      .catch(() => live && setTypes([]));
    return () => {
      live = false;
    };
  }, [projectId]);
  return projectId ? types : [];
}
