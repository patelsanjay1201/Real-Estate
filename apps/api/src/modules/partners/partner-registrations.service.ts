import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@reos/db';
import { businessRule, conflict, notFound } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { uuidv7 } from '../../common/uuid';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { enterLead, type EntryActor } from '../leads/lead-entry';
import { leadScopeWhere } from '../leads/lead-scope';
import { toE164 } from '../leads/phone';
import { startResponseSla } from '../sla/sla-clock';
import { notifyMany } from '../social/social-common';
import { setLeadFollowUp } from '../tasks/follow-ups';
import { emitEvent } from '../workflows/events';
import type * as D from './partners.dto';
import { effectiveStatus, protectedUntil } from './partner-rules';

export const REGISTRATION_INC = {
  partner: { select: { id: true, firmName: true } },
  project: { select: { id: true, name: true } },
  lead: {
    select: {
      id: true,
      stage: { select: { name: true, category: true } },
      mergedInto: { select: { id: true, stage: { select: { name: true, category: true } } } },
    },
  },
  registeredBy: { select: { id: true, user: { select: { fullName: true } } } },
  partnerUser: { select: { id: true, fullName: true } },
  releasedBy: { select: { id: true, user: { select: { fullName: true } } } },
} satisfies Prisma.PartnerLeadRegistrationInclude;
export type RegistrationRow = Prisma.PartnerLeadRegistrationGetPayload<{ include: typeof REGISTRATION_INC }>;

/** Who is registering: a member for the partner, or the partner's own user in the partner portal. */
export type Registrar =
  | { kind: 'member'; ctx: TenantContext }
  | { kind: 'partner'; organizationId: string; partnerUserId: string; requestId?: string; ip?: string };

/**
 * Registering customers for channel partners, and the protection window that decides who gets the credit
 * (ADR 0039). A customer nobody is working yet becomes a lead and is protected for the partner; anyone
 * else is recorded as a duplicate and the partner learns only that it is not protected.
 */
