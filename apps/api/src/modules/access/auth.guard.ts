import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { PermissionKey } from '@reos/db';
import type { Request } from 'express';
import { IS_PUBLIC } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import type { AccessClaims } from '../auth/tokens';
import { widestScope } from './scope';

const unauthenticated = () => new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Sign in required' });

/**
 * Global guard. Verifies the access token, then re-reads the membership on every
 * request so a deactivated member, a suspended organization or a revoked session
 * loses access immediately rather than when the token expires.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly db: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;

    const req = context.switchToHttp().getRequest<Request & { tenant?: TenantContext; sessionId?: string; id?: string }>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthenticated();

    let claims: AccessClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessClaims>(header.slice(7));
    } catch {
      throw unauthenticated();
    }

    const loaded = await this.db.tenant({ organizationId: claims.oid, userId: claims.sub }, async (tx) => {
      const sessionAlive = await tx.refreshToken.count({ where: { familyId: claims.sid, userId: claims.sub, revokedAt: null } });
      if (!sessionAlive) return null;
      return tx.membership.findFirst({
        where: { id: claims.mid, userId: claims.sub, organizationId: claims.oid, status: 'ACTIVE', organization: { status: 'ACTIVE' } },
        include: { roles: { include: { role: { include: { permissions: true } } } } },
      });
    });
    if (!loaded) throw unauthenticated();

    const roles = loaded.roles.map((r) => r.role);
    req.tenant = {
      userId: claims.sub,
      organizationId: claims.oid,
      membershipId: claims.mid,
      permissions: new Set(roles.flatMap((r) => r.permissions.map((p) => p.permissionKey as PermissionKey))),
      scope: widestScope(roles.map((r) => r.scope)),
      requestId: req.id ? String(req.id) : undefined,
      ip: req.ip,
    };
    req.sessionId = claims.sid;
    return true;
  }
}
