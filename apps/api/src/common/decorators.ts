import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '@reos/db';
import type { TenantContext } from './tenant-context';

export const IS_PUBLIC = 'isPublic';
/** Skips authentication. Use only for login, refresh, invitation accept and health. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ALLOW_WITHOUT_MFA = 'allowWithoutMfa';
/**
 * Reachable by a member whose role requires MFA before they have set it up: only what they
 * need to set it up (their profile, the MFA routes, switching organization).
 */
export const AllowWithoutMfa = () => SetMetadata(ALLOW_WITHOUT_MFA, true);

export const PERMISSIONS_KEY = 'permissions';
/** All listed permissions are required. */
export const RequirePermissions = (...keys: PermissionKey[]) => SetMetadata(PERMISSIONS_KEY, keys);

export const Tenant = createParamDecorator((_: unknown, ctx: ExecutionContext): TenantContext => {
  const req = ctx.switchToHttp().getRequest<{ tenant?: TenantContext }>();
  if (!req.tenant) throw new Error('Tenant context missing: route is not behind the auth guard');
  return req.tenant;
});
