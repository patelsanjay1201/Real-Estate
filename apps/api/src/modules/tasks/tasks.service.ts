import { Injectable } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { businessRule, forbidden, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { dayBounds } from '../../common/zoned-time';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { assignableMemberIds, leadScopeWhere } from '../leads/lead-scope';
import { refreshNextFollowUp } from './follow-ups';
import * as D from './tasks.dto';

export const TASK_INCLUDE = {
  assignee: { select: { id: true, user: { select: { fullName: true } } } },
  lead: { select: { id: true, contact: { select: { fullName: true, phone: true } }, stage: { select: { name: true } } } },
  siteVisit: { select: { id: true } },
} satisfies Prisma.TaskInclude;
export type TaskRow = Prisma.TaskGetPayload<{ include: typeof TASK_INCLUDE }>;

@Injectable()
export class TasksService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext, q: D.TaskQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const and: Prisma.TaskWhereInput[] = [await this.scope(tx, ctx)];
      const assignee = q.assignee ?? 'me';
      if (assignee === 'me') and.push({ assigneeId: ctx.membershipId });
      else if (assignee !== 'all') and.push({ assigneeId: assignee });
      const status = q.status ?? 'open';
      if (status !== 'all') and.push({ status: status === 'open' ? 'OPEN' : status === 'done' ? 'DONE' : 'CANCELLED' });
      if (q.leadId) and.push({ leadId: q.leadId });
      if (q.due && q.due !== 'any') {
        const now = new Date();
        const { end } = dayBounds(await this.timezone(tx, ctx), now);
        and.push(
          q.due === 'overdue' ? { dueAt: { lt: now } } : q.due === 'today' ? { dueAt: { gte: now, lt: end } } : { dueAt: { gte: end } },
        );
      }
      const rows = await tx.task.findMany({
        where: { AND: and },
        include: TASK_INCLUDE,
        orderBy: status === 'open' ? [{ dueAt: 'asc' }, { id: 'asc' }] : [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      const hasMore = rows.length > q.limit;
      const data = hasMore ? rows.slice(0, q.limit) : rows;
      return { data, page: { nextCursor: hasMore ? data[data.length - 1].id : null, hasMore } };
    });
  }

  /** The caller's own open tasks: overdue, due later today, and upcoming, in the organization timezone. */
  summary(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const now = new Date();
      const { end } = dayBounds(await this.timezone(tx, ctx), now);
      const mine = { organizationId: ctx.organizationId, assigneeId: ctx.membershipId, status: 'OPEN' as const };
      const [overdue, today, upcoming] = await Promise.all([
        tx.task.count({ where: { ...mine, dueAt: { lt: now } } }),
        tx.task.count({ where: { ...mine, dueAt: { gte: now, lt: end } } }),
        tx.task.count({ where: { ...mine, dueAt: { gte: end } } }),
      ]);
      return { overdue, today, upcoming };
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  create(ctx: TenantContext, dto: D.CreateTaskDto) {
    return this.db.tenant(ctx, async (tx) => {
      const assigneeId = await this.checkAssignee(tx, ctx, dto.assigneeId);
      if (dto.leadId) {
        const lead = await this.checkLead(tx, ctx, dto.leadId);
        assertCanSeeLead(lead.ownerId, assigneeId, ctx.membershipId);
      }
      const task = await tx.task.create({
        data: {
          organizationId: ctx.organizationId,
          title: dto.title,
          description: dto.description,
          type: dto.type,
          priority: dto.priority,
          dueAt: new Date(dto.dueAt),
          assigneeId,
          leadId: dto.leadId,
          createdById: ctx.membershipId,
        },
      });
      if (task.leadId) await refreshNextFollowUp(tx, ctx, task.leadId);
      await this.audit.record(tx, ctx, { action: 'task.created', entityType: 'task', entityId: task.id, after: { ...dto, assigneeId } });
      return this.reload(tx, task.id);
    });
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateTaskDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lockVisible(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      if (before.status !== 'OPEN') throw businessRule('TASK_CLOSED', 'Only an open task can be changed; reopen it first');
      if (before.siteVisit && (dto.dueAt || dto.assigneeId || dto.type)) throw visitOwned();
      const assigneeId =
        dto.assigneeId && dto.assigneeId !== before.assigneeId ? await this.checkAssignee(tx, ctx, dto.assigneeId) : undefined;
      if (assigneeId && before.leadId) {
        const lead = await tx.lead.findFirstOrThrow({
          where: { id: before.leadId, organizationId: ctx.organizationId },
          select: { ownerId: true },
        });
        assertCanSeeLead(lead.ownerId, assigneeId, ctx.membershipId);
      }
      await tx.task.update({
        where: { id },
        data: {
          title: dto.title,
          description: dto.description,
          type: dto.type,
          priority: dto.priority,
          dueAt: dto.dueAt ? new Date(dto.dueAt) : undefined,
          assigneeId,
          version: { increment: 1 },
        },
      });
      if (before.leadId && dto.dueAt) await refreshNextFollowUp(tx, ctx, before.leadId);
      await this.audit.record(tx, ctx, {
        action: 'task.updated',
        entityType: 'task',
        entityId: id,
        before: { title: before.title, dueAt: before.dueAt, assigneeId: before.assigneeId, priority: before.priority },
        after: dto,
      });
      return this.reload(tx, id);
    });
  }

  /** Marks the task done. A task on a lead also goes on the lead's timeline. */
  complete(ctx: TenantContext, id: string, dto: D.CompleteTaskDto) {
    return this.db.tenant(ctx, async (tx) => {
      const task = await this.lockVisible(tx, ctx, id);
      if (task.siteVisit) throw visitOwned();
      if (task.status !== 'OPEN') throw businessRule('TASK_CLOSED', `The task is already ${task.status.toLowerCase()}`);
      await tx.task.update({
        where: { id },
        data: { status: 'DONE', completedAt: new Date(), completedById: ctx.membershipId, outcome: dto.outcome, version: { increment: 1 } },
      });
      if (task.leadId) {
        await tx.leadActivity.create({
          data: {
            organizationId: ctx.organizationId,
            leadId: task.leadId,
            type: 'TASK_COMPLETED',
            actorId: ctx.membershipId,
            body: dto.outcome ?? null,
            data: { taskId: id, title: task.title, taskType: task.type },
          },
        });
        await refreshNextFollowUp(tx, ctx, task.leadId);
      }
      await this.audit.record(tx, ctx, { action: 'task.completed', entityType: 'task', entityId: id, after: { outcome: dto.outcome } });
      return this.reload(tx, id);
    });
  }

  cancel(ctx: TenantContext, id: string, dto: D.CancelTaskDto) {
    return this.db.tenant(ctx, async (tx) => {
      const task = await this.lockVisible(tx, ctx, id);
      if (task.siteVisit) throw visitOwned();
      if (task.status !== 'OPEN') throw businessRule('TASK_CLOSED', `The task is already ${task.status.toLowerCase()}`);
      await tx.task.update({
        where: { id },
        data: { status: 'CANCELLED', outcome: dto.reason, completedById: ctx.membershipId, version: { increment: 1 } },
      });
      if (task.leadId) await refreshNextFollowUp(tx, ctx, task.leadId);
      await this.audit.record(tx, ctx, { action: 'task.cancelled', entityType: 'task', entityId: id, after: { reason: dto.reason } });
      return this.reload(tx, id);
    });
  }

  reopen(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const task = await this.lockVisible(tx, ctx, id);
      if (task.siteVisit) throw visitOwned();
      if (task.status === 'OPEN') throw businessRule('TASK_OPEN', 'The task is already open');
      if (task.leadId) {
        const lead = await tx.lead.findFirstOrThrow({
          where: { id: task.leadId, organizationId: ctx.organizationId },
          include: { stage: true },
        });
        if (lead.stage.category !== 'OPEN') throw businessRule('LEAD_CLOSED', 'The lead is closed; reopen the lead first');
        // Automatic follow-ups keep one open task of each kind per lead.
        if (task.origin === 'SYSTEM' && (task.type === 'FOLLOW_UP' || task.type === 'WHATSAPP' || task.type === 'CALL')) {
          const other = await tx.task.findFirst({
            where: { organizationId: ctx.organizationId, leadId: task.leadId, status: 'OPEN', origin: 'SYSTEM', type: task.type },
          });
          if (other) throw businessRule('FOLLOW_UP_EXISTS', 'The lead already has an open follow-up; change its date instead');
        }
      }
      await tx.task.update({
        where: { id },
        data: { status: 'OPEN', completedAt: null, completedById: null, outcome: null, version: { increment: 1 } },
      });
      if (task.leadId) await refreshNextFollowUp(tx, ctx, task.leadId);
      await this.audit.record(tx, ctx, { action: 'task.reopened', entityType: 'task', entityId: id, before: { status: task.status } });
      return this.reload(tx, id);
    });
  }

  /** Members the caller may give tasks to: themselves, or anyone in scope with task:assign. */
  assignees(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const allowed = ctx.permissions.has('task:assign') ? await assignableMemberIds(tx, ctx) : [ctx.membershipId];
      return tx.membership.findMany({
        where: {
          organizationId: ctx.organizationId,
          status: 'ACTIVE',
          ...(allowed === 'any' ? {} : { id: { in: allowed } }),
          roles: { some: { role: { permissions: { some: { permissionKey: 'task:read' } } } } },
        },
        select: { id: true, user: { select: { fullName: true } } },
        orderBy: { user: { fullName: 'asc' } },
      });
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** Tasks the caller may see: their own, ones they created, and ones of people within their data scope. */
  private async scope(tx: Tx, ctx: TenantContext): Promise<Prisma.TaskWhereInput> {
    const people = await assignableMemberIds(tx, ctx);
    const base = { organizationId: ctx.organizationId };
    return people === 'any' ? base : { ...base, OR: [{ assigneeId: { in: people } }, { createdById: ctx.membershipId }] };
  }

  private async visible(tx: Tx, ctx: TenantContext, id: string): Promise<TaskRow> {
    const task = await tx.task.findFirst({ where: { AND: [{ id }, await this.scope(tx, ctx)] }, include: TASK_INCLUDE });
    if (!task) throw notFound('Task');
    return task;
  }

  private async lockVisible(tx: Tx, ctx: TenantContext, id: string): Promise<TaskRow> {
    await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    return this.visible(tx, ctx, id);
  }

  private reload(tx: Tx, id: string) {
    return tx.task.findUniqueOrThrow({ where: { id }, include: TASK_INCLUDE });
  }

  private async timezone(tx: Tx, ctx: TenantContext): Promise<string> {
    const org = await tx.organization.findFirstOrThrow({ where: { id: ctx.organizationId }, select: { timezone: true } });
    return org.timezone;
  }

  private async checkLead(tx: Tx, ctx: TenantContext, leadId: string) {
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
      include: { stage: true },
    });
    if (!lead) throw businessRule('UNKNOWN_LEAD', 'The lead does not exist or is outside your scope');
    if (lead.stage.category !== 'OPEN') throw businessRule('LEAD_CLOSED', 'The lead is closed; reopen it before adding tasks');
    return lead;
  }

  /** Yourself, or (with task:assign) an active member within your scope who can see tasks. */
  private async checkAssignee(tx: Tx, ctx: TenantContext, assigneeId?: string): Promise<string> {
    if (!assigneeId || assigneeId === ctx.membershipId) return ctx.membershipId;
    if (!ctx.permissions.has('task:assign')) throw forbidden('You can only give tasks to yourself');
    const allowed = await assignableMemberIds(tx, ctx);
    const m = await tx.membership.findFirst({
      where: {
        id: assigneeId,
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        roles: { some: { role: { permissions: { some: { permissionKey: 'task:read' } } } } },
      },
      select: { id: true },
    });
    if (!m || (allowed !== 'any' && !allowed.includes(m.id))) {
      throw businessRule('INVALID_ASSIGNEE', 'Tasks can only be given to active members within your scope');
    }
    return m.id;
  }
}

/**
 * A task on a lead shows the customer's name and phone, so it may go only to someone who can already see
 * the lead: its owner, or the person creating the task (who passed the lead scope check). To hand lead work
 * to someone else, reassign the lead; its open tasks follow.
 */
function assertCanSeeLead(leadOwnerId: string | null, assigneeId: string, callerId: string) {
  if (assigneeId !== callerId && assigneeId !== leadOwnerId) {
    throw businessRule(
      'ASSIGNEE_NOT_LEAD_OWNER',
      'A task on a lead can go only to the lead owner or to yourself. Reassign the lead to hand it over.',
    );
  }
}

/** A site visit's task follows the visit: its outcome, time and host change on the visit. */
const visitOwned = () =>
  businessRule(
    'TASK_BELONGS_TO_VISIT',
    "This task belongs to a site visit; record the outcome, reschedule or cancel the visit on the lead's page",
  );
