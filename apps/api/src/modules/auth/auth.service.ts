import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { forbidden } from '../../common/errors';
import { AuditService } from '../audit/audit.service';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { LoginDto, SessionResponse } from './auth.dto';
import { type MfaChannel, MfaService, type MfaUsed } from './mfa/mfa.service';
import { PasswordService } from './password.service';
import { AccessClaims, newOpaqueToken, sha256 } from './tokens';

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface IssuedSession {
  session: SessionResponse;
  refreshToken: string;
  refreshExpiresAt: Date;
}

/** Second sign-in step: proves the password was right, for five minutes, and is useless as an access token. */
export const MFA_AUDIENCE = 'reos-mfa';
const MFA_CHALLENGE_TTL_SECONDS = 300;

interface MfaChallengeClaims {
  sub: string;
  oid: string;
  /** Fingerprint of the password hash, so a challenge dies when the password changes. */
  pwh: string;
}

export interface MfaChallenge {
  mfaRequired: true;
  mfaToken: string;
  expiresIn: number;
  /** The methods this account can use here, with where codes go (masked). Recovery codes always work too. */
  methods: { method: MfaChannel; to: string | null }[];
}

export type LoginResult = { issued: IssuedSession } | { challenge: MfaChallenge };

const pwFingerprint = (hash: string | null) => sha256(`mfa:${hash ?? ''}`).slice(0, 24);
const mfaChallengeInvalid = () =>
  new UnauthorizedException({
    code: 'MFA_CHALLENGE_INVALID',
    message: 'The sign-in attempt expired. Enter your email and password again.',
  });
const mfaCodeInvalid = () => new UnauthorizedException({ code: 'MFA_CODE_INVALID', message: 'That code is not right' });

const invalidCredentials = () => new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' });
const invalidRefresh = (code = 'INVALID_REFRESH') => new UnauthorizedException({ code, message: 'Session expired, sign in again' });

