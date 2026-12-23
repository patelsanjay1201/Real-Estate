import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type ChannelPartner } from '@reos/db';
import { businessRule, conflict, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { Mailer } from '../../infrastructure/mail/mailer';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toE164 } from '../leads/phone';
import type * as D from './partners.dto';

export const PARTNER_INC = {
  manager: { select: { id: true, status: true, user: { select: { fullName: true } } } },
} satisfies Prisma.ChannelPartnerInclude;
export type PartnerRow = Prisma.ChannelPartnerGetPayload<{ include: typeof PARTNER_INC }>;

const USER_INC = { invitedBy: { select: { user: { select: { fullName: true } } } } } satisfies Prisma.PartnerUserInclude;

/** The partner registry: firms, their commission terms, whether they are active, and who may sign in for them. */
@Injectable()
export class PartnersService {
  private readonly logger = new Logger('Partners');
  private readonly region: string;
  private readonly webOrigin: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
    config: ConfigService,
  ) {
    this.region = String(config.get('DEFAULT_PHONE_REGION') ?? 'IN');
    this.webOrigin = config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000';
  }

  list(ctx: TenantContext, q: D.PartnerQuery): Promise<PartnerRow[]> {
    return this.db.tenant(ctx, (tx) =>
      tx.channelPartner.findMany({
        where: {
          organizationId: ctx.organizationId,
          ...(q.status ? { status: q.status } : {}),
          ...(q.q
            ? {
                OR: (['firmName', 'contactName', 'reraNumber'] as const).map((f) => ({
                  [f]: { contains: q.q, mode: 'insensitive' as const },
                })),
              }
            : {}),
        },
        include: PARTNER_INC,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
    );
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.find(tx, ctx, id));
  }

  async create(ctx: TenantContext, dto: D.CreatePartnerDto): Promise<PartnerRow> {
    return this.unique(() =>
      this.db.tenant(ctx, async (tx) => {
        await this.checkManager(tx, ctx, dto.managerId);
        const p = await tx.channelPartner.create({
          data: {
            organizationId: ctx.organizationId,
            firmName: dto.firmName,
            reraNumber: dto.reraNumber || null,
            contactName: dto.contactName,
            phone: this.phone(dto.phone),
            email: dto.email || null,
            city: dto.city || null,
            pan: dto.pan || null,
            gstin: dto.gstin || null,
            ...terms(dto),
            notes: dto.notes || null,
            managerId: dto.managerId ?? null,
            createdById: ctx.membershipId,
          },
          include: PARTNER_INC,
        });
        await this.audit.record(tx, ctx, {
          action: 'partner.created',
          entityType: 'channel_partner',
          entityId: p.id,
          after: auditView(p),
        });
        return p;
      }),
    );
  }

  /** Changed commission terms apply to customers registered from now on; earlier registrations keep theirs. */
  async update(ctx: TenantContext, id: string, dto: D.UpdatePartnerDto, expectedVersion?: number): Promise<PartnerRow> {
    return this.unique(() =>
      this.db.tenant(ctx, async (tx) => {
        const before = await this.lock(tx, ctx, id, expectedVersion);
        if (dto.managerId !== undefined && dto.managerId !== before.managerId) await this.checkManager(tx, ctx, dto.managerId);
        const touchesTerms = [dto.commissionType, dto.commissionRateBps, dto.commissionFixedMinor].some((v) => v !== undefined);
        const reraNumber = dto.reraNumber === undefined ? undefined : dto.reraNumber || null;
        if (before.status === 'ACTIVE' && reraNumber === null)
          throw businessRule('PARTNER_INCOMPLETE', 'An active partner needs a RERA agent registration number');
        // Null or an empty string clears a field; leaving it out keeps it.
        const opt = (v: string | null | undefined) => (v === undefined ? undefined : v || null);
        const after = await tx.channelPartner.update({
          where: { id },
          data: {
            firmName: dto.firmName ?? undefined,
            reraNumber,
            contactName: dto.contactName ?? undefined,
            phone: dto.phone ? this.phone(dto.phone) : undefined,
            email: opt(dto.email),
            city: opt(dto.city),
            pan: opt(dto.pan),
            gstin: opt(dto.gstin),
            ...(touchesTerms ? terms(dto) : {}),
            notes: opt(dto.notes),
            managerId: dto.managerId,
            version: { increment: 1 },
          },
          include: PARTNER_INC,
        });
        await this.audit.record(tx, ctx, {
          action: 'partner.updated',
          entityType: 'channel_partner',
          entityId: id,
          before: auditView(before),
          after: { ...auditView(after), panChanged: before.pan !== after.pan, gstinChanged: before.gstin !== after.gstin },
        });
        return after;
      }),
    );
  }

  activate(ctx: TenantContext, id: string, expectedVersion?: number): Promise<PartnerRow> {
    return this.db.tenant(ctx, async (tx) => {
      const p = await this.lock(tx, ctx, id, expectedVersion);
      if (p.status === 'ACTIVE') throw businessRule('PARTNER_ACTIVE', 'The partner is already active');
      if (!p.reraNumber || !p.commissionType)
        throw businessRule('PARTNER_INCOMPLETE', 'Add the RERA agent registration number and the commission terms before activating');
      return this.setStatus(tx, ctx, p, 'ACTIVE', null);
    });
  }

  /** A suspended partner registers nobody and cannot sign in. Running protection and commissions stay for people to decide. */
  suspend(ctx: TenantContext, id: string, reason: string, expectedVersion?: number): Promise<PartnerRow> {
    return this.db.tenant(ctx, async (tx) => {
      const p = await this.lock(tx, ctx, id, expectedVersion);
      if (p.status === 'SUSPENDED') throw businessRule('PARTNER_SUSPENDED', 'The partner is already suspended');
      await tx.partnerSession.updateMany({
        where: { organizationId: ctx.organizationId, user: { partnerId: id }, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return this.setStatus(tx, ctx, p, 'SUSPENDED', reason);
    });
  }

  settings(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const o = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { partnerProtectionDays: true } });
      return { protectionDays: o.partnerProtectionDays };
    });
  }

  saveSettings(ctx: TenantContext, dto: D.PartnerSettingsDto) {
    return this.db.tenant(ctx, async (tx) => {
      const where = { id: ctx.organizationId };
      const before = await tx.organization.findUniqueOrThrow({ where, select: { partnerProtectionDays: true } });
      await tx.organization.update({ where, data: { partnerProtectionDays: dto.protectionDays } });
      await this.audit.record(tx, ctx, {
        action: 'partner.settings_updated',
        entityType: 'organization',
        entityId: ctx.organizationId,
        before: { protectionDays: before.partnerProtectionDays },
        after: { protectionDays: dto.protectionDays },
      });
      return { protectionDays: dto.protectionDays };
    });
  }

  // ─── Partner portal access ─────────────────────────────────────────────────

  users(ctx: TenantContext, partnerId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, partnerId);
      return tx.partnerUser.findMany({
        where: { organizationId: ctx.organizationId, partnerId },
        include: USER_INC,
        orderBy: { id: 'asc' },
        take: 200,
      });
    });
  }

  /** Gives a person at the partner access (again), and emails them the sign-in link. */
  async invite(ctx: TenantContext, partnerId: string, dto: D.InvitePartnerUserDto) {
    const r = await this.unique(
      () =>
        this.db.tenant(ctx, async (tx) => {
          const p = await this.lock(tx, ctx, partnerId);
          if (p.status !== 'ACTIVE') throw businessRule('PARTNER_NOT_ACTIVE', 'Activate the partner before giving portal access');
          const existing = await tx.partnerUser.findFirst({ where: { organizationId: ctx.organizationId, email: dto.email } });
          if (existing && existing.partnerId !== partnerId) throw emailInUse();
          if (existing?.status === 'ACTIVE') throw conflict('PORTAL_ALREADY_ACTIVE', 'This person already has portal access');
          const user = existing
            ? await tx.partnerUser.update({
                where: { id: existing.id },
                data: { fullName: dto.fullName, status: 'ACTIVE', invitedById: ctx.membershipId, revokedAt: null, revokedById: null },
                include: USER_INC,
              })
            : await tx.partnerUser.create({
                data: { organizationId: ctx.organizationId, partnerId, ...dto, invitedById: ctx.membershipId },
                include: USER_INC,
              });
          await this.audit.record(tx, ctx, {
            action: 'partner.access_granted',
            entityType: 'partner_user',
            entityId: user.id,
            after: { partnerId, email: dto.email },
          });
          const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true, slug: true } });
          return { user, org, firmName: p.firmName };
        }),
      emailInUse,
    );
    // Sent after commit: a failed send never undoes the access.
    const link = `${this.webOrigin}/partner/login?org=${encodeURIComponent(r.org.slug)}`;
    const sent = await this.mailer
      .send({
        to: r.user.email,
        subject: `Your ${r.org.name} channel partner portal`,
        text: `Hello ${r.user.fullName},\n\nYou can now register customers for ${r.org.name} on behalf of ${r.firmName} and follow them online.\nSign in at ${link} with this email address; we will email you a one-time code each time.`,
      })
      .catch((e) => {
        this.logger.error(`Partner welcome email failed for user ${r.user.id}`, e);
        return { delivered: false };
      });
    return { user: r.user, emailDelivered: sent.delivered };
  }

  revoke(ctx: TenantContext, partnerId: string, userId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const user = await tx.partnerUser.findFirst({ where: { id: userId, partnerId, organizationId: ctx.organizationId } });
      if (!user) throw notFound('Partner user');
      if (user.status !== 'ACTIVE') throw businessRule('PORTAL_NOT_ACTIVE', 'This person has no portal access');
      const now = new Date();
      const after = await tx.partnerUser.update({
        where: { id: userId },
        data: { status: 'REVOKED', revokedAt: now, revokedById: ctx.membershipId },
        include: USER_INC,
      });
      await tx.partnerSession.updateMany({
        where: { organizationId: ctx.organizationId, userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await this.audit.record(tx, ctx, {
        action: 'partner.access_revoked',
        entityType: 'partner_user',
        entityId: userId,
        before: { status: 'ACTIVE' },
        after: { status: 'REVOKED' },
      });
      return after;
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async find(tx: Tx, ctx: TenantContext, id: string): Promise<PartnerRow> {
    const p = await tx.channelPartner.findFirst({ where: { id, organizationId: ctx.organizationId }, include: PARTNER_INC });
    if (!p) throw notFound('Partner');
    return p;
  }

  private async lock(tx: Tx, ctx: TenantContext, id: string, expectedVersion?: number) {
    await tx.$queryRaw`SELECT id FROM channel_partners WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const p = await this.find(tx, ctx, id);
    if (expectedVersion !== undefined && p.version !== expectedVersion) throw staleVersion();
    return p;
  }

  private async setStatus(tx: Tx, ctx: TenantContext, p: PartnerRow, status: 'ACTIVE' | 'SUSPENDED', reason: string | null) {
    const after = await tx.channelPartner.update({
      where: { id: p.id },
      data: { status, suspendReason: reason, version: { increment: 1 } },
      include: PARTNER_INC,
    });
    await this.audit.record(tx, ctx, {
      action: status === 'ACTIVE' ? 'partner.activated' : 'partner.suspended',
      entityType: 'channel_partner',
      entityId: p.id,
      before: { status: p.status },
      after: { status, ...(reason ? { reason } : {}) },
    });
    return after;
  }

  private async checkManager(tx: Tx, ctx: TenantContext, managerId?: string | null) {
    if (!managerId) return;
    const ok = await tx.membership.count({
      where: {
        id: managerId,
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        roles: { some: { role: { permissions: { some: { permissionKey: 'lead:update' } } } } },
      },
    });
    if (!ok) throw businessRule('UNKNOWN_MANAGER', 'Choose an active member who works with leads');
  }

  private phone(input: string) {
    const p = toE164(input, this.region);
    if (!p) throw businessRule('INVALID_PHONE', 'phone is not a valid phone number');
    return p;
  }

  private async unique<T>(
    fn: () => Promise<T>,
    error = () => conflict('RERA_IN_USE', 'Another partner has this RERA registration number'),
  ): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw error();
      throw e;
    }
  }
}

const emailInUse = () => conflict('EMAIL_IN_USE', 'Someone at another partner already signs in with this email');

/** The three commission columns, checked to agree with each other. */
function terms(dto: Pick<D.UpdatePartnerDto, 'commissionType' | 'commissionRateBps' | 'commissionFixedMinor'>) {
  const { commissionType: type, commissionRateBps: bps, commissionFixedMinor: fixed } = dto;
  if (!type && bps === undefined && fixed === undefined) return {};
  if (type === 'PERCENT' && bps && fixed === undefined) return { commissionType: type, commissionRateBps: bps, commissionFixedMinor: null };
  if (type === 'FIXED' && fixed && bps === undefined)
    return { commissionType: type, commissionRateBps: null, commissionFixedMinor: BigInt(fixed) };
  throw businessRule('COMMISSION_TERMS', 'Send PERCENT with commissionRateBps, or FIXED with commissionFixedMinor');
}

/** What the audit log keeps: everything but the tax numbers, which are only said to have changed. */
function auditView(p: ChannelPartner) {
  return {
    firmName: p.firmName,
    reraNumber: p.reraNumber,
    contactName: p.contactName,
    phone: p.phone,
    email: p.email,
    city: p.city,
    commissionType: p.commissionType,
    commissionRateBps: p.commissionRateBps,
    commissionFixedMinor: p.commissionFixedMinor?.toString() ?? null,
    managerId: p.managerId,
  };
}
