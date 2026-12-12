export type AssignmentMethod = 'ROUND_ROBIN' | 'LEAST_LOADED';

export interface AssignmentRule {
  id: string;
  name: string;
  position: number;
  active: boolean;
  sources: string[];
  project: { id: string; name: string } | null;
  method: AssignmentMethod;
  members: { id: string; fullName: string; eligible: boolean }[];
  assignedCount: number;
  lastAssignedAt: string | null;
  lastMemberId: string | null;
  version: number;
}

export interface PoolCandidate {
  id: string;
  fullName: string;
  email: string;
}

export const METHODS: Record<AssignmentMethod, { label: string; hint: string }> = {
  ROUND_ROBIN: { label: 'Take turns', hint: 'Each person in the list gets the next lead in turn.' },
  LEAST_LOADED: { label: 'Fewest open leads', hint: 'The person with the fewest open leads gets it; ties take turns.' },
};
