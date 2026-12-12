/**
 * Permission keys and seeded system roles for Milestone 1.1.
 * Later modules append their own keys here; the seed job upserts them.
 * Source of truth for the matrix: design package, section 4.
 */
export const PERMISSIONS = {
  'org:read': 'View organization settings and hierarchy',
  'org:update': 'Change organization settings and hierarchy',
  'member:read': 'View members',
  'member:manage': 'Invite, update and deactivate members',
  'role:read': 'View roles and permissions',
  'role:manage': 'Create and change roles',
  'audit:read': 'Read the audit log',
} as const;

export type PermissionKey = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as PermissionKey[];

export interface SystemRoleDef {
  key: string;
  name: string;
  scope: 'OWN' | 'TEAM' | 'BRANCH' | 'COMPANY' | 'ORGANIZATION';
  permissions: PermissionKey[];
}

export const SYSTEM_ROLES: SystemRoleDef[] = [
  { key: 'org_owner', name: 'Org Owner', scope: 'ORGANIZATION', permissions: ALL_PERMISSIONS },
  {
    key: 'org_admin',
    name: 'Org Admin',
    scope: 'ORGANIZATION',
    permissions: ['org:read', 'org:update', 'member:read', 'member:manage', 'role:read', 'role:manage', 'audit:read'],
  },
  { key: 'sales_head', name: 'Sales Head', scope: 'COMPANY', permissions: ['org:read', 'member:read', 'role:read'] },
  { key: 'sales_manager', name: 'Sales Manager', scope: 'TEAM', permissions: ['org:read', 'member:read'] },
  { key: 'sales_executive', name: 'Sales Executive', scope: 'OWN', permissions: ['org:read'] },
  { key: 'presales', name: 'Presales / Tele-caller', scope: 'OWN', permissions: ['org:read'] },
  { key: 'marketing_manager', name: 'Marketing Manager', scope: 'COMPANY', permissions: ['org:read'] },
  { key: 'crm_executive', name: 'CRM / Post-sales Executive', scope: 'BRANCH', permissions: ['org:read'] },
  { key: 'finance', name: 'Finance', scope: 'COMPANY', permissions: ['org:read'] },
];
