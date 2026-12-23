import { Injectable } from '@nestjs/common';
import { TicketCategory, TicketPriority } from '@reos/db';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { slaSettings } from '../sla/sla-clock';
import { TicketFlow } from './ticket-flow.service';
import { REOPEN_DAYS } from './ticket-rules';
import type * as D from './tickets.dto';

/** Who gets each category, and the deadlines of each priority. Changes apply to new tickets. */
@Injectable()
export class TicketSettingsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly flow: TicketFlow,
  ) {}

  get(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) => this.load(tx, ctx));
  }

  save(ctx: TenantContext, dto: D.TicketSettingsDto) {
    return this.db.tenant(ctx, async (tx) => {
      const organizationId = ctx.organizationId;
      const before = await this.load(tx, ctx);
      for (const { category, assigneeId } of dto.routes) {
        const current = before.routes.find((r) => r.category === category)!;
        if ((assigneeId ?? null) === (current.assignee?.id ?? null)) continue;
        if (assigneeId && !(await this.flow.canHandle(tx, organizationId, assigneeId)))
          throw businessRule('CANNOT_HANDLE_TICKETS', 'Choose active members whose role can handle support tickets');
        await tx.ticketCategoryRoute.upsert({
          where: { organizationId_category: { organizationId, category } },
          create: { organizationId, category, assigneeId: assigneeId ?? null },
          update: { assigneeId: assigneeId ?? null },
        });
      }
      for (const { priority, ...minutes } of dto.targets) {
        const { firstResponseMinutes: first, resolveMinutes: resolve } = minutes;
        if (first && resolve && first > resolve)
          throw businessRule('TARGET_ORDER', 'The first answer cannot be due after the ticket must be resolved');
        await tx.ticketSlaTarget.upsert({
          where: { organizationId_priority: { organizationId, priority } },
          create: { organizationId, priority, ...minutes },
          update: minutes,
        });
      }
      const after = await this.load(tx, ctx);
      const plain = (s: typeof after) => ({
        routes: Object.fromEntries(s.routes.map((r) => [r.category, r.assignee?.id ?? null])),
        targets: Object.fromEntries(s.targets.map((t) => [t.priority, [t.firstResponseMinutes, t.resolveMinutes]])),
      });
      await this.audit.record(tx, ctx, {
        action: 'ticket.settings_changed',
        entityType: 'organization',
        entityId: organizationId,
        before: plain(before),
        after: plain(after),
      });
      return after;
    });
  }

  private async load(tx: Tx, ctx: TenantContext) {
    const rows = await tx.ticketCategoryRoute.findMany({
      where: { organizationId: ctx.organizationId },
      include: { assignee: { select: { id: true, status: true, user: { select: { fullName: true } } } } },
    });
    const { startMinute, endMinute } = await slaSettings(tx, ctx.organizationId);
    const targets: ({ priority: TicketPriority } & Awaited<ReturnType<TicketFlow['targetsFor']>>)[] = [];
    for (const priority of Object.values(TicketPriority).reverse())
      targets.push({ priority, ...(await this.flow.targetsFor(tx, ctx.organizationId, priority)) });
    return {
      routes: Object.values(TicketCategory).map((category) => {
        const a = rows.find((r) => r.category === category)?.assignee;
        return { category, assignee: a ? { id: a.id, fullName: a.user.fullName, active: a.status === 'ACTIVE' } : null };
      }),
      targets,
      workday: { startMinute, endMinute },
      reopenDays: REOPEN_DAYS,
    };
  }
}
