import { ForbiddenException } from '@nestjs/common';
import type { PermissionKey } from '@reos/db';
import type { TenantContext } from '../../common/tenant-context';
import { assertNoEscalation } from './roles.service';

const ctx = (perms: PermissionKey[]): TenantContext => ({
  userId: 'u',
  organizationId: 'o',
  membershipId: 'm',
  permissions: new Set(perms),
  scope: 'ORGANIZATION',
});

describe('assertNoEscalation', () => {
  it('allows granting a subset of your own permissions', () => {
    expect(() => assertNoEscalation(ctx(['member:read', 'member:manage']), ['member:read'])).not.toThrow();
  });
  it('refuses any permission you do not hold and names it', () => {
    expect(() => assertNoEscalation(ctx(['member:read']), ['member:read', 'audit:read'])).toThrow(ForbiddenException);
    expect(() => assertNoEscalation(ctx(['member:read']), ['audit:read'])).toThrow(/audit:read/);
  });
});
