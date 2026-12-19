import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { businessRule, conflict } from '../../../common/errors';
import type { TenantContext } from '../../../common/tenant-context';
import { PrismaService, Tx } from '../../../infrastructure/prisma/prisma.service';
import { SecretBox } from '../../../infrastructure/secrets/secret-box';
import { AuditService } from '../../audit/audit.service';
import { PasswordService } from '../password.service';
import { sha256 } from '../tokens';
import { newRecoveryCodes, newTotpSecret, normalizeRecoveryCode, otpauthUrl, verifyTotp } from './totp';

export type MfaMethod = 'totp' | 'recovery_code';

/** What the auth guard and /me need to know about a signed-in member. */
export interface MfaState {
  enabled: boolean;
  /** One of the member's system roles is in MFA_REQUIRED_ROLES and the requirement can be met. */
  required: boolean;
}

const invalidCode = () =>
  businessRule('MFA_CODE_INVALID', 'That code is not right. Enter the current 6-digit code from your authenticator app.');

/**
 * TOTP multi-factor authentication (design section 11: optional TOTP, required for Owner, Admin, Finance).
 * Secrets are sealed with SECRETS_KEY and bound to the user, codes are accepted once (the last time step
 * is stored), and ten one-time recovery codes are kept as hashes for a lost phone.
 */
@Injectable()
export class MfaService implements OnModuleInit {
  private readonly logger = new Logger(MfaService.name);
  readonly requiredRoles: ReadonlySet<string>;

