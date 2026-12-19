import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { businessRule } from '../../common/errors';
import { Mailer } from '../../infrastructure/mail/mailer';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { RequestMeta } from './auth.service';
import { PasswordService } from './password.service';
import { newOpaqueToken, sha256 } from './tokens';

/** A reset link works for 30 minutes and only once. */
export const RESET_TTL_MS = 30 * 60_000;
/** At most this many reset emails per account per hour; further requests are ignored silently. */
export const RESET_MAX_PER_HOUR = 3;

const invalidToken = () => businessRule('RESET_TOKEN_INVALID', 'This reset link is invalid or has expired. Ask for a new one.');

/**
 * Self-service password reset (design section 7: POST /auth/password/forgot and /reset).
 * The forgot step answers the same way whether or not the email belongs to an account,
 * so it cannot be used to find out who has one. A completed reset ends every session of
 * the account and clears any lockout. MFA still applies at the next sign-in.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  private readonly webOrigin: string;

  constructor(
    private readonly db: PrismaService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
    config: ConfigService,
  ) {
    this.webOrigin = config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000';
  }

  async requestReset(rawEmail: string, meta: RequestMeta): Promise<void> {
    const email = rawEmail.trim().toLowerCase();
    const user = await this.db.global((tx) => tx.user.findUnique({ where: { email } }));
    // Only accounts that have set a password and still work somewhere can reset; others are invited, not reset.
    if (!user?.passwordHash) return;
    const active = await this.db.asUser(user.id, (tx) =>
      tx.membership.count({ where: { userId: user.id, status: 'ACTIVE', organization: { status: 'ACTIVE' } } }),
    );
    if (!active) return;

    const token = newOpaqueToken();
    const now = new Date();
    const issued = await this.db.global(async (tx) => {
      const recent = await tx.passwordResetToken.count({
        where: { userId: user.id, createdAt: { gt: new Date(now.getTime() - 3_600_000) } },
      });
      if (recent >= RESET_MAX_PER_HOUR) return false;
      // Only the newest link works.
      await tx.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: now } });
      await tx.passwordResetToken.create({
        data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(now.getTime() + RESET_TTL_MS), ip: meta.ip },
      });
      await this.audit.record(
        tx,
        { organizationId: null, userId: user.id, ...meta },
        { action: 'auth.password_reset_requested', entityType: 'user', entityId: user.id },
        'SYSTEM',
      );
      return true;
    });
    if (!issued) return;

    const link = `${this.webOrigin}/reset-password?token=${encodeURIComponent(token)}`;
    // Not awaited: the reply must not take longer for real accounts than for unknown emails.
    void this.mailer
      .send({
        to: user.email,
        subject: 'Reset your Real Estate OS password',
        text:
          `Someone asked to reset the password for this account. To choose a new password, open: ${link}\n` +
          'This link works once and expires in 30 minutes. If you did not ask for this, ignore this email; your password stays the same.',
      })
      .catch((e) => this.logger.error(`Password reset email failed for user ${user.id}`, e));
  }

  async reset(token: string, password: string, meta: RequestMeta): Promise<void> {
    const hash = sha256(token);
    const now = new Date();
    const userEmail = await this.db.global(async (tx) => {
      const row = await tx.passwordResetToken.findUnique({ where: { tokenHash: hash }, include: { user: true } });
      if (!row || row.usedAt || row.expiresAt <= now) throw invalidToken();
      const claimed = await tx.passwordResetToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
      if (claimed.count !== 1) throw invalidToken();

      await tx.user.update({
        where: { id: row.userId },
        data: { passwordHash: await this.passwords.hash(password), failedLogins: 0, lockedUntil: null },
      });
      // Anyone signed in with the old password is signed out everywhere.
      await tx.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.passwordResetToken.updateMany({ where: { userId: row.userId, usedAt: null }, data: { usedAt: now } });
      await this.audit.record(
        tx,
        { organizationId: null, userId: row.userId, ...meta },
        { action: 'auth.password_reset', entityType: 'user', entityId: row.userId },
        'SYSTEM',
      );
      return row.user.email;
    });

    void this.mailer
      .send({
        to: userEmail,
        subject: 'Your Real Estate OS password was changed',
        text: 'The password for this account was just changed and every signed-in session was ended. If this was not you, contact your administrator now.',
      })
      .catch((e) => this.logger.error('Password changed email failed', e));
  }
}
