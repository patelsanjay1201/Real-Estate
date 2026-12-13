import { CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { PortalClaims, PortalTokens } from './portal-tokens';

/** The signed-in customer, resolved from the portal token on every request. Never taken from the URL or body. */
export interface CustomerContext {
  organizationId: string;
  accountId: string;
  contactId: string;
  sessionId: string;
  /** Used as app.user_id in tenant transactions and as the audit actor id. */
  userId: string;
  requestId?: string;
  ip?: string;
}

const unauthenticated = () => new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Sign in required' });

/** Guards the customer portal. Portal routes are @Public() for the staff guard and use this one instead. */
@Injectable()
export class PortalGuard implements CanActivate {
  constructor(
    private readonly tokens: PortalTokens,
    private readonly db: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { customer?: CustomerContext; id?: string }>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthenticated();
    let claims: PortalClaims;
    try {
      claims = await this.tokens.verify(header.slice(7));
    } catch {
      throw unauthenticated();
    }
    const session = await this.db.tenant({ organizationId: claims.oid, userId: claims.aid }, (tx) =>
      tx.portalSession.findFirst({
        where: {
          id: claims.sid,
          organizationId: claims.oid,
          accountId: claims.aid,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          account: { status: 'ACTIVE' },
        },
        select: { account: { select: { contactId: true } } },
      }),
    );
    if (!session) throw unauthenticated();
    req.customer = {
      organizationId: claims.oid,
      accountId: claims.aid,
      contactId: session.account.contactId,
      sessionId: claims.sid,
      userId: claims.aid,
      requestId: req.id ? String(req.id) : undefined,
      ip: req.ip,
    };
    return true;
  }
}

export const Customer = createParamDecorator((_: unknown, ctx: ExecutionContext): CustomerContext => {
  const req = ctx.switchToHttp().getRequest<{ customer?: CustomerContext }>();
  if (!req.customer) throw new Error('Customer context missing: route is not behind the portal guard');
  return req.customer;
});
