import { Injectable } from '@nestjs/common';
import { Prisma, type Ticket } from '@reos/db';
import { businessRule, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { slaSettings } from '../sla/sla-clock';
import { membersWith, notifyMany } from '../social/social-common';
import { emitEvent } from '../workflows/events';
import { type IncomingFile, TicketFilesService } from './ticket-files.service';
import { ACTIVE_WHERE, type TicketActor, TicketFlow } from './ticket-flow.service';
import { dueAfter, isActive, resolveClock, startWaiting, stopWaiting } from './ticket-rules';
import type * as D from './tickets.dto';

const person = { select: { id: true, status: true, user: { select: { fullName: true } } } } as const;
export const TICKET_INC = {
  contact: { select: { fullName: true, phone: true, email: true, portal: { select: { status: true } } } },
  booking: {
    select: { id: true, number: true, project: { select: { name: true } }, unit: { select: { unitNumber: true } } },
  },
  assignee: person,
  raisedBy: person,
  resolvedBy: person,
} satisfies Prisma.TicketInclude;
export type TicketRow = Prisma.TicketGetPayload<{ include: typeof TICKET_INC }>;

export const MESSAGE_INC = {
  member: person,
  attachments: { select: { id: true, fileName: true, contentType: true, sizeBytes: true, scanStatus: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.TicketMessageInclude;
export type MessageRow = Prisma.TicketMessageGetPayload<{ include: typeof MESSAGE_INC }>;

/** The newest messages shown on a ticket. */
export const MESSAGES_SHOWN = 500;

/** Support tickets for staff: the queue, the conversation and every change to a ticket (ADR 0040). */
@Injectable()
export class TicketsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly flow: TicketFlow,
    private readonly files: TicketFilesService,
  ) {}

  list(ctx: TenantContext, q: D.TicketQuery): Promise<TicketRow[]> {
    return this.db.tenant(ctx, async (tx) => {
      const number = /^(?:tk-?)?(\d{1,9})$/i.exec(q.q ?? '')?.[1];
      return tx.ticket.findMany({
        where: {
          AND: [
            await this.scope(tx, ctx),
            {
              ...(q.status ? { status: q.status } : {}),
              ...(q.priority ? { priority: q.priority } : {}),
              ...(q.category ? { category: q.category } : {}),
              ...(q.leadId ? { leadId: q.leadId } : {}),
            },
            q.view ? this.view(ctx, q.view) : {},
            q.q
              ? {
                  OR: [
                    ...(number ? [{ number: Number(number) }] : []),
                    { subject: { contains: q.q, mode: 'insensitive' as const } },
                    { contact: { fullName: { contains: q.q, mode: 'insensitive' as const } } },
                  ],
                }
              : {},
          ],
        },
        include: TICKET_INC,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
    });
  }

  summary(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const scope = await this.scope(tx, ctx);
      const count = (v: NonNullable<D.TicketQuery['view']>) => tx.ticket.count({ where: { AND: [scope, this.view(ctx, v)] } });
      return {
        open: await count('open'),
        mine: await count('mine'),
        unassigned: await count('unassigned'),
        overdue: await count('overdue'),
      };
    });
  }

  get(ctx: TenantContext, id: string): Promise<{ ticket: TicketRow; messages: MessageRow[] }> {
    return this.db.tenant(ctx, async (tx) => {
      const ticket = await this.visible(tx, ctx, id);
      const messages = await tx.ticketMessage.findMany({
        where: { organizationId: ctx.organizationId, ticketId: id },
        include: MESSAGE_INC,
        orderBy: { id: 'desc' },
        take: MESSAGES_SHOWN,
      });
      return { ticket, messages: messages.reverse() };
    });
  }

  /** People a ticket can be given to. */
  assignees(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) =>
      tx.membership.findMany({
        where: { organizationId: ctx.organizationId, id: { in: await membersWith(tx, ctx.organizationId, 'ticket:manage') } },
        ...person,
        orderBy: { user: { fullName: 'asc' } },
      }),
    );
  }

  /** Raises a ticket for the customer of a lead the member can see. */
  async raise(ctx: TenantContext, leadId: string, dto: D.CreateTicketDto, incoming?: IncomingFile[]): Promise<TicketRow> {
    const by = this.actor(ctx);
    const check = async (tx: Tx) => {
      const lead = await tx.lead.findFirst({
        where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
        select: { id: true, contactId: true, mergedIntoId: true },
      });
      if (!lead) throw notFound('Lead');
      if (lead.mergedIntoId) throw businessRule('LEAD_MERGED', 'This lead was merged; raise the ticket on the lead it was merged into');
      if (dto.bookingId && !(await tx.booking.count({ where: { id: dto.bookingId, organizationId: ctx.organizationId, leadId } })))
        throw businessRule('UNKNOWN_BOOKING', "The booking is not one of this lead's bookings");
      if (dto.assigneeId) await this.assertHandler(tx, ctx, dto.assigneeId);
      return lead;
    };
    if (incoming?.length) await this.db.tenant(ctx, check);
    const files = await this.files.store(incoming, { actor: ctx, actorType: 'USER', entityType: 'lead', entityId: leadId });
    const { ticket, message } = await this.db.tenant(ctx, async (tx) => {
      const lead = await check(tx);
      return this.flow.create(tx, by, {
        organizationId: ctx.organizationId,
        contactId: lead.contactId,
        leadId,
        bookingId: dto.bookingId ?? null,
        subject: dto.subject,
        message: dto.message,
        category: dto.category,
        priority: dto.priority ?? 'NORMAL',
        assigneeId: dto.assigneeId,
        files,
      });
    });
    await this.flow.emailCustomer(ctx, ticket.id, message.id, `We opened request TK-${ticket.number} for you.`);
    return this.reload(ctx, ticket.id);
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateTicketDto, expectedVersion?: number): Promise<TicketRow> {
    return this.change(ctx, id, expectedVersion, async (tx, t, by) => {
      this.assertNotClosed(t);
      const data: Prisma.TicketUncheckedUpdateInput = {};
      if (dto.subject !== undefined && dto.subject !== t.subject) data.subject = dto.subject;
      if (dto.category !== undefined && dto.category !== t.category) data.category = dto.category;
      if (dto.priority !== undefined && dto.priority !== t.priority) {
        const targets = await this.flow.targetsFor(tx, ctx.organizationId, dto.priority);
        const now = new Date();
        const workday = await slaSettings(tx, ctx.organizationId);
        Object.assign(data, { priority: dto.priority, ...targets });
        if (!t.firstRespondedAt) {
          const due = dueAfter(t.createdAt, targets.firstResponseMinutes, workday);
          Object.assign(data, { firstResponseDueAt: due, responseBreachedAt: due && due <= now ? t.responseBreachedAt : null });
        }
        if (isActive(t.status)) Object.assign(data, resolveClock({ ...t, ...targets }, workday, now));
      }
      const assignee = dto.assigneeId;
      const reassigned = assignee !== undefined && assignee !== t.assigneeId;
      if (reassigned) {
        if (assignee) await this.assertHandler(tx, ctx, assignee);
        data.assigneeId = assignee;
      }
      const changed = (['subject', 'category', 'priority', 'assigneeId'] as const).filter((k) => data[k] !== undefined);
      if (!changed.length) return;
      await tx.ticket.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      await this.flow.record(
        tx,
        by,
        reassigned && changed.length === 1 ? 'ticket.assigned' : 'ticket.updated',
        t,
        Object.fromEntries(changed.map((k) => [k, t[k]])),
        Object.fromEntries(changed.map((k) => [k, data[k]])),
      );
      if (reassigned && assignee && assignee !== ctx.membershipId)
        await notifyMany(tx, ctx.organizationId, [assignee], {
          kind: 'ticket.assigned',
          title: `Support ticket TK-${t.number} is yours`,
          body: dto.subject ?? t.subject,
          link: `/tickets/${id}`,
          entityType: 'ticket',
          entityId: id,
          dedupeKey: `ticket:${id}:assigned:${t.version}`,
        });
    });
  }

  /** A reply the customer sees, or an internal note. A reply is the first response if there was none. */
  async message(ctx: TenantContext, id: string, dto: D.MessageDto, incoming?: IncomingFile[]): Promise<TicketRow> {
    if (dto.internal && dto.waitForCustomer)
      throw businessRule('NOTE_NOT_SENT', 'The customer does not see a note, so there is nothing for them to answer');
    if (incoming?.length) await this.db.tenant(ctx, async (tx) => this.assertNotClosed(await this.visible(tx, ctx, id)));
    const files = await this.files.store(incoming, { actor: ctx, actorType: 'USER', entityType: 'ticket', entityId: id });
    let messageId = '';
    let number = 0;
    const row = await this.change(ctx, id, undefined, async (tx, t, by) => {
      this.assertNotClosed(t);
      if (dto.waitForCustomer && t.status === 'RESOLVED')
        throw businessRule('TICKET_STATUS', 'The ticket is resolved; reopen it to wait for the customer');
      const m = await this.flow.addMessage(tx, by, t, dto.internal ? 'NOTE' : 'REPLY', dto.message, files);
      messageId = m.id;
      number = t.number;
      if (dto.internal) {
        await this.flow.record(tx, by, 'ticket.note_added', t, undefined, { messageId: m.id, files: files.length });
        return;
      }
      const now = new Date();
      const data: Prisma.TicketUncheckedUpdateInput = { firstRespondedAt: t.firstRespondedAt ?? now, needsReply: false };
      if (isActive(t.status)) {
        const workday = await slaSettings(tx, ctx.organizationId);
        Object.assign(data, dto.waitForCustomer ? startWaiting(t, workday, now) : stopWaiting(t, workday, now));
        data.status = dto.waitForCustomer ? 'WAITING_ON_CUSTOMER' : 'IN_PROGRESS';
      }
      await tx.ticket.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      await this.flow.record(
        tx,
        by,
        'ticket.replied',
        t,
        { status: t.status },
        { status: data.status ?? t.status, messageId: m.id, files: files.length },
      );
    });
    if (dto.internal) return row;
    await this.flow.emailCustomer(ctx, id, messageId, `There is a new reply on your request TK-${number}.`);
    return this.reload(ctx, id);
  }

  /** Without a message, for example after a phone call. */
  setStatus(ctx: TenantContext, id: string, status: D.TicketStatusDto['status'], expectedVersion?: number): Promise<TicketRow> {
    return this.change(ctx, id, expectedVersion, async (tx, t, by) => {
      if (!isActive(t.status)) throw businessRule('TICKET_STATUS', 'The ticket is finished; reopen it first');
      if (t.status === status) return;
      if (status === 'WAITING_ON_CUSTOMER' && !t.firstRespondedAt)
        throw businessRule('REPLY_FIRST', 'The customer has had no answer yet; reply before waiting for them');
      const workday = await slaSettings(tx, ctx.organizationId);
      const now = new Date();
      await tx.ticket.update({
        where: { id },
        data: {
          status,
          ...(status === 'WAITING_ON_CUSTOMER' ? startWaiting(t, workday, now) : stopWaiting(t, workday, now)),
          version: { increment: 1 },
        },
      });
      await this.flow.record(tx, by, 'ticket.status_changed', t, { status: t.status }, { status });
    });
  }

  /** Done, with what was done. The customer can say it is not, for a week. */
  async resolve(ctx: TenantContext, id: string, text: string, expectedVersion?: number): Promise<TicketRow> {
    let messageId = '';
    let number = 0;
    await this.change(ctx, id, expectedVersion, async (tx, t, by) => {
      if (!isActive(t.status)) throw businessRule('TICKET_STATUS', 'The ticket is already finished');
      const now = new Date();
      const workday = await slaSettings(tx, ctx.organizationId);
      await tx.ticket.update({
        where: { id },
        data: {
          status: 'RESOLVED',
          // The deadline that applied stays, so it can be seen whether it was met.
          ...stopWaiting(t, workday, now),
          resolvedAt: now,
          resolvedById: ctx.membershipId,
          firstRespondedAt: t.firstRespondedAt ?? now,
          needsReply: false,
          version: { increment: 1 },
        },
      });
      messageId = (await this.flow.addMessage(tx, by, t, 'RESOLUTION', text)).id;
      number = t.number;
      await this.flow.activity(tx, by, t, 'TICKET_RESOLVED');
      await this.flow.record(tx, by, 'ticket.resolved', t, { status: t.status }, { status: 'RESOLVED', messageId });
      await emitEvent(tx, {
        organizationId: ctx.organizationId,
        type: 'ticket.resolved',
        leadId: t.leadId,
        entityType: 'ticket',
        entityId: id,
        data: { category: t.category, priority: t.priority, reopenCount: t.reopenCount },
        actorId: ctx.membershipId,
      });
    });
    await this.flow.emailCustomer(
      ctx,
      id,
      messageId,
      `Your request TK-${number} is resolved. You can rate how we did, or reopen it within 7 days.`,
    );
    return this.reload(ctx, id);
  }

  reopen(ctx: TenantContext, id: string, text: string, expectedVersion?: number): Promise<TicketRow> {
    let messageId = '';
    let number = 0;
    return this.change(ctx, id, expectedVersion, async (tx, t, by) => {
      messageId = (await this.flow.reopen(tx, by, t, text)).message.id;
      number = t.number;
    }).then(async () => {
      await this.flow.emailCustomer(ctx, id, messageId, `We reopened your request TK-${number}.`);
      return this.reload(ctx, id);
    });
  }

  /** Ends a ticket without resolving it: a duplicate, a mistake, or not for us. It cannot be reopened. */
  async close(ctx: TenantContext, id: string, text: string, expectedVersion?: number): Promise<TicketRow> {
    let messageId = '';
    let number = 0;
    await this.change(ctx, id, expectedVersion, async (tx, t, by) => {
      this.assertNotClosed(t);
      const now = new Date();
      await tx.ticket.update({
        where: { id },
        data: { status: 'CLOSED', closedAt: now, waitingSince: null, needsReply: false, version: { increment: 1 } },
      });
      messageId = (await this.flow.addMessage(tx, by, t, 'CLOSURE', text)).id;
      number = t.number;
      await this.flow.activity(tx, by, t, 'TICKET_CLOSED');
      await this.flow.record(tx, by, 'ticket.closed', t, { status: t.status }, { status: 'CLOSED', messageId });
    });
    await this.flow.emailCustomer(ctx, id, messageId, `Your request TK-${number} was closed. The reason is in the portal.`);
    return this.reload(ctx, id);
  }

  /** A file on a ticket the member can see. Every download is audited. */
  async content(ctx: TenantContext, attachmentId: string) {
    const file = await this.db.tenant(ctx, async (tx) => {
      const a = await tx.ticketAttachment.findFirst({
        where: { id: attachmentId, organizationId: ctx.organizationId, ticket: await this.scope(tx, ctx) },
      });
      if (!a) throw notFound('File');
      await this.audit.record(tx, ctx, {
        action: 'ticket.file_downloaded',
        entityType: 'ticket',
        entityId: a.ticketId,
        after: { fileName: a.fileName },
      });
      return a;
    });
    return { file, stream: await this.files.open(file) };
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private actor(ctx: TenantContext): TicketActor {
    return { kind: 'member', memberId: ctx.membershipId, audit: ctx };
  }

  /** Tickets of leads in the member's data scope, and tickets given to them. */
  private async scope(tx: Tx, ctx: TenantContext): Promise<Prisma.TicketWhereInput> {
    const leads = await leadScopeWhere(tx, ctx);
    if (Object.keys(leads).length === 0) return { organizationId: ctx.organizationId };
    return { organizationId: ctx.organizationId, OR: [{ lead: leads }, { assigneeId: ctx.membershipId }] };
  }

  private view(ctx: TenantContext, v: NonNullable<D.TicketQuery['view']>): Prisma.TicketWhereInput {
    const now = new Date();
    switch (v) {
      case 'mine':
        return { ...ACTIVE_WHERE, assigneeId: ctx.membershipId };
      case 'unassigned':
        return { ...ACTIVE_WHERE, OR: [{ assigneeId: null }, { assignee: { status: { not: 'ACTIVE' } } }] };
      case 'overdue':
        return { ...ACTIVE_WHERE, OR: [{ firstRespondedAt: null, firstResponseDueAt: { lte: now } }, { resolveDueAt: { lte: now } }] };
      default:
        return ACTIVE_WHERE;
    }
  }

  private async visible(tx: Tx, ctx: TenantContext, id: string): Promise<TicketRow> {
    const t = await tx.ticket.findFirst({ where: { AND: [{ id }, await this.scope(tx, ctx)] }, include: TICKET_INC });
    if (!t) throw notFound('Ticket');
    return t;
  }

  /** The ticket as it is after a change. The member who just gave it away may no longer be in its scope, and still gets this answer. */
  private reload(ctx: TenantContext, id: string): Promise<TicketRow> {
    return this.db.tenant(ctx, (tx) =>
      tx.ticket.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId }, include: TICKET_INC }),
    );
  }

  private change(
    ctx: TenantContext,
    id: string,
    expectedVersion: number | undefined,
    fn: (tx: Tx, t: Ticket, by: TicketActor) => Promise<void>,
  ): Promise<TicketRow> {
    return this.db.tenant(ctx, async (tx) => {
      const seen = await this.visible(tx, ctx, id);
      const t = await this.flow.lock(tx, ctx.organizationId, id, seen.leadId);
      if (expectedVersion !== undefined && t.version !== expectedVersion) throw staleVersion();
      await fn(tx, t, this.actor(ctx));
      return tx.ticket.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId }, include: TICKET_INC });
    });
  }

  private assertNotClosed(t: { status: Ticket['status'] }) {
    if (t.status === 'CLOSED') throw businessRule('TICKET_CLOSED', 'The ticket is closed');
  }

  private async assertHandler(tx: Tx, ctx: TenantContext, memberId: string) {
    if (!(await this.flow.canHandle(tx, ctx.organizationId, memberId)))
      throw businessRule('CANNOT_HANDLE_TICKETS', 'Choose an active member whose role can handle support tickets');
  }
}