@Injectable()
export class AuthService {
  private readonly accessTtl: number;
  private readonly refreshTtlMs: number;
  private readonly maxFailures: number;

  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly mfa: MfaService,
    config: ConfigService,
  ) {
    this.accessTtl = config.getOrThrow<number>('JWT_ACCESS_TTL_SECONDS');
    this.refreshTtlMs = config.getOrThrow<number>('REFRESH_TTL_DAYS') * 86_400_000;
    this.maxFailures = config.getOrThrow<number>('LOGIN_MAX_FAILURES');
  }

  async login(dto: LoginDto, meta: RequestMeta): Promise<LoginResult> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.db.global((tx) => tx.user.findUnique({ where: { email } }));
    const now = new Date();

    if (user?.lockedUntil && user.lockedUntil > now) {
      await this.passwords.verify(null, dto.password); // keep timing uniform
      throw invalidCredentials();
    }
    const ok = await this.passwords.verify(user?.passwordHash, dto.password);
    if (!user || !ok) {
      if (user) await this.registerFailure(user.id, user.failedLogins + 1, meta);
      throw invalidCredentials();
    }
    const memberships = await this.activeMemberships(user.id);
    const chosen = dto.organizationSlug ? memberships.find((m) => m.organization.slug === dto.organizationSlug) : memberships[0];
    if (!chosen) throw forbidden('No active membership for this account');

    const methods = this.mfa.challengeMethods(user, await this.mfa.orgPolicy(chosen.organizationId, user.id));
    if (methods.length) {
      // Failures are not reset until the code is right too, so the lockout also limits guessing codes.
      const claims: MfaChallengeClaims = { sub: user.id, oid: chosen.organizationId, pwh: pwFingerprint(user.passwordHash) };
      const mfaToken = await this.jwt.signAsync(claims, { audience: MFA_AUDIENCE, expiresIn: MFA_CHALLENGE_TTL_SECONDS });
      return {
        challenge: {
          mfaRequired: true,
          mfaToken,
          expiresIn: MFA_CHALLENGE_TTL_SECONDS,
          methods: methods.map((m) => this.mfa.describe(user, m)),
        },
      };
    }

    if (user.failedLogins > 0 || user.lockedUntil) {
      await this.db.global((tx) => tx.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } }));
    }
    return { issued: await this.startSession(user, chosen, meta) };
  }

  private async challengeUser(mfaToken: string) {
    let claims: MfaChallengeClaims;
    try {
      claims = await this.jwt.verifyAsync<MfaChallengeClaims>(mfaToken, { audience: MFA_AUDIENCE });
    } catch {
      throw mfaChallengeInvalid();
    }
    const user = await this.db.global((tx) => tx.user.findUnique({ where: { id: claims.sub } }));
    if (!user || claims.pwh !== pwFingerprint(user.passwordHash)) throw mfaChallengeInvalid();
    const org = await this.mfa.orgPolicy(claims.oid, user.id);
    const methods = this.mfa.challengeMethods(user, org);
    if (!methods.length) throw mfaChallengeInvalid();
    return { claims, user, org, methods };
  }

  /** Sends the sign-in code by email or SMS for a pending challenge. */
  async sendMfaCode(mfaToken: string, method: 'email' | 'sms') {
    const { user, org } = await this.challengeUser(mfaToken);
    if (user.lockedUntil && user.lockedUntil > new Date()) throw mfaCodeInvalid();
    return this.mfa.sendLoginCode(user, org, method);
  }

  /** Second sign-in step: a current authenticator code, an emailed or texted code, or an unused recovery code. */
  async verifyMfa(mfaToken: string, code: string, meta: RequestMeta): Promise<IssuedSession> {
    const { claims, user, methods } = await this.challengeUser(mfaToken);
    if (user.lockedUntil && user.lockedUntil > new Date()) throw mfaCodeInvalid();

    const method = await this.db.global((tx) => this.mfa.consumeCode(tx, user, code, { allowRecovery: true, channels: methods }));
    if (!method) {
      await this.registerFailure(user.id, user.failedLogins + 1, meta);
      throw mfaCodeInvalid();
    }
    if (user.failedLogins > 0 || user.lockedUntil) {
      await this.db.global((tx) => tx.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } }));
    }
    const membership = (await this.activeMemberships(user.id)).find((m) => m.organizationId === claims.oid);
    if (!membership) throw forbidden('No active membership for this account');
    return this.startSession(user, membership, meta, method);
  }

  private startSession(
    user: { id: string; email: string; fullName: string },
    membership: Awaited<ReturnType<AuthService['activeMemberships']>>[number],
    meta: RequestMeta,
    mfaMethod?: MfaUsed,
  ): Promise<IssuedSession> {
    return this.db.tenant({ organizationId: membership.organizationId, userId: user.id }, async (tx) => {
      const issued = await this.issue(tx, { user, membership, familyId: randomUUID(), meta });
      const actor = { organizationId: membership.organizationId, userId: user.id, ...meta };
      await this.audit.record(tx, actor, {
        action: 'auth.login',
        entityType: 'user',
        entityId: user.id,
        after: mfaMethod ? { mfa: mfaMethod } : undefined,
      });
      if (mfaMethod === 'recovery_code') {
        await this.audit.record(tx, actor, { action: 'auth.mfa_recovery_code_used', entityType: 'user', entityId: user.id });
      }
      return issued;
    });
  }

  /** Rotates the refresh token. Presenting an already-rotated token revokes the whole session family. */
  async refresh(token: string | undefined, meta: RequestMeta): Promise<IssuedSession> {
    if (!token) throw invalidRefresh();
    const hash = sha256(token);
    const row = await this.db.global((tx) => tx.refreshToken.findUnique({ where: { tokenHash: hash } }));
    if (!row || !row.organizationId) throw invalidRefresh();

    if (row.revokedAt || row.rotatedAt) {
      await this.revokeFamily(row.familyId);
      throw invalidRefresh('REFRESH_REUSED');
    }
    if (row.expiresAt <= new Date()) throw invalidRefresh();

    // Claim the token atomically; a concurrent refresh with the same token loses and counts as reuse.
    const claimed = await this.db.global((tx) =>
      tx.refreshToken.updateMany({ where: { id: row.id, rotatedAt: null, revokedAt: null }, data: { rotatedAt: new Date() } }),
    );
    if (claimed.count !== 1) {
      await this.revokeFamily(row.familyId);
      throw invalidRefresh('REFRESH_REUSED');
    }

    const user = await this.db.global((tx) => tx.user.findUniqueOrThrow({ where: { id: row.userId } }));
    const membership = (await this.activeMemberships(user.id)).find((m) => m.organizationId === row.organizationId);
    if (!membership) {
      await this.revokeFamily(row.familyId);
      throw invalidRefresh();
    }
    return this.db.tenant({ organizationId: membership.organizationId, userId: user.id }, (tx) =>
      this.issue(tx, { user, membership, familyId: row.familyId, meta }),
    );
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    const row = await this.db.global((tx) => tx.refreshToken.findUnique({ where: { tokenHash: sha256(token) } }));
    if (row) await this.revokeFamily(row.familyId);
  }

  /** Starts a new session in another organization the user belongs to and ends the current one. */
  async switchOrganization(userId: string, currentFamilyId: string, organizationId: string, meta: RequestMeta): Promise<IssuedSession> {
    const membership = (await this.activeMemberships(userId)).find((m) => m.organizationId === organizationId);
    if (!membership) throw forbidden('No active membership in that organization');
    const user = await this.db.global((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    await this.revokeFamily(currentFamilyId);
    return this.db.tenant({ organizationId, userId }, (tx) => this.issue(tx, { user, membership, familyId: randomUUID(), meta }));
  }

  activeMemberships(userId: string) {
    return this.db.asUser(userId, (tx) =>
      tx.membership.findMany({
        where: { userId, status: 'ACTIVE', organization: { status: 'ACTIVE' } },
        include: { organization: { select: { id: true, name: true, slug: true, timezone: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    );
  }

  private async issue(
    tx: Tx,
    args: {
      user: { id: string; email: string; fullName: string };
      membership: { id: string; organizationId: string; organization: { id: string; name: string; slug: string; timezone: string } };
      familyId: string;
      meta: RequestMeta;
    },
  ): Promise<IssuedSession> {
    const refreshToken = newOpaqueToken();
    const refreshExpiresAt = new Date(Date.now() + this.refreshTtlMs);
    await tx.refreshToken.create({
      data: {
        userId: args.user.id,
        familyId: args.familyId,
        organizationId: args.membership.organizationId,
        tokenHash: sha256(refreshToken),
        expiresAt: refreshExpiresAt,
        ip: args.meta.ip,
        userAgent: args.meta.userAgent?.slice(0, 512),
      },
    });
    const claims: AccessClaims = { sub: args.user.id, oid: args.membership.organizationId, mid: args.membership.id, sid: args.familyId };
    const accessToken = await this.jwt.signAsync(claims, { expiresIn: this.accessTtl });
    return {
      refreshToken,
      refreshExpiresAt,
      session: {
        accessToken,
        expiresIn: this.accessTtl,
        user: { id: args.user.id, email: args.user.email, fullName: args.user.fullName },
        organization: args.membership.organization,
      },
    };
  }

  private async registerFailure(userId: string, failures: number, meta: RequestMeta) {
    // Lock for 15 minutes at the limit, doubling on each further failure, capped at 24 hours.
    const over = failures - this.maxFailures;
    const lockedUntil = over >= 0 ? new Date(Date.now() + Math.min(15 * 60_000 * 2 ** over, 86_400_000)) : null;
    await this.db.global(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { failedLogins: failures, lockedUntil } });
      await this.audit.record(
        tx,
        { organizationId: null, userId, ...meta },
        {
          action: lockedUntil ? 'auth.locked' : 'auth.login_failed',
          entityType: 'user',
          entityId: userId,
        },
        'SYSTEM',
      );
    });
  }

  private async revokeFamily(familyId: string) {
    await this.db.global((tx) => tx.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } }));
  }
}
