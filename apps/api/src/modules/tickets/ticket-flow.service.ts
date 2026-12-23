import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type PermissionKey, Prisma, type Ticket, type TicketCategory, type TicketMessageKind, type TicketPriority } from '@reos/db';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { Mailer } from '../../infrastructure/mail/mailer';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { widestScope } from '../access/scope';
import { type AuditActor, AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { slaSettings } from '../sla/sla-clock';
import { membersWith, notifyMany } from '../social/social-common';
import { emitEvent } from '../workflows/events';
import type { StoredFile } from './ticket-files.service';
import { ACTIVE_STATUSES, DEFAULT_TARGETS, dueAfter, reopenUntil, resolveClock, type Targets } from './ticket-rules';

/** Who is acting: a member, or a customer in the portal. */
export type TicketActor =
  { kind: 'member'; memberId: string; audit: AuditActor } | { kind: 'customer'; accountId: string; audit: AuditActor };

export interface NewTicket {
  organizationId: string;
  contactId: string;
  leadId: string;
  bookingId: string | null;
  subject: string;
  message: string;
  category: TicketCategory;
  priority: TicketPriority;
  /** Chosen by the member raising it; otherwise the category decides. */
  assigneeId?: string;
  files: StoredFile[];
}

const actorType = (a: TicketActor) => (a.kind === 'member' ? 'USER' : 'CUSTOMER');

/** What staff and customers both do to a ticket, always inside the caller's transaction (ADR 0040). */
@Injectable()
export class TicketFlow {
  private readonly logger = new Logger('Tickets');
  private readonly webOrigin: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
    config: ConfigService,
  ) {
    this.webOrigin = config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000';
  }

  async create(tx: Tx, by: TicketActor, n: NewTicket) {
    const org = n.organizationId;
    // One number at a time per organization, without holding up anything else.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ticket-number:${org}`}, 0))`;
    const last = await tx.ticket.aggregate({ where: { organizationId: org }, _max: { number: true } });
    const assigneeId = n.assigneeId ?? (await this.routeFor(tx, org, n.category));
    const targets = await this.targetsFor(tx, org, n.priority);
    const workday = await slaSettings(tx, org);
    const now = new Date();
    const byCustomer = by.kind === 'customer';
    const ticket = await tx.ticket.create({
      data: {
        organizationId: org,
        number: (last._max.number ?? 0) + 1,
        contactId: n.contactId,
        leadId: n.leadId,
        bookingId: n.bookingId,
        subject: n.subject,
        category: n.category,
        priority: n.priority,
        assigneeId,
        raisedById: by.kind === 'member' ? by.memberId : null,
        raisedByAccountId: byCustomer ? by.accountId : null,
        needsReply: byCustomer,
        ...targets,
        // Staff who raise a ticket for a customer are already in touch with them, so only the resolution clock runs.
        firstResponseDueAt: byCustomer ? dueAfter(now, targets.firstResponseMinutes, workday) : null,
        firstRespondedAt: byCustomer ? null : now,
        resolveFrom: now,
        resolveDueAt: dueAfter(now, targets.resolveMinutes, workday),
        createdAt: now,
      },
    });
    const message = await this.addMessage(tx, by, ticket, 'REPLY', n.message, n.files);
    await this.activity(tx, by, ticket, 'TICKET_RAISED', { byCustomer });
    await this.record(tx, by, 'ticket.created', ticket, undefined, {
      number: ticket.number,
      category: n.category,
      priority: n.priority,
      leadId: n.leadId,
      bookingId: n.bookingId,
      assigneeId,
      files: n.files.length,
    });
    await emitEvent(tx, {
      organizationId: org,
      type: 'ticket.created',
      leadId: n.leadId,
      entityType: 'ticket',
      entityId: ticket.id,
      data: { category: n.category, priority: n.priority, assigneeId, byCustomer },
      actorId: by.kind === 'member' ? by.memberId : null,
    });
    await this.tellHandlers(tx, by, ticket, {
      what: 'created',
      title: `New support ticket TK-${ticket.number}: ${ticket.subject}`,
      body: assigneeId ? 'It is assigned to you.' : 'Nobody is assigned to it yet.',
      key: 'created',
    });
    return { ticket, message };
  }

  async addMessage(tx: Tx, by: TicketActor | null, t: Ticket, kind: TicketMessageKind, body: string, files: StoredFile[] = []) {
    const message = await tx.ticketMessage.create({
      data: {
        organizationId: t.organizationId,
        ticketId: t.id,
        author: !by ? 'SYSTEM' : by.kind === 'member' ? 'STAFF' : 'CUSTOMER',
        kind,
        memberId: by?.kind === 'member' ? by.memberId : null,
        accountId: by?.kind === 'customer' ? by.accountId : null,
        body,
      },
    });
    if (files.length)
      await tx.ticketAttachment.createMany({
        data: files.map((f) => ({ organizationId: t.organizationId, ticketId: t.id, messageId: message.id, ...f })),
      });
    return message;
  }

  /** Opens a resolved ticket again within the reopening time; the resolution clock starts over. */
  async reopen(tx: Tx, by: TicketActor, t: Ticket, body: string, files: StoredFile[] = []) {
    const now = new Date();
    if (t.status === 'CLOSED' || (t.resolvedAt && reopenUntil(t.resolvedAt) <= now))
      throw businessRule('TICKET_CLOSED', 'This request is closed. Raise a new one if there is more to do.');
    if (t.status !== 'RESOLVED') throw businessRule('TICKET_STATUS', 'Only a resolved ticket can be reopened');
    const workday = await slaSettings(tx, t.organizationId);
    const clock = { resolveMinutes: t.resolveMinutes, resolveFrom: now, pausedMinutes: 0, waitingSince: null, resolveBreachedAt: null };
    const after = await tx.ticket.update({
      where: { id: t.id },
      data: {
        status: 'IN_PROGRESS',
        needsReply: by.kind === 'customer',
        resolvedAt: null,
        resolvedById: null,
        rating: null,
        ratingComment: null,
        ratedAt: null,
        reopenCount: { increment: 1 },
        ...clock,
        ...resolveClock(clock, workday, now),
        version: { increment: 1 },
      },
    });
    const message = await this.addMessage(tx, by, t, 'REOPEN', body, files);
    await this.activity(tx, by, t, 'TICKET_REOPENED');
    await this.record(tx, by, 'ticket.reopened', t, { status: t.status, rating: t.rating }, { status: after.status });
    await this.tellHandlers(tx, by, after, {
      what: 'reopened',
      title: `Support ticket TK-${t.number} was reopened`,
      body: t.subject,
      key: `reopened:${after.reopenCount}`,
    });
    return { ticket: after, message };
  }

  // ─── Who ───────────────────────────────────────────────────────────────────

  /** The category's person, if they can still take tickets; otherwise nobody. */
  private async routeFor(tx: Tx, organizationId: string, category: TicketCategory): Promise<string | null> {
    const r = await tx.ticketCategoryRoute.findFirst({ where: { organizationId, category }, select: { assigneeId: true } });
    return r?.assigneeId && (await this.canHandle(tx, organizationId, r.assigneeId)) ? r.assigneeId : null;
  }

  /** Active, and holding ticket:manage. */
  async canHandle(tx: Tx, organizationId: string, memberId: string) {
    return (await membersWith(tx, organizationId, 'ticket:manage')).includes(memberId);
  }

  /** Active members holding a permission whose data scope covers the lead, so nobody is told about a ticket they cannot open. */
  private async whoCanSee(tx: Tx, organizationId: string, leadId: string, permission: PermissionKey): Promise<string[]> {
    const members = await tx.membership.findMany({
      where: { organizationId, id: { in: await membersWith(tx, organizationId, permission) } },
      select: { id: true, userId: true, roles: { select: { role: { select: { scope: true } } } } },
    });
    const seen: string[] = [];
    for (const m of members) {
      const ctx: TenantContext = {
        organizationId,
        membershipId: m.id,
        userId: m.userId,
        permissions: new Set(),
        scope: widestScope(m.roles.map((r) => r.role.scope)),
      };
      const visible = await tx.lead.count({ where: { AND: [{ id: leadId, organizationId }, await leadScopeWhere(tx, ctx)] } });
      if (visible) seen.push(m.id);
    }
    return seen;
  }

  /** Tells the assignee, or everyone who could take the ticket when nobody has it. Never the person who acted. */
  async tellHandlers(
    tx: Tx,
    by: TicketActor | null,
    t: Pick<Ticket, 'id' | 'organizationId' | 'leadId' | 'assigneeId'>,
    n: { what: string; title: string; body: string; key: string; alsoManagers?: boolean },
  ) {
    const org = t.organizationId;
    const to =
      t.assigneeId && (await this.canHandle(tx, org, t.assigneeId))
        ? [t.assigneeId]
        : await this.whoCanSee(tx, org, t.leadId, 'ticket:manage');
    if (n.alsoManagers) to.push(...(await this.whoCanSee(tx, org, t.leadId, 'ticket:configure')));
    await notifyMany(
      tx,
      org,
      to.filter((m) => !(by?.kind === 'member' && by.memberId === m)),
      {
        kind: `ticket.${n.what}`,
        title: n.title,
        body: n.body,
        link: `/tickets/${t.id}`,
        entityType: 'ticket',
        entityId: t.id,
        dedupeKey: `ticket:${t.id}:${n.key}`,
      },
    );
  }

  // ─── Records ───────────────────────────────────────────────────────────────

  async targetsFor(tx: Tx, organizationId: string, priority: TicketPriority): Promise<Targets> {
    const t = await tx.ticketSlaTarget.findFirst({ where: { organizationId, priority } });
    return t ? { firstResponseMinutes: t.firstResponseMinutes, resolveMinutes: t.resolveMinutes } : DEFAULT_TARGETS[priority];
  }

  /** On the lead's timeline: numbers and subjects only, not what was written. */
  async activity(
    tx: Tx,
    by: TicketActor | null,
    t: Ticket,
    type: 'TICKET_RAISED' | 'TICKET_RESOLVED' | 'TICKET_REOPENED' | 'TICKET_CLOSED',
    data: Record<string, string | boolean> = {},
  ) {
    await tx.leadActivity.create({
      data: {
        organizationId: t.organizationId,
        leadId: t.leadId,
        type,
        actorId: by?.kind === 'member' ? by.memberId : null,
        data: { ticketId: t.id, number: `TK-${t.number}`, subject: t.subject, ...data },
      },
    });
  }

  record(tx: Tx, by: TicketActor | null, action: string, t: Pick<Ticket, 'id' | 'organizationId'>, before?: unknown, after?: unknown) {
    return this.audit.record(
      tx,
      by?.audit ?? { organizationId: t.organizationId },
      { action, entityType: 'ticket', entityId: t.id, before, after },
      by ? actorType(by) : 'SYSTEM',
    );
  }

  /**
   * Locks a ticket for a change. The lead comes first, as in every change that writes to its timeline, so a
   * merge of the lead at the same moment waits instead of deadlocking.
   */
  async lock(tx: Tx, organizationId: string, id: string, leadId: string): Promise<Ticket> {
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${leadId}::uuid AND organization_id = ${organizationId}::uuid FOR KEY SHARE`;
    await tx.$queryRaw`SELECT id FROM tickets WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
    return tx.ticket.findUniqueOrThrow({ where: { id } });
  }

  // ─── Telling the customer ──────────────────────────────────────────────────

  /**
   * Emails the customer that there is something new, after the change is saved. Only customers with portal
   * access are emailed, because that is where they read it; the email never repeats what was written.
   * The message records whether the email went out, so staff see when they must call instead.
   */
  async emailCustomer(
    ctx: { organizationId: string; userId: string },
    ticketId: string,
    messageId: string,
    news: string,
  ): Promise<boolean> {
    try {
      const to = await this.db.tenant(ctx, async (tx) => {
        const t = await tx.ticket.findFirstOrThrow({
          where: { id: ticketId, organizationId: ctx.organizationId },
          select: { number: true, contact: { select: { fullName: true, portal: { select: { email: true, status: true } } } } },
        });
        const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true, slug: true } });
        return t.contact.portal?.status === 'ACTIVE'
          ? { email: t.contact.portal.email, name: t.contact.fullName, number: t.number, org }
          : null;
      });
      if (!to) return false;
      const sent = await this.mailer.send({
        to: to.email,
        subject: `Your request TK-${to.number} with ${to.org.name}`,
        text: `Hello ${to.name},\n\n${news}\nSign in to read it and reply: ${this.webOrigin}/portal/login?org=${encodeURIComponent(to.org.slug)}`,
      });
      if (!sent.delivered) return false;
      await this.db.tenant(ctx, (tx) =>
        tx.ticketMessage.updateMany({
          where: { id: messageId, organizationId: ctx.organizationId },
          data: { customerNotifiedAt: new Date() },
        }),
      );
      return true;
    } catch (e) {
      this.logger.error(`Email about ticket ${ticketId} failed: ${(e as Error).message}`);
      return false;
    }
  }
}

export const ACTIVE_WHERE: Prisma.TicketWhereInput = { status: { in: ACTIVE_STATUSES } };