  constructor(
    private readonly db: PrismaService,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
    config: ConfigService,
  ) {
    const raw = config.get<string>('MFA_REQUIRED_ROLES') ?? '';
    this.requiredRoles = new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  onModuleInit() {
    if (this.requiredRoles.size && !this.box.configured) {
      this.logger.warn('MFA_REQUIRED_ROLES is set but SECRETS_KEY is not: MFA cannot be set up and is NOT enforced');
    }
  }

  get available() {
    return this.box.configured;
  }

  /** Whether these roles make MFA compulsory. Only system roles count, so a custom role named alike does not. */
  requiredFor(roles: { key: string; isSystem: boolean }[]): boolean {
    return this.available && roles.some((r) => r.isSystem && this.requiredRoles.has(r.key));
  }

  async status(userId: string, required: boolean) {
    const user = await this.db.global((tx) => tx.user.findUniqueOrThrow({ where: { id: userId }, select: { mfaEnabledAt: true } }));
    const recoveryCodesLeft = user.mfaEnabledAt
      ? await this.db.global((tx) => tx.mfaRecoveryCode.count({ where: { userId, usedAt: null } }))
      : 0;
    return { available: this.available, enabled: !!user.mfaEnabledAt, enabledAt: user.mfaEnabledAt, required, recoveryCodesLeft };
  }

  /** Starts (or restarts) setup: a new secret the user adds to their authenticator app. Not active until confirmed. */
  async beginSetup(ctx: TenantContext) {
    this.assertAvailable();
    const user = await this.db.global((tx) => tx.user.findUniqueOrThrow({ where: { id: ctx.userId } }));
    if (user.mfaEnabledAt)
      throw conflict('MFA_ALREADY_ENABLED', 'Two-step sign-in is already on. Turn it off first to move to a new device.');
    const secret = newTotpSecret();
    await this.db.global((tx) =>
      tx.user.update({ where: { id: user.id }, data: { mfaPendingSecret: this.box.seal(secret, this.context(user.id)) } }),
    );
    return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
  }

  /** The first code proves the app has the secret; MFA is then on and recovery codes are shown once. */
  async enable(ctx: TenantContext, code: string) {
    this.assertAvailable();
    return this.db.tenant(ctx, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId } });
      if (user.mfaEnabledAt) throw conflict('MFA_ALREADY_ENABLED', 'Two-step sign-in is already on');
      if (!user.mfaPendingSecret) throw businessRule('MFA_SETUP_NOT_STARTED', 'Start the setup first');
      const step = verifyTotp(this.box.open(user.mfaPendingSecret, this.context(user.id)), code.trim());
      if (step === null) throw invalidCode();
      const claimed = await tx.user.updateMany({
        where: { id: user.id, mfaEnabledAt: null, mfaPendingSecret: user.mfaPendingSecret },
        data: { mfaSecret: user.mfaPendingSecret, mfaPendingSecret: null, mfaEnabledAt: new Date(), mfaLastStep: step },
      });
      if (claimed.count !== 1) throw conflict('MFA_ALREADY_ENABLED', 'Two-step sign-in is already on');
      const recoveryCodes = await this.replaceRecoveryCodes(tx, user.id);
      await this.audit.record(tx, ctx, { action: 'auth.mfa_enabled', entityType: 'user', entityId: user.id });
      return { recoveryCodes };
    });
  }

  async regenerateRecoveryCodes(ctx: TenantContext, code: string) {
    return this.db.tenant(ctx, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId } });
      if (!user.mfaEnabledAt) throw businessRule('MFA_NOT_ENABLED', 'Two-step sign-in is off');
      if (!(await this.consumeCode(tx, user, code, { allowRecovery: false }))) throw invalidCode();
      const recoveryCodes = await this.replaceRecoveryCodes(tx, user.id);
      await this.audit.record(tx, ctx, { action: 'auth.mfa_recovery_codes_regenerated', entityType: 'user', entityId: user.id });
      return { recoveryCodes };
    });
  }

  /** Needs the password and a current code. Refused while a role requires MFA. */
  async disable(ctx: TenantContext, required: boolean, password: string, code: string) {
    if (required) throw businessRule('MFA_REQUIRED_FOR_ROLE', 'Your role requires two-step sign-in, so it cannot be turned off');
    await this.db.tenant(ctx, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId } });
      if (!user.mfaEnabledAt) return;
      if (!(await this.passwords.verify(user.passwordHash, password))) {
        throw businessRule('INVALID_CREDENTIALS', 'Your password is not right');
      }
      if (!(await this.consumeCode(tx, user, code, { allowRecovery: true }))) throw invalidCode();
      await tx.user.update({
        where: { id: user.id },
        data: { mfaSecret: null, mfaPendingSecret: null, mfaEnabledAt: null, mfaLastStep: null },
      });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
      await this.audit.record(tx, ctx, { action: 'auth.mfa_disabled', entityType: 'user', entityId: user.id });
    });
  }

  /**
   * Checks a sign-in code: a TOTP code not used before, or an unused recovery code (spent on use).
   * Returns the method that matched, or null.
   */
  async consumeCode(
    tx: Tx,
    user: { id: string; mfaSecret: string | null; mfaLastStep: number | null },
    rawCode: string,
    opts: { allowRecovery: boolean },
  ): Promise<MfaMethod | null> {
    if (!user.mfaSecret) return null;
    const code = rawCode.trim().replace(/\s+/g, '');
    if (/^\d{6}$/.test(code)) {
      const step = verifyTotp(this.box.open(user.mfaSecret, this.context(user.id)), code);
      if (step === null) return null;
      // Atomic, so the same code cannot open two sessions even when sent twice at once.
      const claimed = await tx.user.updateMany({
        where: { id: user.id, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }] },
        data: { mfaLastStep: step },
      });
      return claimed.count === 1 ? 'totp' : null;
    }
    if (!opts.allowRecovery) return null;
    const used = await tx.mfaRecoveryCode.updateMany({
      where: { userId: user.id, codeHash: sha256(normalizeRecoveryCode(code)), usedAt: null },
      data: { usedAt: new Date() },
    });
    return used.count === 1 ? 'recovery_code' : null;
  }

  private async replaceRecoveryCodes(tx: Tx, userId: string): Promise<string[]> {
    const codes = newRecoveryCodes();
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: sha256(normalizeRecoveryCode(c)) })) });
    return codes;
  }

  private assertAvailable() {
    if (!this.available) {
      throw businessRule(
        'MFA_UNAVAILABLE',
        'Two-step sign-in is not set up on this server (SECRETS_KEY is missing). Ask your administrator.',
      );
    }
  }

  private context(userId: string) {
    return `user_mfa:${userId}`;
  }
}
