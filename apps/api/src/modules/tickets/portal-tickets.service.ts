import { Injectable } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { businessRule, conflict, notFound } from '../../common/errors';
import type { PageQuery } from '../../common/pagination';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { CustomerContext } from '../portal/portal.guard';
import { slaSettings } from '../sla/sla-clock';
import { type IncomingFile, TicketFilesService } from './ticket-files.service';
import { ACTIVE_WHERE, type TicketActor, TicketFlow } from './ticket-flow.service';
import { MAX_OPEN_PER_CUSTOMER, reopenUntil, stopWaiting } from './ticket-rules';
import { MESSAGES_SHOWN } from './tickets.service';
import type * as D from './tickets.dto';

/** Only what a customer may see: no assignee, priority, deadlines or staff names. */
const PORTAL_TICKET = {
  id: true,
  number: true,
  subject: true,
  category: true,
  status: true,
  resolvedAt: true,
  closedAt: true,
  rating: true,
  ratingComment: true,
  createdAt: true,
  updatedAt: true,
  booking: { select: { id: true, number: true, project: { select: { name: true } }, unit: { select: { unitNumber: true } } } },
} satisfies Prisma.TicketSelect;
const PORTAL_MESSAGE = {
  id: true,
  author: true,
  kind: true,
  body: true,
  createdAt: true,
  attachments: { select: { id: true, fileName: true, sizeBytes: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.TicketMessageSelect;

/** Support tickets for customers in the portal: their own only, and never an internal note (ADR 0040). */
@Injectable()
export class PortalTicketsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly flow: TicketFlow,
    private readonly files: TicketFilesService,
  ) {}

  list(c: CustomerContext, q: PageQuery) {
    return this.db.tenant(c, (tx) =>
      tx.ticket.findMany({
        where: this.mine(c),
        select: PORTAL_TICKET,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
    );
  }

  get(c: CustomerContext, id: string) {
    return this.db.tenant(c, async (tx) => {
      const ticket = await tx.ticket.findFirst({ where: { AND: [{ id }, this.mine(c)] }, select: PORTAL_TICKET });
      if (!ticket) throw notFound('Request');
      const messages = await tx.ticketMessage.findMany({
        where: { organizationId: c.organizationId, ticketId: id, kind: { not: 'NOTE' } },
        select: PORTAL_MESSAGE,
        orderBy: { id: 'desc' },
        take: MESSAGES_SHOWN,
      });
      return { ticket, messages: messages.reverse() };
    });
  }

  async raise(c: CustomerContext, dto: D.PortalCreateTicketDto, incoming?: IncomingFile[]) {
    const check = async (tx: Tx) => {
      const booking = await tx.booking.findFirst({
        where: {
          organizationId: c.organizationId,
          lead: { contactId: c.contactId },
          status: { in: ['CONFIRMED', 'CANCELLED'] },
          ...(dto.bookingId ? { id: dto.bookingId } : {}),
        },
        // Without a booking chosen, the newest confirmed one decides which staff see the request.
        orderBy: [{ status: 'asc' }, { number: 'desc' }],
        select: { id: true, leadId: true },
      });
      if (!booking) throw businessRule('UNKNOWN_BOOKING', 'Choose one of your bookings');
      const open = await tx.ticket.count({ where: { AND: [this.mine(c), ACTIVE_WHERE] } });
      if (open >= MAX_OPEN_PER_CUSTOMER)
        throw businessRule('TOO_MANY_OPEN', 'You already have many open requests. Add to one of them, or wait until some are resolved.');
      return booking;
    };
    if (incoming?.length) await this.db.tenant(c, check);
    const files = await this.files.store(incoming, {
      actor: c,
      actorType: 'CUSTOMER',
      entityType: 'portal_account',
      entityId: c.accountId,
    });
    const { ticket } = await this.db.tenant(c, async (tx) => {
      const booking = await check(tx);
      return this.flow.create(tx, this.actor(c), {
        organizationId: c.organizationId,
        contactId: c.contactId,
        leadId: booking.leadId,
        bookingId: dto.bookingId ?? null,
        subject: dto.subject,
        message: dto.message,
        category: dto.category,
        priority: 'NORMAL',
        files,
      });
    });
    return this.get(c, ticket.id);
  }

  /** A reply: ends waiting for the customer, and reopens a ticket resolved less than a week ago. */
  async reply(c: CustomerContext, id: string, body: string, incoming?: IncomingFile[]) {
    if (incoming?.length) {
      const { ticket: t } = await this.get(c, id);
      if (t.status === 'CLOSED' || (t.resolvedAt && reopenUntil(t.resolvedAt) <= new Date())) throw this.closed();
    }
    const files = await this.files.store(incoming, { actor: c, actorType: 'CUSTOMER', entityType: 'ticket', entityId: id });
    await this.db.tenant(c, async (tx) => {
      const t = await this.lock(tx, c, id);
      const by = this.actor(c);
      if (t.status === 'CLOSED') throw this.closed();
      if (t.status === 'RESOLVED') {
        await this.flow.reopen(tx, by, t, body, files);
        return;
      }
      const message = await this.flow.addMessage(tx, by, t, 'REPLY', body, files);
      const waited = t.status === 'WAITING_ON_CUSTOMER';
      const after = await tx.ticket.update({
        where: { id },
        data: {
          needsReply: true,
          ...(waited ? { status: 'IN_PROGRESS', ...stopWaiting(t, await slaSettings(tx, c.organizationId), new Date()) } : {}),
          version: { increment: 1 },
        },
      });
      await this.flow.record(
        tx,
        by,
        'ticket.customer_replied',
        t,
        { status: t.status },
        { status: after.status, messageId: message.id, files: files.length },
      );
      await this.flow.tellHandlers(tx, by, after, {
        what: 'customer_replied',
        title: `The customer replied on support ticket TK-${t.number}`,
        body: t.subject,
        key: `message:${message.id}`,
      });
    });
    return this.get(c, id);
  }

  /** How it was handled, once per resolution. */
  async rate(c: CustomerContext, id: string, dto: D.RatingDto) {
    await this.db.tenant(c, async (tx) => {
      const t = await this.lock(tx, c, id);
      if (!t.resolvedAt) throw businessRule('NOT_RESOLVED', 'You can rate a request once it is resolved');
      if (t.rating) throw conflict('ALREADY_RATED', 'You already rated this request');
      await tx.ticket.update({
        where: { id },
        data: { rating: dto.rating, ratingComment: dto.comment || null, ratedAt: new Date(), version: { increment: 1 } },
      });
      await this.flow.record(tx, this.actor(c), 'ticket.rated', t, undefined, { rating: dto.rating });
    });
    return this.get(c, id);
  }

  async content(c: CustomerContext, attachmentId: string) {
    const file = await this.db.tenant(c, async (tx) => {
      const a = await tx.ticketAttachment.findFirst({
        where: { id: attachmentId, organizationId: c.organizationId, ticket: this.mine(c), message: { kind: { not: 'NOTE' } } },
      });
      if (!a) throw notFound('File');
      await this.audit.record(
        tx,
        c,
        { action: 'ticket.file_downloaded', entityType: 'ticket', entityId: a.ticketId, after: { fileName: a.fileName, via: 'portal' } },
        'CUSTOMER',
      );
      return a;
    });
    return { file, stream: await this.files.open(file) };
  }

  private actor(c: CustomerContext): TicketActor {
    return { kind: 'customer', accountId: c.accountId, audit: c };
  }

  private mine(c: CustomerContext): Prisma.TicketWhereInput {
    return { organizationId: c.organizationId, contactId: c.contactId };
  }

  private closed() {
    return businessRule('TICKET_CLOSED', 'This request is closed. Raise a new one if there is more to do.');
  }

  private async lock(tx: Tx, c: CustomerContext, id: string) {
    const seen = await tx.ticket.findFirst({ where: { AND: [{ id }, this.mine(c)] }, select: { leadId: true } });
    if (!seen) throw notFound('Request');
    return this.flow.lock(tx, c.organizationId, id, seen.leadId);
  }
}
