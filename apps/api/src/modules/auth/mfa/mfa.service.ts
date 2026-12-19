import { randomInt } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MfaMethod as MfaMethodEnum } from '@reos/db';
import { businessRule, conflict } from '../../../common/errors';
import { maskEmail, maskPhone } from '../../../common/pii';
import type { TenantContext } from '../../../common/tenant-context';
import { Mailer } from '../../../infrastructure/mail/mailer';
import { PrismaService, Tx } from '../../../infrastructure/prisma/prisma.service';
import { SecretBox } from '../../../infrastructure/secrets/secret-box';
import { SmsError, SmsFactory } from '../../../infrastructure/sms/sms-sender';
import { AuditService } from '../../audit/audit.service';
import { toE164 } from '../../leads/phone';
import { PasswordService } from '../password.service';
import { sha256 } from '../tokens';
import { newRecoveryCodes, newTotpSecret, normalizeRecoveryCode, otpauthUrl, verifyTotp } from './totp';

/** A way to prove the second factor. */
export type MfaChannel = 'totp' | 'email' | 'sms';
export type MfaUsed = MfaChannel | 'recovery_code';
export const MFA_CHANNELS: MfaChannel[] = ['totp', 'email', 'sms'];
const TO_ENUM: Record<MfaChannel, MfaMethodEnum> = { totp: 'TOTP', email: 'EMAIL', sms: 'SMS' };
const FROM_ENUM: Record<MfaMethodEnum, MfaChannel> = { TOTP: 'totp', EMAIL: 'email', SMS: 'sms' };

export const CODE_TTL_MS = 10 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
export const CODE_COOLDOWN_MS = 30_000;
export const CODES_PER_WINDOW = 5;
const CODE_WINDOW_MS = 15 * 60_000;

/** An organization's two-step sign-in settings, as stored. */
export interface OrgMfaPolicy {
  mfaMethods: MfaMethodEnum[];
  mfaPolicyCustomized: boolean;
  mfaRequiredRoles: string[];
}

/** The user columns this service reads. */
export interface MfaUser {
  id: string;
  email: string;
  mfaSecret: string | null;
  mfaLastStep: number | null;
  mfaEnabledAt: Date | null;
  mfaEmailEnabledAt: Date | null;
  mfaPhone: string | null;
  mfaPhoneEnabledAt: Date | null;
}

type MethodFields = Pick<MfaUser, 'mfaEnabledAt' | 'mfaEmailEnabledAt' | 'mfaPhoneEnabledAt' | 'mfaSecret' | 'mfaPhone'>;

/** What the auth guard and /me need to know about a signed-in member. */
export interface MfaState {
  /** The member has switched on at least one method this organization allows. */
  enabled: boolean;
  /** A role requires two-step sign-in and the organization offers a method that works. */
  required: boolean;
}

const invalidCode = () => businessRule('MFA_CODE_INVALID', 'That code is not right or has expired.');
const tooMany = (message: string) => new HttpException({ code: 'MFA_TOO_MANY_CODES', message }, HttpStatus.TOO_MANY_REQUESTS);
const LABEL: Record<MfaChannel, string> = { totp: 'Authenticator app', email: 'Email code', sms: 'Text message code' };
const WHY_NOT: Record<MfaChannel, string> = {
  totp: 'SECRETS_KEY is missing',
  email: 'email sending is not set up (EMAIL_PROVIDER)',
  sms: 'no SMS or WhatsApp provider is connected (SMS_PROVIDER)',
};

/**
 * Two-step sign-in (design section 11; ADR 0029, 0030). Each organization chooses which methods its
 * members may use (authenticator app, email code, SMS/WhatsApp code) and which roles must use one.
 * Recovery codes always work as a backup. Codes are single use: TOTP steps are remembered, email and
 * SMS codes are hashed, expire after 10 minutes and allow 5 tries.
 */
