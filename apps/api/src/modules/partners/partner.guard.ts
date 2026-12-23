import { CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { PartnerClaims, PartnerTokens } from './partner-tokens';

/** The signed-in partner user, resolved from the token on every request. Never taken from the URL or body. */
export interface PartnerContext {
  organizationId: string;
  partnerId: string;
  partnerUserId: string;
  sessionId: string;
  /** Used as app.user_id in tenant transactions and as the audit actor id. */
  userId: string;
  requestId?: string;
  ip?: string;
}

const unauthenticated = () => new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Sign in required' });

/** Guards the partner portal. Its routes are @Public() for the staff guard and use this one instead. */
@Injectable()
export class PartnerGuard implements CanActivate {
  constructor(
    private readonly tokens: PartnerTokens,
    private readonly db: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { partner?: PartnerContext; id?: string }>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthenticated();
    let claims: PartnerClaims;
    try {
      claims = await this.tokens.verify(header.slice(7));
    } catch {
      throw unauthenticated();
    }
    const session = await this.db.tenant({ organizationId: claims.oid, userId: claims.uid }, (tx) =>
      tx.partnerSession.findFirst({
        where: {
          id: claims.sid,
          organizationId: claims.oid,
          userId: claims.uid,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          user: { status: 'ACTIVE', partner: { status: 'ACTIVE' } },
        },
        select: { user: { select: { partnerId: true } } },
      }),
    );
    if (!session) throw unauthenticated();
    req.partner = {
      organizationId: claims.oid,
      partnerId: session.user.partnerId,
      partnerUserId: claims.uid,
      sessionId: claims.sid,
      userId: claims.uid,
      requestId: req.id ? String(req.id) : undefined,
      ip: req.ip,
    };
    return true;
  }
}

export const Partner = createParamDecorator((_: unknown, ctx: ExecutionContext): PartnerContext => {
  const req = ctx.switchToHttp().getRequest<{ partner?: PartnerContext }>();
  if (!req.partner) throw new Error('Partner context missing: route is not behind the partner guard');
  return req.partner;
});
