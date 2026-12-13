import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

export interface PortalClaims {
  oid: string; // organization id
  aid: string; // portal account id
  sid: string; // portal session id
}

/** How long a portal sign-in lasts. Customers sign in again with a new email code after this. */
export const PORTAL_SESSION_HOURS = 12;

/**
 * Portal tokens are signed with a key derived from the staff secret and carry their own audience, so a
 * staff token is never accepted by the portal and a portal token is never accepted by the staff API.
 */
@Injectable()
export class PortalTokens {
  private readonly jwt: JwtService;
  constructor(config: ConfigService) {
    const secret = createHmac('sha256', config.getOrThrow<string>('JWT_ACCESS_SECRET')).update('reos-portal-v1').digest('base64url');
    this.jwt = new JwtService({
      secret,
      signOptions: { algorithm: 'HS256', issuer: 'reos-api', audience: 'reos-portal', expiresIn: `${PORTAL_SESSION_HOURS}h` },
      verifyOptions: { algorithms: ['HS256'], issuer: 'reos-api', audience: 'reos-portal' },
    });
  }

  sign(claims: PortalClaims) {
    return this.jwt.signAsync({ ...claims });
  }

  verify(token: string) {
    return this.jwt.verifyAsync<PortalClaims>(token);
  }
}