@Injectable()
export class MfaService implements OnModuleInit {
  private readonly logger = new Logger(MfaService.name);
  /** Roles that must use MFA in organizations that have not chosen their own (MFA_REQUIRED_ROLES). */
  readonly defaultRequiredRoles: ReadonlySet<string>;
  private readonly emailWorks: boolean;
  private readonly region: string;

  constructor(
    private readonly db: PrismaService,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
    private readonly mailer: Mailer,
    private readonly sms: SmsFactory,
    config: ConfigService,
  ) {
    const raw = config.get<string>('MFA_REQUIRED_ROLES') ?? '';
    this.defaultRequiredRoles = new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    // The log mailer delivers nothing in production, so email codes count as working only with SMTP there.
    this.emailWorks = config.get('EMAIL_PROVIDER') === 'smtp' || config.get('NODE_ENV') !== 'production';
    this.region = config.get<string>('DEFAULT_PHONE_REGION') ?? 'IN';
  }

  onModuleInit() {
    if (!this.box.configured) this.logger.warn('SECRETS_KEY is not set: authenticator apps cannot be used for two-step sign-in');
    if (!this.emailWorks) this.logger.warn('EMAIL_PROVIDER is not smtp: email sign-in codes cannot be delivered');
  }

  /** Whether the server can run this method at all. */
  works(channel: MfaChannel): boolean {
    if (channel === 'totp') return this.box.configured;
    if (channel === 'email') return this.emailWorks;
    return this.sms.sender.configured;
  }

  /** Methods the organization allows and the server can run. */
  allowed(org: OrgMfaPolicy): MfaChannel[] {
    return org.mfaMethods.map((m) => FROM_ENUM[m]).filter((c) => this.works(c));
  }

  /** Methods the user has switched on (whatever any organization allows). */
  userMethods(user: MethodFields): MfaChannel[] {
    const out: MfaChannel[] = [];
    if (user.mfaEnabledAt && user.mfaSecret) out.push('totp');
    if (user.mfaEmailEnabledAt) out.push('email');
    if (user.mfaPhoneEnabledAt && user.mfaPhone) out.push('sms');
    return out;
  }

  requiredRoleKeys(org: OrgMfaPolicy): string[] {
    return org.mfaPolicyCustomized ? org.mfaRequiredRoles : [...this.defaultRequiredRoles];
  }

  /** Whether these roles must use MFA here. The environment default counts only system roles, so a custom role named alike does not. */
  roleRequires(roles: { key: string; isSystem: boolean }[], org: OrgMfaPolicy): boolean {
    if (org.mfaPolicyCustomized) return roles.some((r) => org.mfaRequiredRoles.includes(r.key));
    return roles.some((r) => r.isSystem && this.defaultRequiredRoles.has(r.key));
  }

  state(user: MethodFields, roles: { key: string; isSystem: boolean }[], org: OrgMfaPolicy): MfaState {
    const allowed = this.allowed(org);
    return {
      enabled: this.userMethods(user).some((m) => allowed.includes(m)),
      required: allowed.length > 0 && this.roleRequires(roles, org),
    };
  }

  /**
   * Methods offered at sign-in: the user's methods this organization allows. If none of them is allowed
   * here, every method of theirs that works is offered, so a setting never lowers an account to password only.
   */
  challengeMethods(user: MfaUser, org: OrgMfaPolicy): MfaChannel[] {
    const mine = this.userMethods(user).filter((m) => this.works(m));
    const allowed = this.allowed(org);
    const here = mine.filter((m) => allowed.includes(m));
    return here.length ? here : mine;
  }

  describe(user: MfaUser, channel: MfaChannel) {
    return { method: channel, to: channel === 'email' ? maskEmail(user.email) : channel === 'sms' ? maskPhone(user.mfaPhone) : null };
  }