@Injectable()
export class PartnerRegistrationsService {
  private readonly region: string;
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.region = String(config.get('DEFAULT_PHONE_REGION') ?? 'IN');
  }

  async register(who: Registrar, partnerId: string, dto: D.RegisterCustomerDto): Promise<RegistrationRow> {
    const phone = toE164(dto.phone, this.region);
    if (!phone) throw businessRule('INVALID_PHONE', 'phone is not a valid phone number');
    const session = who.kind === 'member' ? who.ctx : { organizationId: who.organizationId, userId: '' };
    // The same person can come in through another door at the same moment; the unique keys decide, and we look again.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.tenant(session, (tx) => this.enter(tx, who, session.organizationId, partnerId, phone, dto));
      } catch (e) {
        if (attempt < 2 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
        throw e;
      }
    }
  }

  private async enter(tx: Tx, who: Registrar, org: string, partnerId: string, phone: string, dto: D.RegisterCustomerDto) {
    const partner = await tx.channelPartner.findFirst({
      where: { id: partnerId, organizationId: org },
      include: { manager: { select: { id: true, status: true } } },
    });
    if (!partner) throw notFound('Partner');
    if (partner.status !== 'ACTIVE' || !partner.commissionType)
      throw businessRule('PARTNER_NOT_ACTIVE', 'Only an active partner can register customers');
    if (dto.projectId && !(await tx.project.count({ where: { id: dto.projectId, organizationId: org } })))
      throw businessRule('UNKNOWN_PROJECT', 'The project does not exist');

    // Two partners registering one person at the same moment take turns here, even when there is no contact row
    // to lock yet. The keys are taken in a fixed order, so two registrations cannot wait for each other.
    const email = dto.email?.toLowerCase();
    for (const key of [phone, email].filter((k): k is string => !!k).sort()) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`partner-registration:${org}:${key}`}, 0))`;
    }
    const now = new Date();
    const contactIds = await this.samePerson(tx, org, phone, email);
    const protection = contactIds.length
      ? await tx.partnerLeadRegistration.findFirst({
          where: { organizationId: org, contactId: { in: contactIds }, status: 'PROTECTED', protectedUntil: { gt: now } },
        })
      : null;
    if (protection?.partnerId === partnerId)
      throw conflict('ALREADY_REGISTERED', 'This partner has already registered this customer, and the protection is still running');
    const openLead = contactIds.length
      ? await tx.lead.findFirst({
          where: { organizationId: org, contactId: { in: contactIds }, mergedIntoId: null, stage: { category: 'OPEN' } },
          orderBy: { id: 'asc' },
          select: { id: true, contactId: true },
        })
      : null;

    const id = uuidv7();
    const common = {
      id,
      organizationId: org,
      partnerId,
      projectId: dto.projectId ?? null,
      customerName: dto.fullName,
      customerPhone: phone,
      customerEmail: email ?? null,
      requirements: dto.requirements ?? null,
      registeredAt: now,
      commissionType: partner.commissionType,
      commissionRateBps: partner.commissionRateBps,
      commissionFixedMinor: partner.commissionFixedMinor,
      registeredById: who.kind === 'member' ? who.ctx.membershipId : null,
      partnerUserId: who.kind === 'partner' ? who.partnerUserId : null,
    };
    const known = openLead ?? (protection ? { id: protection.leadId, contactId: protection.contactId } : null);
    let row: RegistrationRow;
    if (known) {
      row = await tx.partnerLeadRegistration.create({
        data: { ...common, status: 'DUPLICATE', contactId: known.contactId, leadId: known.id },
        include: REGISTRATION_INC,
      });
    } else {
      // Protection that ran out steps aside before a new one starts (one protected row per customer).
      await tx.partnerLeadRegistration.updateMany({
        where: { organizationId: org, contactId: { in: contactIds }, status: 'PROTECTED' },
        data: { status: 'EXPIRED' },
      });
      const lead = await this.newLead(tx, who, org, partner, phone, dto, id);
      const { partnerProtectionDays } = await tx.organization.findUniqueOrThrow({
        where: { id: org },
        select: { partnerProtectionDays: true },
      });
      row = await tx.partnerLeadRegistration.create({
        data: {
          ...common,
          status: 'PROTECTED',
          contactId: lead.contactId,
          leadId: lead.id,
          protectedUntil: protectedUntil(now, partnerProtectionDays),
        },
        include: REGISTRATION_INC,
      });
    }

    await tx.leadActivity.create({
      data: {
        organizationId: org,
        leadId: row.leadId,
        type: 'PARTNER_REGISTERED',
        origin: who.kind === 'member' ? 'HUMAN' : 'SYSTEM',
        actorId: who.kind === 'member' ? who.ctx.membershipId : null,
        body: known ? (dto.requirements ?? null) : null,
        data: { partner: partner.firmName, status: row.status, protectedUntil: row.protectedUntil?.toISOString() ?? null },
      },
    });
    await this.audit.record(
      tx,
      who.kind === 'member' ? who.ctx : { organizationId: org, userId: who.partnerUserId, requestId: who.requestId, ip: who.ip },
      {
        action: 'partner.lead_registered',
        entityType: 'partner_registration',
        entityId: id,
        after: { partnerId, leadId: row.leadId, status: row.status, protectedUntil: row.protectedUntil?.toISOString() ?? null },
      },
      who.kind === 'member' ? 'USER' : 'PARTNER',
    );
    await emitEvent(tx, {
      organizationId: org,
      type: 'partner.lead_registered',
      leadId: row.leadId,
      entityType: 'partner_registration',
      entityId: id,
      data: { partnerId, status: row.status },
      actorId: who.kind === 'member' ? who.ctx.membershipId : null,
    });
    if (partner.manager?.status === 'ACTIVE' && !(who.kind === 'member' && who.ctx.membershipId === partner.manager.id)) {
      await notifyMany(tx, org, [partner.manager.id], {
        kind: 'partner.lead_registered',
        title: known ? `${partner.firmName} registered a customer you already have` : `${partner.firmName} registered a new customer`,
        body: known ? 'The registration is recorded as a duplicate and is not protected.' : 'The customer is protected for this partner.',
        link: `/partners/${partnerId}`,
        entityType: 'partner_registration',
        entityId: id,
        dedupeKey: `partner-registration:${id}`,
      });
    }
    return row;
  }

  /** Every contact that is this person: by either phone number or by email, following merges both ways. */
  private async samePerson(tx: Tx, org: string, phone: string, email?: string): Promise<string[]> {
    const hits = await tx.contact.findMany({
      where: { organizationId: org, OR: [{ phone }, { altPhone: phone }, ...(email ? [{ email }] : [])] },
      select: { id: true, mergedIntoId: true },
    });
    if (!hits.length) return [];
    const roots = [...new Set(hits.map((h) => h.mergedIntoId ?? h.id))];
    const merged = await tx.contact.findMany({ where: { organizationId: org, mergedIntoId: { in: roots } }, select: { id: true } });
    return [...new Set([...roots, ...merged.map((m) => m.id)])];
  }

  private async newLead(
    tx: Tx,
    who: Registrar,
    org: string,
    partner: { firmName: string; manager: { id: string; status: string } | null },
    phone: string,
    dto: D.RegisterCustomerDto,
    registrationId: string,
  ) {
    const member = who.kind === 'member' ? who.ctx : null;
    const manager = partner.manager?.status === 'ACTIVE' ? partner.manager.id : null;
    // Without the right to assign, a member registers the customer as their own lead, as in manual entry.
    const mine = member && !member.permissions.has('lead:assign') ? member.membershipId : null;
    const actor: EntryActor = member
      ? { ...member, membershipId: member.membershipId }
      : { organizationId: org, membershipId: null, ip: who.kind === 'partner' ? who.ip : undefined };
    const entry = await enterLead(tx, this.audit, actor, {
      contact: {
        fullName: dto.fullName,
        phone,
        email: dto.email,
        city: dto.city,
        // The partner confirmed the customer agreed to a call; messages need the customer's own opt-in.
        callOptIn: true,
        consentSource: `channel partner ${partner.firmName}`.slice(0, 200),
      },
      source: 'CHANNEL_PARTNER',
      sourceDetail: partner.firmName,
      projectId: dto.projectId ?? null,
      requirements: dto.requirements ?? null,
      ownerId: mine,
      fallbackOwnerId: manager ?? member?.membershipId ?? null,
      origin: member ? 'HUMAN' : 'SYSTEM',
      touch: { type: 'partner', id: registrationId },
    });
    // The caller checked that this person has no open lead, so a new one is made.
    if (entry.kind !== 'created') throw conflict('CUSTOMER_JUST_ADDED', 'This customer was just added by someone else; try again');
    const { lead } = entry;
    const due = (await startResponseSla(tx, org, lead.id)) ?? new Date(Date.now() + 30 * 60_000);
    if (lead.ownerId) {
      await setLeadFollowUp(
        tx,
        { organizationId: org, membershipId: member?.membershipId ?? null },
        lead.id,
        due,
        `Call ${dto.fullName} (from ${partner.firmName})`.slice(0, 200),
        lead.ownerId,
      );
    }
    return lead;
  }

  /** A partner's registrations on leads the member may see, or that they registered themselves. */
  list(ctx: TenantContext, partnerId: string, q: D.RegistrationQuery) {
    return this.db.tenant(ctx, async (tx) => {
      if (!(await tx.channelPartner.count({ where: { id: partnerId, organizationId: ctx.organizationId } }))) throw notFound('Partner');
      return tx.partnerLeadRegistration.findMany({
        where: { AND: [{ partnerId }, await this.scope(tx, ctx), statusWhere(q.status)] },
        include: REGISTRATION_INC,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
    });
  }

  /** The partner whose protection (running or run out) covers this lead's customer, for the badge on the lead page. */
  forLead(ctx: TenantContext, leadId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await tx.lead.findFirst({
        where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
        select: { contactId: true },
      });
      if (!lead) throw notFound('Lead');
      const rows = await tx.partnerLeadRegistration.findMany({
        where: { organizationId: ctx.organizationId, contactId: lead.contactId },
        include: REGISTRATION_INC,
        orderBy: { id: 'desc' },
        take: 20,
      });
      return rows;
    });
  }

  /** Ends the protection early. Commissions already created are not touched. */
  release(ctx: TenantContext, id: string, reason: string): Promise<RegistrationRow> {
    return this.db.tenant(ctx, async (tx) => {
      const scope = await this.scope(tx, ctx);
      const seen = await tx.partnerLeadRegistration.findFirst({ where: { AND: [{ id }, scope] }, select: { id: true } });
      if (!seen) throw notFound('Registration');
      await tx.$queryRaw`SELECT id FROM partner_lead_registrations WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const r = await tx.partnerLeadRegistration.findUniqueOrThrow({ where: { id }, include: REGISTRATION_INC });
      if (effectiveStatus(r) !== 'PROTECTED') throw businessRule('NOT_PROTECTED', 'This registration is not protected any more');
      const after = await tx.partnerLeadRegistration.update({
        where: { id },
        data: { status: 'RELEASED', releasedById: ctx.membershipId, releasedAt: new Date(), releaseReason: reason },
        include: REGISTRATION_INC,
      });
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: r.leadId,
          type: 'PARTNER_PROTECTION_RELEASED',
          actorId: ctx.membershipId,
          body: reason,
          data: { partner: r.partner.firmName },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'partner.protection_released',
        entityType: 'partner_registration',
        entityId: id,
        before: { status: 'PROTECTED', protectedUntil: r.protectedUntil?.toISOString() },
        after: { status: 'RELEASED', reason, partnerId: r.partnerId, leadId: r.leadId },
      });
      return after;
    });
  }

  private async scope(tx: Tx, ctx: TenantContext): Promise<Prisma.PartnerLeadRegistrationWhereInput> {
    const leads = await leadScopeWhere(tx, ctx);
    if (Object.keys(leads).length === 0) return { organizationId: ctx.organizationId };
    return { organizationId: ctx.organizationId, OR: [{ lead: leads }, { registeredById: ctx.membershipId }] };
  }
}

/** Filters by what a registration counts as now, not by what its row last said. */
export function statusWhere(status?: string, now = new Date()): Prisma.PartnerLeadRegistrationWhereInput {
  switch (status) {
    case 'PROTECTED':
      return { status: 'PROTECTED', protectedUntil: { gt: now } };
    case 'EXPIRED':
      return { OR: [{ status: 'EXPIRED' }, { status: 'PROTECTED', protectedUntil: { lte: now } }] };
    case 'DUPLICATE':
    case 'RELEASED':
      return { status };
    default:
      return {};
  }
}
