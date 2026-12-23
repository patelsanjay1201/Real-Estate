import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

export interface PartnerClaims {
  oid: string; // organization id
  uid: string; // partner user id
  sid: string; // partner session id
}

export const PARTNER_SESSION_HOURS = 12;

/**
 * Partner portal tokens have their own key and audience, so a staff, customer portal and partner portal
 * token are each refused by the other two.
 */
@Injectable()
export class PartnerTokens {
  private readonly jwt: JwtService;
  constructor(config: ConfigService) {
    const secret = createHmac('sha256', config.getOrThrow<string>('JWT_ACCESS_SECRET')).update('reos-partner-v1').digest('base64url');
    this.jwt = new JwtService({
      secret,
      signOptions: { algorithm: 'HS256', issuer: 'reos-api', audience: 'reos-partner', expiresIn: `${PARTNER_SESSION_HOURS}h` },
      verifyOptions: { algorithms: ['HS256'], issuer: 'reos-api', audience: 'reos-partner' },
    });
  }

  sign(claims: PartnerClaims) {
    return this.jwt.signAsync({ ...claims });
  }

  verify(token: string) {
    return this.jwt.verifyAsync<PartnerClaims>(token);
  }
}
