import { createHash, randomBytes } from 'node:crypto';

export const newOpaqueToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface AccessClaims {
  sub: string; // user id
  oid: string; // organization id
  mid: string; // membership id
  sid: string; // session (refresh family) id
}
