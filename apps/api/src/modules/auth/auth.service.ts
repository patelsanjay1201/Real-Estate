import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { forbidden } from '../../common/errors';
import { AuditService } from '../audit/audit.service';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { LoginDto, SessionResponse } from './auth.dto';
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
    config: ConfigService,
  ) {
    this.accessTtl = config.getOrThrow<number>('JWT_ACCESS_TTL_SECONDS');
    this.refreshTtlMs = config.getOrThrow<number>('REFRESH_TTL_DAYS') * 86_400_000;
    this.maxFailures = config.getOrThrow<number>('LOGIN_MAX_FAILURES');
  }

  async login(dto: LoginDto, meta: RequestMeta): Promise<IssuedSession> {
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
    if (user.failedLogins > 0 || user.lockedUntil) {
      await this.db.global((tx) => tx.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } }));
    }

    const memberships = await this.activeMemberships(user.id);
    const chosen = dto.organizationSlug ? memberships.find((m) => m.organization.slug === dto.organizationSlug) : memberships[0];
    if (!chosen) throw forbidden('No active membership for this account');

    return this.db.tenant({ organizationId: chosen.organizationId, userId: user.id }, async (tx) => {
      const issued = await this.issue(tx, { user, membership: chosen, familyId: randomUUID(), meta });
      await this.audit.record(
        tx,
        { organizationId: chosen.organizationId, userId: user.id, ...meta },
        { action: 'auth.login', entityType: 'user', entityId: user.id },
      );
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
