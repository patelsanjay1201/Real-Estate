import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { loadReceipt } from '../payments/receipt';
import type { Readable } from 'node:stream';
import { HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@reos/db';
import { businessRule, conflict, notFound } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { Mailer } from '../../infrastructure/mail/mailer';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { StorageError, StorageFactory } from '../../infrastructure/storage/storage';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { allocate, today } from '../payments/payments.service';
import type * as D from './portal.dto';
import type { CustomerContext } from './portal.guard';
import { PORTAL_SESSION_HOURS, PortalTokens } from './portal-tokens';

/** A code lasts this long and allows this many tries; an account gets at most this many codes an hour. */
export const CODE_MINUTES = 10;
export const CODE_TRIES = 5;
export const CODES_PER_HOUR = 5;

const codeHash = (accountId: string, code: string) => createHash('sha256').update(`${accountId}:${code}`).digest('hex');
const invalidCode = () =>
  new UnauthorizedException({ code: 'INVALID_CODE', message: 'That code is wrong or has expired. Ask for a new one.' });

/** Bookings a customer can see in the portal: confirmed ones, and cancelled ones (for refunds and history). */
const VISIBLE_BOOKING: Prisma.BookingWhereInput = { status: { in: ['CONFIRMED', 'CANCELLED'] } };

const BOOKING_SELECT = {
  id: true,
  number: true,
  status: true,
  agreedPriceMinor: true,
  currency: true,
  decidedAt: true,
  leadId: true,
  project: { select: { name: true } },
  unit: { select: { unitNumber: true, floor: true, tower: { select: { name: true } }, unitType: { select: { name: true } } } },
} satisfies Prisma.BookingSelect;

@Injectable()
export class PortalService {
  private readonly logger = new Logger('Portal');
  private readonly webOrigin: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
    private readonly tokens: PortalTokens,
    private readonly storages: StorageFactory,
    config: ConfigService,
  ) {
    this.webOrigin = config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000';
  }

  // ─── Staff: giving and taking away access ──────────────────────────────────

  private async scopedLead(tx: Tx, ctx: TenantContext, leadId: string) {
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
      select: { id: true, contactId: true, contact: { select: { fullName: true, email: true } } },
    });
    if (!lead) throw notFound('Lead');
    return lead;
  }

  async access(ctx: TenantContext, leadId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.scopedLead(tx, ctx, leadId);
      const account = await tx.portalAccount.findFirst({
        where: { organizationId: ctx.organizationId, contactId: lead.contactId },
        include: { invitedBy: { select: { user: { select: { fullName: true } } } } },
      });
      const eligible = await tx.booking.count({
        where: { organizationId: ctx.organizationId, status: 'CONFIRMED', lead: { contactId: lead.contactId } },
      });
      return { account, eligible: eligible > 0, contactEmail: lead.contact.email };
    });
  }

  /** Gives the lead's customer portal access. Only customers with a confirmed booking get access. */
  async grant(ctx: TenantContext, leadId: string, dto: D.GrantPortalDto) {
    const result = await this.db.tenant(ctx, async (tx) => {
      const lead = await this.scopedLead(tx, ctx, leadId);
      const email = (dto.email ?? lead.contact.email ?? '').trim().toLowerCase();
      if (!email) throw businessRule('EMAIL_REQUIRED', 'Enter the email address the customer will sign in with');
      const confirmed = await tx.booking.count({
        where: { organizationId: ctx.organizationId, status: 'CONFIRMED', lead: { contactId: lead.contactId } },
      });
      if (!confirmed) throw businessRule('NO_CONFIRMED_BOOKING', 'The portal is for customers with a confirmed booking');
      const taken = await tx.portalAccount.findFirst({
        where: { organizationId: ctx.organizationId, email, contactId: { not: lead.contactId } },
        select: { id: true },
      });
      if (taken) throw conflict('EMAIL_IN_USE', 'Another customer already signs in with this email');
      const existing = await tx.portalAccount.findFirst({ where: { organizationId: ctx.organizationId, contactId: lead.contactId } });
      if (existing?.status === 'ACTIVE') throw conflict('PORTAL_ALREADY_ACTIVE', 'This customer already has portal access');
      const account = existing
        ? await tx.portalAccount.update({
            where: { id: existing.id },
            data: { status: 'ACTIVE', email, invitedById: ctx.membershipId, revokedAt: null, revokedById: null, version: { increment: 1 } },
          })
        : await tx.portalAccount.create({
            data: { organizationId: ctx.organizationId, contactId: lead.contactId, email, invitedById: ctx.membershipId },
          });
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: lead.id,
          type: 'PORTAL_ACCESS_GRANTED',
          actorId: ctx.membershipId,
          data: { email },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'portal.access_granted',
        entityType: 'portal_account',
        entityId: account.id,
        before: existing ? { status: existing.status, email: existing.email } : undefined,
        after: { status: 'ACTIVE', email, contactId: lead.contactId },
      });
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true, slug: true } });
      return { account, org, name: lead.contact.fullName };
    });

    // Sent after commit: a failed send never undoes the access, and the customer can ask for a code from the sign-in page.
    const link = `${this.webOrigin}/portal/login?org=${encodeURIComponent(result.org.slug)}`;
    const sent = await this.mailer
      .send({
        to: result.account.email,
        subject: `Your ${result.org.name} customer portal`,
        text: `Hello ${result.name},\n\nYou can now follow your booking, payments and documents online.\nSign in at ${link} with this email address; we will email you a one-time code each time.`,
      })
      .catch((e) => {
        this.logger.error(`Portal welcome email failed for account ${result.account.id}`, e);
        return { delivered: false };
      });
    return { account: result.account, emailDelivered: sent.delivered };
  }

  /** Takes access away at once: every portal session of the customer ends. */
  async revoke(ctx: TenantContext, leadId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.scopedLead(tx, ctx, leadId);
      const account = await tx.portalAccount.findFirst({ where: { organizationId: ctx.organizationId, contactId: lead.contactId } });
      if (!account || account.status !== 'ACTIVE') throw businessRule('PORTAL_NOT_ACTIVE', 'This customer has no portal access');
      const now = new Date();
      const after = await tx.portalAccount.update({
        where: { id: account.id },
        data: { status: 'REVOKED', revokedAt: now, revokedById: ctx.membershipId, version: { increment: 1 } },
      });
      const ended = await tx.portalSession.updateMany({
        where: { organizationId: ctx.organizationId, accountId: account.id, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: lead.id,
          type: 'PORTAL_ACCESS_REVOKED',
          actorId: ctx.membershipId,
          data: { email: account.email },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'portal.access_revoked',
        entityType: 'portal_account',
        entityId: account.id,
        before: { status: 'ACTIVE' },
        after: { status: 'REVOKED', sessionsEnded: ended.count },
      });
      return after;
    });
  }

  // ─── Customer sign-in ──────────────────────────────────────────────────────

  private async orgId(slug: string): Promise<string | null> {
    const rows = await this.db.global((tx) => tx.$queryRaw<{ id: string | null }[]>`SELECT active_organization_by_slug(${slug}) AS id`);
    return rows[0]?.id ?? null;
  }

  /**
   * Emails a one-time code if the address has portal access. The answer is the same either way, so the
   * sign-in page never tells anyone which addresses are customers.
   */
  async requestCode(dto: D.RequestCodeDto, meta: { ip?: string; requestId?: string }) {
    const organizationId = await this.orgId(dto.organization);
    if (!organizationId) return;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const issued = await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const account = await tx.portalAccount.findFirst({ where: { organizationId, email: dto.email, status: 'ACTIVE' } });
      if (!account) return null;
      const recent = await tx.portalLoginCode.count({
        where: { organizationId, accountId: account.id, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
      });
      if (recent >= CODES_PER_HOUR) return null;
      // A new code replaces any earlier one still waiting.
      await tx.portalLoginCode.updateMany({ where: { organizationId, accountId: account.id, usedAt: null }, data: { usedAt: new Date() } });
      await tx.portalLoginCode.create({
        data: {
          organizationId,
          accountId: account.id,
          codeHash: codeHash(account.id, code),
          expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000),
        },
      });
      await this.audit.record(
        tx,
        { organizationId, userId: account.id, ...meta },
        { action: 'portal.code_sent', entityType: 'portal_account', entityId: account.id },
        'CUSTOMER',
      );
      const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });
      return { account, org };
    });
    if (!issued) return;
    await this.mailer
      .send({
        to: issued.account.email,
        subject: `${code} is your ${issued.org.name} sign-in code`,
        text: `Your sign-in code is ${code}. It expires in ${CODE_MINUTES} minutes.\nIf you did not ask for it, you can ignore this email.`,
      })
      .catch((e) => this.logger.error(`Portal code email failed for account ${issued.account.id}`, e));
  }

  /** Checks the code and starts a portal session. Wrong codes count against the code's tries. */
  async verify(dto: D.VerifyCodeDto, meta: { ip?: string; requestId?: string }) {
    const organizationId = await this.orgId(dto.organization);
    if (!organizationId) throw invalidCode();
    const result = await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const account = await tx.portalAccount.findFirst({ where: { organizationId, email: dto.email, status: 'ACTIVE' } });
      if (!account) return null;
      // Lock the code so two guesses at once cannot both use the last try or both sign in.
      const [c] = await tx.$queryRaw<{ id: string; code_hash: string; attempts: number }[]>`
        SELECT id, code_hash, attempts FROM portal_login_codes
        WHERE organization_id = ${organizationId}::uuid AND account_id = ${account.id}::uuid
          AND used_at IS NULL AND expires_at > now() AND attempts < ${CODE_TRIES}
        ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
      if (!c) return null;
      const expected = Buffer.from(c.code_hash, 'hex');
      const given = Buffer.from(codeHash(account.id, dto.code), 'hex');
      if (!timingSafeEqual(expected, given)) {
        await tx.portalLoginCode.update({ where: { id: c.id }, data: { attempts: { increment: 1 } } });
        return null;
      }
      const now = new Date();
      await tx.portalLoginCode.update({ where: { id: c.id }, data: { usedAt: now } });
      const session = await tx.portalSession.create({
        data: { organizationId, accountId: account.id, expiresAt: new Date(now.getTime() + PORTAL_SESSION_HOURS * 3_600_000), ip: meta.ip },
      });
      await tx.portalAccount.update({ where: { id: account.id }, data: { lastLoginAt: now } });
      await this.audit.record(
        tx,
        { organizationId, userId: account.id, ...meta },
        { action: 'portal.signed_in', entityType: 'portal_account', entityId: account.id, after: { sessionId: session.id } },
        'CUSTOMER',
      );
      return { account, session };
    });
    if (!result) throw invalidCode();
    const accessToken = await this.tokens.sign({ oid: organizationId, aid: result.account.id, sid: result.session.id });
    return { accessToken, expiresAt: result.session.expiresAt };
  }

  async signOut(c: CustomerContext) {
    await this.db.tenant(c, (tx) =>
      tx.portalSession.updateMany({ where: { id: c.sessionId, organizationId: c.organizationId }, data: { revokedAt: new Date() } }),
    );
  }

  // ─── Customer views ────────────────────────────────────────────────────────

  async me(c: CustomerContext) {
    return this.db.tenant(c, async (tx) => {
      const a = await tx.portalAccount.findFirstOrThrow({
        where: { id: c.accountId, organizationId: c.organizationId },
        select: { email: true, contact: { select: { fullName: true } } },
      });
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: c.organizationId },
        select: { name: true, slug: true, timezone: true },
      });
      return { name: a.contact.fullName, email: a.email, organization: org };
    });
  }

  private mine(c: CustomerContext): Prisma.BookingWhereInput {
    return { organizationId: c.organizationId, lead: { contactId: c.contactId }, ...VISIBLE_BOOKING };
  }

  async bookings(c: CustomerContext) {
    return this.db.tenant(c, (tx) => tx.booking.findMany({ where: this.mine(c), select: BOOKING_SELECT, orderBy: { number: 'desc' } }));
  }

  /** One booking with only what the customer should see: verified money, step progress and their documents. */
  async booking(c: CustomerContext, id: string) {
    return this.db.tenant(c, async (tx) => {
      const b = await tx.booking.findFirst({ where: { AND: [{ id }, this.mine(c)] }, select: BOOKING_SELECT });
      if (!b) throw notFound('Booking');
      const [plan, payments, refunds, checklist, documents, org] = await Promise.all([
        tx.paymentPlan.findFirst({
          where: { organizationId: c.organizationId, bookingId: id, status: 'APPROVED' },
          include: { installments: { orderBy: { position: 'asc' } } },
        }),
        tx.payment.findMany({
          where: { organizationId: c.organizationId, bookingId: id, status: 'CONFIRMED' },
          orderBy: { receivedOn: 'asc' },
        }),
        tx.refund.findMany({
          where: { organizationId: c.organizationId, bookingId: id, status: { in: ['APPROVED', 'PAID'] } },
          orderBy: { id: 'asc' },
        }),
        tx.onboardingChecklist.findFirst({
          where: { organizationId: c.organizationId, bookingId: id },
          include: { steps: { orderBy: { position: 'asc' } } },
        }),
        tx.document.findMany({
          where: { organizationId: c.organizationId, leadId: b.leadId, status: { not: 'ARCHIVED' } },
          orderBy: { id: 'desc' },
        }),
        tx.organization.findUniqueOrThrow({ where: { id: c.organizationId }, select: { timezone: true } }),
      ]);
      const confirmed = payments.reduce((s, p) => s + p.amountMinor, 0n);
      const allocation = plan ? allocate(plan.installments, confirmed, today(org.timezone)) : [];
      return { booking: b, plan, allocation, payments, refunds, checklist, documents, confirmed };
    });
  }

  /** The receipt for a confirmed payment on one of the customer's bookings. */
  receipt(c: CustomerContext, id: string) {
    return this.db.tenant(c, (tx) => loadReceipt(tx, c.organizationId, { id, booking: this.mine(c) }, false));
  }

  /** A document on one of the customer's booked leads. Every download is audited. */
  async content(
    c: CustomerContext,
    id: string,
  ): Promise<{ doc: { fileName: string; contentType: string; sizeBytes: number }; stream: Readable }> {
    const doc = await this.db.tenant(c, async (tx) => {
      const d = await tx.document.findFirst({
        where: {
          id,
          organizationId: c.organizationId,
          status: { not: 'ARCHIVED' },
          lead: { contactId: c.contactId, bookings: { some: VISIBLE_BOOKING } },
        },
      });
      if (!d) throw notFound('Document');
      await this.audit.record(
        tx,
        c,
        { action: 'document.downloaded', entityType: 'document', entityId: id, after: { fileName: d.fileName, via: 'portal' } },
        'CUSTOMER',
      );
      return d;
    });
    const storage = this.storages.storage;
    if (!storage.configured || storage.provider !== doc.storageProvider) {
      throw new HttpException(
        { code: 'STORAGE_UNAVAILABLE', message: 'This file cannot be downloaded right now' },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    try {
      return { doc, stream: await storage.get(doc.storageKey) };
    } catch (e) {
      throw new HttpException(
        { code: 'STORAGE_FAILED', message: e instanceof StorageError ? e.message : 'Could not read the file' },
        HttpStatus.BAD_GATEWAY,
      );
    }
  }
}
