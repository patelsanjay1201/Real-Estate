export type ProjectStatus = 'PLANNED' | 'PRE_LAUNCH' | 'LAUNCHED' | 'READY_TO_MOVE' | 'COMPLETED';
export type UnitStatus = 'AVAILABLE' | 'HELD' | 'RESERVED' | 'BLOCKED' | 'BOOKED' | 'SOLD';
export type PriceListStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';

export interface Project {
  id: string;
  companyId: string;
  name: string;
  city: string;
  locality: string | null;
  reraNumber: string | null;
  status: ProjectStatus;
  possessionDate: string | null;
  description: string | null;
  version: number;
}
export interface Tower {
  id: string;
  name: string;
  floors: number | null;
}
export interface UnitType {
  id: string;
  name: string;
  category: string;
  bedrooms: number | null;
}
export interface Hold {
  id: string;
  heldById: string;
  note: string | null;
  expiresAt: string;
}
export interface Unit {
  id: string;
  projectId: string;
  towerId: string | null;
  unitTypeId: string;
  unitNumber: string;
  floor: number | null;
  carpetAreaSqft: string;
  facing: string | null;
  status: UnitStatus;
  blockedReason: string | null;
  listPriceMinor?: string | null;
  activeHold: Hold | null;
  version: number;
}
export interface PriceList {
  id: string;
  name: string;
  status: PriceListStatus;
  createdById: string;
  submittedById: string | null;
  rejectionReason: string | null;
  itemCount?: number;
  createdAt: string;
}
export interface Summary {
  total: number;
  unpriced: number;
  byStatus: Partial<Record<UnitStatus, number>>;
  byUnitType: { unitTypeId: string; name: string; byStatus: Partial<Record<UnitStatus, number>> }[];
}

export const PROJECT_STATUSES: ProjectStatus[] = ['PLANNED', 'PRE_LAUNCH', 'LAUNCHED', 'READY_TO_MOVE', 'COMPLETED'];
export const UNIT_STATUSES: UnitStatus[] = ['AVAILABLE', 'HELD', 'RESERVED', 'BLOCKED', 'BOOKED', 'SOLD'];
export const UNIT_CATEGORIES = ['APARTMENT', 'VILLA', 'ROW_HOUSE', 'PLOT', 'SHOP', 'OFFICE'] as const;

export const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

export const unitTone = { AVAILABLE: 'green', HELD: 'amber', RESERVED: 'amber', BLOCKED: 'neutral', BOOKED: 'red', SOLD: 'red' } as const;
export const unitCell: Record<UnitStatus, string> = {
  AVAILABLE: 'border-green-300 bg-green-50 text-green-900',
  HELD: 'border-amber-300 bg-amber-50 text-amber-900',
  RESERVED: 'border-orange-300 bg-orange-50 text-orange-900',
  BLOCKED: 'border-slate-300 bg-slate-100 text-slate-600',
  BOOKED: 'border-red-300 bg-red-50 text-red-900',
  SOLD: 'border-red-400 bg-red-100 text-red-900',
};

export interface ProjectData {
  project: Project;
  towers: Tower[];
  unitTypes: UnitType[];
  units: Unit[];
  currency: string;
}

export interface TabProps {
  data: ProjectData;
  reload: () => Promise<void>;
}
