import type { DataScope, PermissionKey } from '@reos/db';

/** Resolved server-side on every authenticated request. Never taken from the request body. */
export interface TenantContext {
  userId: string;
  organizationId: string;
  membershipId: string;
  permissions: ReadonlySet<PermissionKey>;
  /** Widest data scope across the member's roles. */
  scope: DataScope;
  requestId?: string;
  ip?: string;
}
