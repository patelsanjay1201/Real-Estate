import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { emitEvent } from '../workflows/events';
import { ACTIVE_WHERE, TicketFlow } from './ticket-flow.service';
import { isActive, REOPEN_DAYS, reopenUntil } from './ticket-rules';

/** Tickets one organization has handled in a single run; the rest wait for the next. */
const BATCH = 500;

/** Reports missed deadlines once each, and closes tickets resolved more than a week ago (ADR 0040). */
@Injectable()
export class TicketJobsService {
  private readonly logger = new Logger('TicketJobs');

  constructor(
    private readonly db: PrismaService,
    private readonly flow: TicketFlow,
  ) {}

  async runAll(now = new Date()) {
    const resolvedBefore = new Date(now.getTime() - REOPEN_DAYS * 86_400_000);
    const orgs = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string }[]>`SELECT * FROM organizations_with_ticket_work(${now}, ${resolvedBefore})`,
    );
    const total = { missed: 0, closed: 0 };
    for (const { organization_id: organizationId } of orgs) {
      const ctx = { organizationId, userId: '' };
      const work: Prisma.TicketWhereInput = {
        organizationId,
        OR: [
          { status: 'RESOLVED', resolvedAt: { lte: resolvedBefore } },
          {
            ...ACTIVE_WHERE,
            OR: [
              { firstRespondedAt: null, responseBreachedAt: null, firstResponseDueAt: { lte: now } },
              { resolveBreachedAt: null, resolveDueAt: { lte: now } },
            ],
          },
        ],
      };
      const ids = await this.db.tenant(ctx, (tx) =>
        tx.ticket.findMany({ where: work, select: { id: true, leadId: true }, orderBy: { id: 'asc' }, take: BATCH }),
      );
      for (const t of ids) {
        try {
          const r = await this.one(ctx, t.id, t.leadId, now);
          total.missed += r.missed;
          total.closed += r.closed;
        } catch (e) {
          this.logger.error(`Ticket ${t.id} was skipped: ${(e as Error).message}`);
        }
      }
    }
    return total;
  }

  /** Each ticket in its own transaction, read again under a lock: someone may have just answered it. */
  private one(ctx: { organizationId: string; userId: string }, id: string, leadId: string, now: Date) {
    return this.db.tenant(ctx, async (tx) => {
      const t = await this.flow.lock(tx, ctx.organizationId, id, leadId);
      if (t.status === 'RESOLVED' && t.resolvedAt && reopenUntil(t.resolvedAt) <= now) {
        await tx.ticket.update({ where: { id }, data: { status: 'CLOSED', closedAt: now, version: { increment: 1 } } });
        await this.flow.addMessage(tx, null, t, 'CLOSURE', `Closed automatically ${REOPEN_DAYS} days after it was resolved.`);
        await this.flow.record(tx, null, 'ticket.closed', t, { status: t.status }, { status: 'CLOSED', automatic: true });
        return { missed: 0, closed: 1 };
      }
      if (!isActive(t.status)) return { missed: 0, closed: 0 };
      const missed: { what: 'response' | 'resolution'; due: Date }[] = [];
      if (!t.firstRespondedAt && !t.responseBreachedAt && t.firstResponseDueAt && t.firstResponseDueAt <= now)
        missed.push({ what: 'response', due: t.firstResponseDueAt });
      if (!t.resolveBreachedAt && t.resolveDueAt && t.resolveDueAt <= now) missed.push({ what: 'resolution', due: t.resolveDueAt });
      if (!missed.length) return { missed: 0, closed: 0 };
      await tx.ticket.update({
        where: { id },
        data: {
          ...(missed.some((m) => m.what === 'response') ? { responseBreachedAt: now } : {}),
          ...(missed.some((m) => m.what === 'resolution') ? { resolveBreachedAt: now } : {}),
        },
      });
      for (const { what, due } of missed) {
        await this.flow.record(tx, null, 'ticket.sla_breached', t, undefined, { what, dueAt: due.toISOString() });
        await emitEvent(tx, {
          organizationId: ctx.organizationId,
          type: 'ticket.sla_breached',
          leadId: t.leadId,
          entityType: 'ticket',
          entityId: id,
          data: { what, priority: t.priority, category: t.category, assigneeId: t.assigneeId },
          actorId: null,
        });
        await this.flow.tellHandlers(tx, null, t, {
          what: 'sla_breached',
          title:
            what === 'response'
              ? `Support ticket TK-${t.number} has had no answer in time`
              : `Support ticket TK-${t.number} was not resolved in time`,
          body: t.subject,
          key: `${what}:${due.toISOString()}`,
          alsoManagers: true,
        });
      }
      return { missed: missed.length, closed: 0 };
    });
  }
}