  async orgPolicy(organizationId: string, userId: string): Promise<OrgMfaPolicy> {
    return this.db.tenant({ organizationId, userId }, (tx) =>
      tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { mfaMethods: true, mfaPolicyCustomized: true, mfaRequiredRoles: true },
      }),
    );
  }

  async status(ctx: TenantContext, required: boolean) {
    const [user, org] = await Promise.all([this.loadUser(ctx.userId), this.orgPolicy(ctx.organizationId, ctx.userId)]);
    const mine = this.userMethods(user);
    const recoveryCodesLeft = mine.length
      ? await this.db.global((tx) => tx.mfaRecoveryCode.count({ where: { userId: user.id, usedAt: null } }))
      : 0;
    const allowedHere = org.mfaMethods.map((m) => FROM_ENUM[m]);
    return {
      enabled: mine.length > 0,
      required,
      recoveryCodesLeft,
      methods: MFA_CHANNELS.map((c) => ({
        method: c,
        label: LABEL[c],
        allowed: allowedHere.includes(c),
        works: this.works(c),
        enabled: mine.includes(c),
        to: c === 'email' ? user.email : c === 'sms' ? user.mfaPhone : null,
      })),
      /** Whether an authenticator app can be set up on this server. */
      available: this.works('totp'),
    };
  }

  // ---------------------------------------------------------------- organization settings

  /** The organization's two-step sign-in settings, with what this server can actually deliver. */
  async orgSettings(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: ctx.organizationId },
        select: { mfaMethods: true, mfaPolicyCustomized: true, mfaRequiredRoles: true },
      });
      const roles = await tx.role.findMany({
        where: { organizationId: ctx.organizationId },
        select: { key: true, name: true, isSystem: true },
        orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
      });
      return this.settingsView(org, roles);
    });
  }

  /**
   * Chooses the methods members may use and the roles that must use one. At least one chosen method
   * must work on this server, so a requirement can never silently fall away. Members whose only method
   * is switched off still get asked for it at sign-in (challengeMethods), so nobody is lowered to a password.
   */
  async updateOrgSettings(ctx: TenantContext, input: { methods: MfaChannel[]; requiredRoleKeys: string[] }) {
    const methods = MFA_CHANNELS.filter((c) => input.methods.includes(c));
    if (!methods.length) throw businessRule('MFA_METHOD_REQUIRED', 'Choose at least one two-step sign-in method');
    if (!methods.some((c) => this.works(c))) {
      throw businessRule(
        'MFA_NO_WORKING_METHOD',
        `None of the chosen methods works on this server yet: ${methods.map((c) => `${LABEL[c]} (${WHY_NOT[c]})`).join('; ')}`,
      );
    }
    return this.db.tenant(ctx, async (tx) => {
      const roles = await tx.role.findMany({
        where: { organizationId: ctx.organizationId },
        select: { key: true, name: true, isSystem: true },
        orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
      });
      const unknown = input.requiredRoleKeys.filter((k) => !roles.some((r) => r.key === k));
      if (unknown.length) throw businessRule('UNKNOWN_ROLE', `These roles do not exist here: ${unknown.join(', ')}`);
      const before = await tx.organization.findUniqueOrThrow({
        where: { id: ctx.organizationId },
        select: { mfaMethods: true, mfaPolicyCustomized: true, mfaRequiredRoles: true },
      });
      const requiredRoleKeys = roles.filter((r) => input.requiredRoleKeys.includes(r.key)).map((r) => r.key);
      const after = await tx.organization.update({
        where: { id: ctx.organizationId },
        data: { mfaMethods: methods.map((c) => TO_ENUM[c]), mfaRequiredRoles: requiredRoleKeys, mfaPolicyCustomized: true },
        select: { mfaMethods: true, mfaPolicyCustomized: true, mfaRequiredRoles: true },
      });
      await this.audit.record(tx, ctx, {
        action: 'organization.security_updated',
        entityType: 'organization',
        entityId: ctx.organizationId,
        before: { methods: before.mfaMethods.map((m) => FROM_ENUM[m]), requiredRoleKeys: this.requiredRoleKeys(before) },
        after: { methods, requiredRoleKeys },
      });
      return this.settingsView(after, roles);
    });
  }

  private settingsView(org: OrgMfaPolicy, roles: { key: string; name: string; isSystem: boolean }[]) {
    const chosen = org.mfaMethods.map((m) => FROM_ENUM[m]);
    const required = org.mfaPolicyCustomized
      ? org.mfaRequiredRoles
      : roles.filter((r) => r.isSystem && this.defaultRequiredRoles.has(r.key)).map((r) => r.key);
    return {
      methods: MFA_CHANNELS.map((c) => ({
        method: c,
        label: LABEL[c],
        enabled: chosen.includes(c),
        works: this.works(c),
        /** Why the server cannot deliver this method, or null when it can. */
        notConnected: this.works(c) ? null : WHY_NOT[c],
      })),
      requiredRoleKeys: required,
      /** False while the organization still follows the server default (MFA_REQUIRED_ROLES). */
      customized: org.mfaPolicyCustomized,
      roles: roles.map((r) => ({ key: r.key, name: r.name, isSystem: r.isSystem })),
    };
  }

  // ---------------------------------------------------------------- authenticator app

  /** Starts (or restarts) authenticator setup: a new secret for the app. Not active until confirmed. */
  async beginSetup(ctx: TenantContext) {
    await this.assertCanSetUp(ctx, 'totp');
    const user = await this.loadUser(ctx.userId);
    if (user.mfaEnabledAt)
      throw conflict('MFA_ALREADY_ENABLED', 'The authenticator app is already on. Turn it off first to move to a new device.');
    const secret = newTotpSecret();
    await this.db.global((tx) =>
      tx.user.update({ where: { id: user.id }, data: { mfaPendingSecret: this.box.seal(secret, this.context(user.id)) } }),
    );
    return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
  }

  /** The first code proves the app has the secret. Recovery codes are made with the first method. */
  async enable(ctx: TenantContext, code: string) {
    await this.assertCanSetUp(ctx, 'totp');
    return this.db.tenant(ctx, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId } });
      if (user.mfaEnabledAt) throw conflict('MFA_ALREADY_ENABLED', 'The authenticator app is already on');
      if (!user.mfaPendingSecret) throw businessRule('MFA_SETUP_NOT_STARTED', 'Start the setup first');
      const step = verifyTotp(this.box.open(user.mfaPendingSecret, this.context(user.id)), code.trim());
      if (step === null) throw invalidCode();
      const claimed = await tx.user.updateMany({
        where: { id: user.id, mfaEnabledAt: null, mfaPendingSecret: user.mfaPendingSecret },
        data: { mfaSecret: user.mfaPendingSecret, mfaPendingSecret: null, mfaEnabledAt: new Date(), mfaLastStep: step },
      });
      if (claimed.count !== 1) throw conflict('MFA_ALREADY_ENABLED', 'The authenticator app is already on');
      const recoveryCodes = this.userMethods(user).length ? null : await this.replaceRecoveryCodes(tx, user.id);
      await this.audit.record(tx, ctx, { action: 'auth.mfa_enabled', entityType: 'user', entityId: user.id, after: { method: 'totp' } });
      return { recoveryCodes };
    });
  }

  // ---------------------------------------------------------------- email and SMS codes

  /** Sends a code that proves the address (email) or the number (SMS) before switching the method on. */
  async sendSetupCode(ctx: TenantContext, channel: 'email' | 'sms', rawPhone?: string) {
    await this.assertCanSetUp(ctx, channel);
    const user = await this.loadUser(ctx.userId);
    if (this.userMethods(user).includes(channel)) throw conflict('MFA_ALREADY_ENABLED', `${LABEL[channel]}s are already on`);
    let target = user.email;
    if (channel === 'sms') {
      const phone = rawPhone ? toE164(rawPhone, this.region) : null;
      if (!phone) throw businessRule('INVALID_PHONE', 'Enter a valid mobile number');
      target = phone;
    }
    return this.issueCode(user, channel, 'SETUP', target);
  }

  async enableCodeMethod(ctx: TenantContext, channel: 'email' | 'sms', code: string) {
    await this.assertCanSetUp(ctx, channel);
    const result = await this.db.tenant(ctx, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId } });
      if (this.userMethods(user).includes(channel)) throw conflict('MFA_ALREADY_ENABLED', `${LABEL[channel]}s are already on`);
      const matched = await this.matchCode(tx, user.id, code, 'SETUP', [channel]);
      if (!matched) return null;
      const now = new Date();
      await tx.user.update({
        where: { id: user.id },
        data: channel === 'email' ? { mfaEmailEnabledAt: now } : { mfaPhone: matched.target, mfaPhoneEnabledAt: now },
      });
      const recoveryCodes = this.userMethods(user).length ? null : await this.replaceRecoveryCodes(tx, user.id);
      await this.audit.record(tx, ctx, {
        action: 'auth.mfa_enabled',
        entityType: 'user',
        entityId: user.id,
        after: { method: channel, to: channel === 'sms' ? maskPhone(matched.target) : maskEmail(matched.target) },
      });
      return { recoveryCodes };
    });
    // Thrown after the transaction so the counted try is kept.
    if (!result) throw invalidCode();
    return result;
  }

  /** Second sign-in step: sends a code by email or SMS to a user who has that method on. */
  async sendLoginCode(user: MfaUser, org: OrgMfaPolicy, channel: 'email' | 'sms') {
    if (!this.challengeMethods(user, org).includes(channel)) {
      throw businessRule('MFA_METHOD_UNAVAILABLE', `${LABEL[channel]}s are not available for this account`);
    }
    return this.issueCode(user, channel, 'LOGIN', channel === 'email' ? user.email : user.mfaPhone!);
  }

  private async issueCode(user: MfaUser, channel: 'email' | 'sms', purpose: 'LOGIN' | 'SETUP', target: string) {
    const now = Date.now();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.global(async (tx) => {
      // Serialises code requests per user, so the limits hold when requests arrive together.
      await tx.$executeRaw`SELECT 1 FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
      const recent = await tx.mfaCode.findMany({
        where: { userId: user.id, createdAt: { gt: new Date(now - CODE_WINDOW_MS) } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      if (recent[0] && now - recent[0].createdAt.getTime() < CODE_COOLDOWN_MS) {
        throw tooMany('A code was sent a moment ago. Wait 30 seconds before asking for another.');
      }
      if (recent.length >= CODES_PER_WINDOW) throw tooMany('Too many codes were asked for. Try again in 15 minutes.');
      // Only the newest code of a kind works.
      await tx.mfaCode.updateMany({
        where: { userId: user.id, channel: TO_ENUM[channel], purpose, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.mfaCode.create({
        data: {
          userId: user.id,
          channel: TO_ENUM[channel],
          purpose,
          target,
          codeHash: this.codeHash(user.id, code),
          expiresAt: new Date(now + CODE_TTL_MS),
        },
      });
    });

    let delivered: boolean;
    try {
      delivered =
        channel === 'email'
          ? (
              await this.mailer.send({
                to: target,
                subject: `${code} is your Real Estate OS code`,
                text: `Your ${purpose === 'LOGIN' ? 'sign-in' : 'confirmation'} code is ${code}. It expires in 10 minutes. If you did not try to sign in, change your password.`,
              })
            ).delivered
          : (await this.sms.sender.sendCode(target, code)).delivered;
    } catch (e) {
      await this.db.global((tx) =>
        tx.mfaCode.updateMany({
          where: { userId: user.id, channel: TO_ENUM[channel], purpose, usedAt: null },
          data: { usedAt: new Date() },
        }),
      );
      throw new HttpException(
        {
          code: 'MFA_CODE_NOT_SENT',
          message: e instanceof SmsError ? `The code could not be sent: ${e.message}` : 'The code could not be sent. Try again.',
        },
        HttpStatus.BAD_GATEWAY,
      );
    }
    return {
      method: channel,
      sentTo: channel === 'email' ? maskEmail(target) : maskPhone(target),
      expiresIn: CODE_TTL_MS / 1000,
      delivered,
    };
  }

  /** Finds and spends a matching code; a miss counts a try against every live code of that purpose. */
  private async matchCode(tx: Tx, userId: string, rawCode: string, purpose: 'LOGIN' | 'SETUP', channels: MfaChannel[]) {
    const code = rawCode.trim();
    if (!/^\d{6}$/.test(code)) return null;
    const live = {
      userId,
      purpose,
      channel: { in: channels.filter((c) => c !== 'totp').map((c) => TO_ENUM[c]) },
      usedAt: null,
      expiresAt: { gt: new Date() },
      attempts: { lt: CODE_MAX_ATTEMPTS },
    };
    const hit = await tx.mfaCode.findFirst({ where: { ...live, codeHash: this.codeHash(userId, code) } });
    if (hit) {
      const spent = await tx.mfaCode.updateMany({ where: { id: hit.id, usedAt: null }, data: { usedAt: new Date() } });
      if (spent.count === 1) return { channel: FROM_ENUM[hit.channel], target: hit.target };
      return null;
    }
    await tx.mfaCode.updateMany({ where: live, data: { attempts: { increment: 1 } } });
    return null;
  }

  // ---------------------------------------------------------------- shared

  async regenerateRecoveryCodes(ctx: TenantContext, code: string) {
    const result = await this.db.tenant(ctx, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId } });
      if (!this.userMethods(user).length) throw businessRule('MFA_NOT_ENABLED', 'Two-step sign-in is off');
      if (!(await this.consumeCode(tx, user, code, { allowRecovery: false }))) return null;
      const recoveryCodes = await this.replaceRecoveryCodes(tx, user.id);
      await this.audit.record(tx, ctx, { action: 'auth.mfa_recovery_codes_regenerated', entityType: 'user', entityId: user.id });
      return { recoveryCodes };
    });
    if (!result) throw invalidCode();
    return result;
  }

  /** Sends a code for confirming a change on Account security (making recovery codes, turning a method off). */
  async sendConfirmCode(ctx: TenantContext, channel: 'email' | 'sms') {
    const user = await this.loadUser(ctx.userId);
    if (!this.userMethods(user).includes(channel))
      throw businessRule('MFA_METHOD_UNAVAILABLE', `${LABEL[channel]}s are not on for your account`);
    return this.issueCode(user, channel, 'LOGIN', channel === 'email' ? user.email : user.mfaPhone!);
  }

  /**
   * Turns one method off (all methods when none is named). Needs the password and a current code.
   * Refused when a role requires MFA and it would leave no method this organization allows.
   */
  async disable(ctx: TenantContext, required: boolean, password: string, code: string, method?: MfaChannel) {
    const org = await this.orgPolicy(ctx.organizationId, ctx.userId);
    const ok = await this.db.tenant(ctx, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId } });
      const mine = this.userMethods(user);
      const off = method ? [method] : mine;
      if (!off.some((m) => mine.includes(m))) return true;
      const left = mine.filter((m) => !off.includes(m));
      const allowed = this.allowed(org);
      if (required && !left.some((m) => allowed.includes(m))) {
        throw businessRule(
          'MFA_REQUIRED_FOR_ROLE',
          'Your role requires two-step sign-in. Switch on another method before turning this one off.',
        );
      }
      if (!(await this.passwords.verify(user.passwordHash, password)))
        throw businessRule('INVALID_CREDENTIALS', 'Your password is not right');
      if (!(await this.consumeCode(tx, user, code, { allowRecovery: true }))) return false;
      await tx.user.update({
        where: { id: user.id },
        data: {
          ...(off.includes('totp') ? { mfaSecret: null, mfaPendingSecret: null, mfaEnabledAt: null, mfaLastStep: null } : {}),
          ...(off.includes('email') ? { mfaEmailEnabledAt: null } : {}),
          ...(off.includes('sms') ? { mfaPhone: null, mfaPhoneEnabledAt: null } : {}),
        },
      });
      if (!left.length) await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
      await this.audit.record(tx, ctx, {
        action: 'auth.mfa_disabled',
        entityType: 'user',
        entityId: user.id,
        after: { methods: off, left },
      });
      return true;
    });
    if (!ok) throw invalidCode();
  }

  /**
   * Checks a sign-in code: a TOTP code not used before, a live email or SMS code, or an unused
   * recovery code (spent on use). Returns what matched, or null. A miss on email or SMS codes counts
   * a try, so call this inside a transaction that commits on failure too.
   */
  async consumeCode(
    tx: Tx,
    user: MfaUser,
    rawCode: string,
    opts: { allowRecovery: boolean; channels?: MfaChannel[] },
  ): Promise<MfaUsed | null> {
    const mine = this.userMethods(user).filter((m) => this.works(m) && (!opts.channels || opts.channels.includes(m)));
    const code = rawCode.trim().replace(/\s+/g, '');
    if (/^\d{6}$/.test(code)) {
      if (mine.includes('totp')) {
        const step = verifyTotp(this.box.open(user.mfaSecret!, this.context(user.id)), code);
        if (step !== null) {
          // Atomic, so the same code cannot open two sessions even when sent twice at once.
          const claimed = await tx.user.updateMany({
            where: { id: user.id, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }] },
            data: { mfaLastStep: step },
          });
          if (claimed.count === 1) return 'totp';
        }
      }
      const sent = mine.filter((m) => m !== 'totp');
      if (sent.length) {
        const hit = await this.matchCode(tx, user.id, code, 'LOGIN', sent);
        if (hit) return hit.channel;
      }
      return null;
    }
    if (!opts.allowRecovery || !this.userMethods(user).length) return null;
    const used = await tx.mfaRecoveryCode.updateMany({
      where: { userId: user.id, codeHash: sha256(normalizeRecoveryCode(code)), usedAt: null },
      data: { usedAt: new Date() },
    });
    return used.count === 1 ? 'recovery_code' : null;
  }

  private async assertCanSetUp(ctx: TenantContext, channel: MfaChannel) {
    const org = await this.orgPolicy(ctx.organizationId, ctx.userId);
    if (!org.mfaMethods.includes(TO_ENUM[channel])) {
      throw businessRule('MFA_METHOD_NOT_ALLOWED', `Your organization does not use ${LABEL[channel].toLowerCase()}s for two-step sign-in`);
    }
    if (!this.works(channel)) {
      throw businessRule(
        'MFA_UNAVAILABLE',
        `${LABEL[channel]}s are not available on this server: ${WHY_NOT[channel]}. Ask your administrator.`,
      );
    }
  }

  private loadUser(userId: string) {
    return this.db.global((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
  }

  private async replaceRecoveryCodes(tx: Tx, userId: string): Promise<string[]> {
    const codes = newRecoveryCodes();
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: sha256(normalizeRecoveryCode(c)) })) });
    return codes;
  }

  private codeHash(userId: string, code: string) {
    return sha256(`mfa-code:${userId}:${code}`);
  }

  private context(userId: string) {
    return `user_mfa:${userId}`;
  }

  static toEnum(c: MfaChannel): MfaMethodEnum {
    return TO_ENUM[c];
  }

  static fromEnum(m: MfaMethodEnum): MfaChannel {
    return FROM_ENUM[m];
  }
}
