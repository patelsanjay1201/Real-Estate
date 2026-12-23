import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { Mailer } from '../../infrastructure/mail/mailer';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CODE_MINUTES, CODE_TRIES, CODES_PER_HOUR } from '../portal/portal.service';
import type * as D from './partners.dto';
import { REGISTRATION_INC } from './partner-registrations.service';
import { PARTNER_SESSION_HOURS, PartnerTokens } from './partner-tokens';
import type { PartnerContext } from './partner.guard';

const codeHash = (userId: string, code: string) => createHash('sha256').update(`${userId}:${code}`).digest('hex');
const invalidCode = () =>
  new UnauthorizedException({ code: 'INVALID_CODE', message: 'That code is wrong or has expired. Ask for a new one.' });

type Meta = { ip?: string; requestId?: string };

/** The partner portal: email-code sign-in, the partner's own registrations and commissions. */
@Injectable()
export class PartnerPortalService {
  private readonly logger = new Logger('PartnerPortal');

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
    private readonly tokens: PartnerTokens,
  ) {}

  private async orgId(slug: string): Promise<string | null> {
    const rows = await this.db.global((tx) => tx.$queryRaw<{ id: string | null }[]>`SELECT active_organization_by_slug(${slug}) AS id`);
    return rows[0]?.id ?? null;
  }

  /** Emails a one-time code if the address has access. The answer is the same either way. */
  async requestCode(dto: D.PartnerRequestCodeDto, meta: Meta) {
    const organizationId = await this.orgId(dto.organization);
    if (!organizationId) return;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const issued = await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const user = await tx.partnerUser.findFirst({
        where: { organizationId, email: dto.email, status: 'ACTIVE', partner: { status: 'ACTIVE' } },
      });
      if (!user) return null;
      const recent = await tx.partnerLoginCode.count({
        where: { organizationId, userId: user.id, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
      });
      if (recent >= CODES_PER_HOUR) return null;
      // A new code replaces any earlier one still waiting.
      await tx.partnerLoginCode.updateMany({ where: { organizationId, userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
      await tx.partnerLoginCode.create({
        data: {
          organizationId,
          userId: user.id,
          codeHash: codeHash(user.id, code),
          expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000),
        },
      });
      await this.audit.record(
        tx,
        { organizationId, userId: user.id, ...meta },
        { action: 'partner.code_sent', entityType: 'partner_user', entityId: user.id },
        'PARTNER',
      );
      const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });
      return { user, org };
    });
    if (!issued) return;
    await this.mailer
      .send({
        to: issued.user.email,
        subject: `${code} is your ${issued.org.name} partner sign-in code`,
        text: `Your sign-in code is ${code}. It expires in ${CODE_MINUTES} minutes.\nIf you did not ask for it, you can ignore this email.`,
      })
      .catch((e) => this.logger.error(`Partner code email failed for user ${issued.user.id}`, e));
  }

  /** Checks the code and starts a session. Wrong codes count against the code's tries. */
  async verify(dto: D.PartnerVerifyCodeDto, meta: Meta) {
    const organizationId = await this.orgId(dto.organization);
    if (!organizationId) throw invalidCode();
    const result = await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const user = await tx.partnerUser.findFirst({
        where: { organizationId, email: dto.email, status: 'ACTIVE', partner: { status: 'ACTIVE' } },
      });
      if (!user) return null;
      // Lock the code so two guesses at once cannot both use the last try or both sign in.
      const [c] = await tx.$queryRaw<{ id: string; code_hash: string }[]>`
        SELECT id, code_hash FROM partner_login_codes
        WHERE organization_id = ${organizationId}::uuid AND user_id = ${user.id}::uuid
          AND used_at IS NULL AND expires_at > now() AND attempts < ${CODE_TRIES}
        ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
      if (!c) return null;
      if (!timingSafeEqual(Buffer.from(c.code_hash, 'hex'), Buffer.from(codeHash(user.id, dto.code), 'hex'))) {
        await tx.partnerLoginCode.update({ where: { id: c.id }, data: { attempts: { increment: 1 } } });
        return null;
      }
      const now = new Date();
      await tx.partnerLoginCode.update({ where: { id: c.id }, data: { usedAt: now } });
      const session = await tx.partnerSession.create({
        data: { organizationId, userId: user.id, expiresAt: new Date(now.getTime() + PARTNER_SESSION_HOURS * 3_600_000), ip: meta.ip },
      });
      await tx.partnerUser.update({ where: { id: user.id }, data: { lastLoginAt: now } });
      await this.audit.record(
        tx,
        { organizationId, userId: user.id, ...meta },
        { action: 'partner.signed_in', entityType: 'partner_user', entityId: user.id, after: { sessionId: session.id } },
        'PARTNER',
      );
      return { user, session };
    });
    if (!result) throw invalidCode();
    const accessToken = await this.tokens.sign({ oid: organizationId, uid: result.user.id, sid: result.session.id });
    return { accessToken, expiresAt: result.session.expiresAt };
  }

  async signOut(p: PartnerContext) {
    await this.db.tenant(p, (tx) =>
      tx.partnerSession.updateMany({ where: { id: p.sessionId, organizationId: p.organizationId }, data: { revokedAt: new Date() } }),
    );
  }

  me(p: PartnerContext) {
    return this.db.tenant(p, async (tx) => {
      const u = await tx.partnerUser.findFirstOrThrow({
        where: { id: p.partnerUserId, organizationId: p.organizationId },
        select: { fullName: true, email: true, partner: { select: { firmName: true } } },
      });
      const o = await tx.organization.findUniqueOrThrow({
        where: { id: p.organizationId },
        select: { name: true, slug: true, timezone: true, partnerProtectionDays: true },
      });
      return {
        name: u.fullName,
        email: u.email,
        firmName: u.partner.firmName,
        protectionDays: o.partnerProtectionDays,
        organization: { name: o.name, slug: o.slug, timezone: o.timezone },
      };
    });
  }

  /** Projects on sale, to pick from when registering a customer. Planned and completed ones are not listed. */
  projects(p: PartnerContext) {
    return this.db.tenant(p, (tx) =>
      tx.project.findMany({
        where: { organizationId: p.organizationId, status: { in: ['PRE_LAUNCH', 'LAUNCHED', 'READY_TO_MOVE'] } },
        select: { id: true, name: true, city: true },
        orderBy: { name: 'asc' },
        take: 200,
      }),
    );
  }

  registrations(p: PartnerContext, q: D.PortalPageQuery) {
    return this.db.tenant(p, (tx) =>
      tx.partnerLeadRegistration.findMany({
        where: { organizationId: p.organizationId, partnerId: p.partnerId },
        include: { ...REGISTRATION_INC, commissions: { select: { id: true, status: true } } },
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
    );
  }

  commissions(p: PartnerContext, q: D.PortalPageQuery) {
    return this.db.tenant(p, (tx) =>
      tx.partnerCommission.findMany({
        where: { organizationId: p.organizationId, partnerId: p.partnerId },
        select: {
          id: true,
          status: true,
          amountMinor: true,
          currency: true,
          createdAt: true,
          paidAt: true,
          paidReference: true,
          registration: { select: { customerName: true } },
          booking: { select: { project: { select: { name: true } } } },
        },
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
    );
  }
}
