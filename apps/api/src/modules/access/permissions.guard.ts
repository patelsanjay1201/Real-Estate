import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PermissionKey } from '@reos/db';
import { IS_PUBLIC, PERMISSIONS_KEY } from '../../common/decorators';
import { forbidden } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';

/** Runs after AuthGuard. Data scope and approval limits are enforced in services, not here. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const required = this.reflector.getAllAndOverride<PermissionKey[]>(PERMISSIONS_KEY, targets) ?? [];
    const tenant = context.switchToHttp().getRequest<{ tenant?: TenantContext }>().tenant;
    if (!tenant) return false;
    if (!required.every((p) => tenant.permissions.has(p))) throw forbidden();
    return true;
  }
}
