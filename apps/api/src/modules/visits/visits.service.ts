import { Injectable } from '@nestjs/common';
import { Prisma, type SiteVisitStatus } from '@reos/db';
import { businessRule, notFound, staleVersion } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { missingFields } from '../leads/leads.service';
import { PipelineService } from '../leads/pipeline.service';
import { markResponded } from '../sla/sla-clock';
import { refreshNextFollowUp, setLeadFollowUp } from '../tasks/follow-ups';
import * as D from './visits.dto';
import { emitEvent } from '../workflows/events';

export const VISIT_INCLUDE = {
  lead: { select: { id: true, ownerId: true, contact: { select: { fullName: true, phone: true } } } },
  project: { select: { id: true, name: true } },
  host: { select: { id: true, user: { select: { fullName: true } } } },
} satisfies Prisma.SiteVisitInclude;
export type VisitRow = Prisma.SiteVisitGetPayload<{ include: typeof VISIT_INCLUDE }>;

/** How far ahead a visit may be booked, and how long a calendar query may span. */
const MAX_AHEAD_MS = 365 * 24 * 60 * 60_000;
const MAX_RANGE_MS = 62 * 24 * 60 * 60_000;
/** An outcome (completed or no-show) can be recorded from this long before the visit is due. */
const EARLY_OUTCOME_MS = 2 * 60 * 60_000;
/** A small allowance so a visit booked "now" from a slow form is not refused. */
const PAST_GRACE_MS = 5 * 60_000;

type LeadForVisit = Prisma.LeadGetPayload<{ include: { stage: true; contact: { select: { fullName: true; email: true } } } }>;

/**
 * Site visits (Milestone 4.1). Each scheduled visit has one SITE_VISIT task for its host, due at the
 * visit time, so it shows in the host's tasks and the lead's next follow-up. Scheduling and completing
 * a visit move the lead to the matching pipeline stage when the pipeline allows that move; otherwise
 * the stage is left alone. Every change writes a timeline entry and an audit record in one transaction.
 */
@Injectable()
export class VisitsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly pipeline: PipelineService,
  ) {}

  /** Visits in a time range: the calendar. Visible when the lead is in your data scope, or you host it. */
  list(ctx: TenantContext, q: D.VisitQuery) {
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (!(to > from)) throw businessRule('INVALID_RANGE', '"to" must be after "from"');
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) throw businessRule('RANGE_TOO_LONG', 'Ask for at most 62 days at a time');
    return this.db.tenant(ctx, async (tx) => {
      const and: Prisma.SiteVisitWhereInput[] = [await this.scope(tx, ctx), { scheduledAt: { gte: from, lt: to } }];
      if (q.host) and.push({ hostId: q.host === 'me' ? ctx.membershipId : q.host });
      if (q.status) and.push({ status: q.status });
      if (q.projectId) and.push({ projectId: q.projectId });
      if (q.host && q.host !== 'me' && !/^[0-9a-f-]{36}$/i.test(q.host))
        throw businessRule('INVALID_HOST', 'host must be "me" or a member id');
      const rows = await tx.siteVisit.findMany({
        where: { AND: and },
        include: VISIT_INCLUDE,
        orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  /** A lead's visits, newest first. */
  forLead(ctx: TenantContext, leadId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.visibleLead(tx, ctx, leadId);
      return tx.siteVisit.findMany({
        where: { organizationId: ctx.organizationId, leadId },
        include: VISIT_INCLUDE,
        orderBy: [{ scheduledAt: 'desc' }, { id: 'desc' }],
        take: 100,
      });
    });
  }

  schedule(ctx: TenantContext, leadId: string, dto: D.ScheduleVisitDto): Promise<VisitRow> {
    const at = this.futureTime(dto.scheduledAt);
    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.lockLead(tx, ctx, leadId);
      if (lead.stage.category !== 'OPEN') throw businessRule('LEAD_CLOSED', 'The lead is closed; reopen it before scheduling a visit');
      const project = await tx.project.findFirst({
        where: { id: dto.projectId, organizationId: ctx.organizationId },
        select: { id: true, name: true },
      });
      if (!project) throw businessRule('UNKNOWN_PROJECT', 'The project does not exist');
      const clash = await tx.siteVisit.findFirst({
        where: { organizationId: ctx.organizationId, leadId, projectId: project.id, status: 'SCHEDULED' },
        select: { id: true },
      });
      if (clash) throw businessRule('VISIT_ALREADY_SCHEDULED', `A visit to ${project.name} is already scheduled; reschedule it instead`);
      const hostId = await this.checkHost(tx, ctx, lead, dto.hostId);

      const task = await tx.task.create({
        data: {
          organizationId: ctx.organizationId,
          title: `Site visit: ${lead.contact.fullName} at ${project.name}`,
          description: dto.notes ?? null,
          type: 'SITE_VISIT',
          priority: 'HIGH',
          origin: 'SYSTEM',
          dueAt: at,
          assigneeId: hostId,
          leadId,
          createdById: ctx.membershipId,
        },
        select: { id: true },
      });
      const visit = await tx.siteVisit.create({
        data: {
          organizationId: ctx.organizationId,
          leadId,
          projectId: project.id,
          hostId,
          taskId: task.id,
          scheduledAt: at,
          durationMinutes: dto.durationMinutes ?? 60,
          notes: dto.notes ?? null,
          createdById: ctx.membershipId,
        },
        include: VISIT_INCLUDE,
      });
      // A visit is for a project; a lead without one takes it.
      if (!lead.projectId) await tx.lead.update({ where: { id: leadId }, data: { projectId: project.id, version: { increment: 1 } } });
      await refreshNextFollowUp(tx, ctx, leadId);
      await this.activity(tx, ctx, leadId, 'SITE_VISIT_SCHEDULED', dto.notes ?? null, {
        visitId: visit.id,
        project: project.name,
        scheduledAt: at.toISOString(),
        host: visit.host.user.fullName,
      });
      await this.audit.record(tx, ctx, {
        action: 'site_visit.scheduled',
        entityType: 'site_visit',
        entityId: visit.id,
        after: { leadId, projectId: project.id, hostId, scheduledAt: at.toISOString(), durationMinutes: visit.durationMinutes },
      });
      await this.advanceStage(tx, ctx, leadId, 'site_visit_scheduled', `Site visit scheduled at ${project.name}`);
      return visit;
    });
  }

  reschedule(ctx: TenantContext, id: string, dto: D.RescheduleVisitDto, expectedVersion?: number): Promise<VisitRow> {
    const at = this.futureTime(dto.scheduledAt);
    return this.db.tenant(ctx, async (tx) => {
      const { visit, lead } = await this.lockOpen(tx, ctx, id, expectedVersion);
      const hostId = dto.hostId ? await this.checkHost(tx, ctx, lead, dto.hostId) : visit.hostId;
      const after = await tx.siteVisit.update({
        where: { id },
        data: {
          scheduledAt: at,
          durationMinutes: dto.durationMinutes ?? undefined,
          hostId,
          rescheduleCount: { increment: 1 },
          version: { increment: 1 },
        },
        include: VISIT_INCLUDE,
      });
      if (visit.taskId) {
        await tx.task.update({ where: { id: visit.taskId }, data: { dueAt: at, assigneeId: hostId, version: { increment: 1 } } });
      }
      await refreshNextFollowUp(tx, ctx, visit.leadId);
      await this.activity(tx, ctx, visit.leadId, 'SITE_VISIT_RESCHEDULED', dto.reason, {
        visitId: id,
        project: visit.project.name,
        from: visit.scheduledAt.toISOString(),
        scheduledAt: at.toISOString(),
        host: after.host.user.fullName,
      });
      await this.audit.record(tx, ctx, {
        action: 'site_visit.rescheduled',
        entityType: 'site_visit',
        entityId: id,
        before: { scheduledAt: visit.scheduledAt.toISOString(), hostId: visit.hostId, durationMinutes: visit.durationMinutes },
        after: { scheduledAt: at.toISOString(), hostId, durationMinutes: after.durationMinutes, reason: dto.reason },
      });
      return after;
    });
  }

  /** The customer came: their interest and feedback are recorded, and the lead moves to "Site visit completed". */
  complete(ctx: TenantContext, id: string, dto: D.CompleteVisitDto, expectedVersion?: number): Promise<VisitRow> {
    const followUpAt = dto.followUpAt ? this.futureTime(dto.followUpAt, 'FOLLOW_UP_IN_PAST', 'The follow-up must be in the future') : null;
    return this.db.tenant(ctx, async (tx) => {
      const { visit, lead } = await this.lockOpen(tx, ctx, id, expectedVersion);
      this.assertDue(visit.scheduledAt);
      const now = new Date();
      const after = await tx.siteVisit.update({
        where: { id },
        data: {
          status: 'COMPLETED',
          interest: dto.interest,
          feedback: dto.feedback,
          nextStep: dto.nextStep ?? null,
          closedAt: now,
          closedById: ctx.membershipId,
          version: { increment: 1 },
        },
        include: VISIT_INCLUDE,
      });
      await this.closeTask(tx, ctx, visit.taskId, 'DONE', 'Visit completed');
      await tx.lead.update({ where: { id: visit.leadId }, data: { lastInteractionAt: now, version: { increment: 1 } } });
      // Meeting the customer is a response for the first-response clock.
      await markResponded(tx, ctx.organizationId, visit.leadId, now);
      await this.activity(tx, ctx, visit.leadId, 'SITE_VISIT_COMPLETED', dto.feedback, {
        visitId: id,
        project: visit.project.name,
        interest: dto.interest,
        nextStep: dto.nextStep ?? null,
      });
      await this.audit.record(tx, ctx, {
        action: 'site_visit.completed',
        entityType: 'site_visit',
        entityId: id,
        after: { interest: dto.interest, nextStep: dto.nextStep ?? null, followUpAt: followUpAt?.toISOString() ?? null },
      });
      await emitEvent(tx, {
        organizationId: ctx.organizationId,
        type: 'site_visit.completed',
        leadId: visit.leadId,
        entityType: 'site_visit',
        entityId: id,
        data: { interest: dto.interest, projectId: visit.projectId },
        actorId: ctx.membershipId,
      });
      // F-22: the next step becomes the follow-up task (due tomorrow when no time was given).
      const due = followUpAt ?? (dto.nextStep ? new Date(Date.now() + 86_400_000) : null);
      if (due) {
        await setLeadFollowUp(
          tx,
          ctx,
          visit.leadId,
          due,
          dto.nextStep
            ? `${lead.contact.fullName}: ${dto.nextStep}`.slice(0, 200)
            : `Follow up with ${lead.contact.fullName} after the site visit`,
          lead.ownerId ?? ctx.membershipId,
          true,
        );
      } else {
        await refreshNextFollowUp(tx, ctx, visit.leadId);
      }
      await this.advanceStage(tx, ctx, visit.leadId, 'site_visit_completed', `Site visit at ${visit.project.name} completed`);
      return after;
    });
  }

  /** The customer did not come. The lead stays where it is, so the visit can be booked again. */
  noShow(ctx: TenantContext, id: string, dto: D.NoShowDto, expectedVersion?: number): Promise<VisitRow> {
    const followUpAt = dto.followUpAt ? this.futureTime(dto.followUpAt, 'FOLLOW_UP_IN_PAST', 'The follow-up must be in the future') : null;
    return this.db.tenant(ctx, async (tx) => {
      const { visit, lead } = await this.lockOpen(tx, ctx, id, expectedVersion);
      this.assertDue(visit.scheduledAt);
      const after = await tx.siteVisit.update({
        where: { id },
        data: {
          status: 'NO_SHOW',
          closeReason: dto.note ?? null,
          closedAt: new Date(),
          closedById: ctx.membershipId,
          version: { increment: 1 },
        },
        include: VISIT_INCLUDE,
      });
      await this.closeTask(tx, ctx, visit.taskId, 'DONE', 'Customer did not come');
      await this.activity(tx, ctx, visit.leadId, 'SITE_VISIT_NO_SHOW', dto.note ?? null, { visitId: id, project: visit.project.name });
      await this.audit.record(tx, ctx, {
        action: 'site_visit.no_show',
        entityType: 'site_visit',
        entityId: id,
        after: { note: dto.note ?? null },
      });
      if (followUpAt) {
        await setLeadFollowUp(
          tx,
          ctx,
          visit.leadId,
          followUpAt,
          `Call ${lead.contact.fullName} about the missed site visit`,
          lead.ownerId ?? ctx.membershipId,
        );
      } else {
        await refreshNextFollowUp(tx, ctx, visit.leadId);
      }
      return after;
    });
  }

  cancel(ctx: TenantContext, id: string, dto: D.CancelVisitDto, expectedVersion?: number): Promise<VisitRow> {
    return this.db.tenant(ctx, async (tx) => {
      const { visit } = await this.lockOpen(tx, ctx, id, expectedVersion);
      const after = await tx.siteVisit.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          closeReason: dto.reason,
          closedAt: new Date(),
          closedById: ctx.membershipId,
          version: { increment: 1 },
        },
        include: VISIT_INCLUDE,
      });
      await this.closeTask(tx, ctx, visit.taskId, 'CANCELLED', `Visit cancelled: ${dto.reason}`);
      await refreshNextFollowUp(tx, ctx, visit.leadId);
      await this.activity(tx, ctx, visit.leadId, 'SITE_VISIT_CANCELLED', dto.reason, { visitId: id, project: visit.project.name });
      await this.audit.record(tx, ctx, {
        action: 'site_visit.cancelled',
        entityType: 'site_visit',
        entityId: id,
        after: { reason: dto.reason },
      });
      return after;
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async scope(tx: Tx, ctx: TenantContext): Promise<Prisma.SiteVisitWhereInput> {
    const leads = await leadScopeWhere(tx, ctx);
    // An empty lead filter means every lead; Prisma does not read `lead: {}` inside OR that way, so say it plainly.
    if (Object.keys(leads).length === 0) return { organizationId: ctx.organizationId };
    return { organizationId: ctx.organizationId, OR: [{ lead: leads }, { hostId: ctx.membershipId }] };
  }

  private async visible(tx: Tx, ctx: TenantContext, id: string): Promise<VisitRow> {
    const visit = await tx.siteVisit.findFirst({ where: { AND: [{ id }, await this.scope(tx, ctx)] }, include: VISIT_INCLUDE });
    if (!visit) throw notFound('Site visit');
    return visit;
  }

  private async visibleLead(tx: Tx, ctx: TenantContext, leadId: string) {
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
      include: { stage: true, contact: { select: { fullName: true, email: true } } },
    });
    if (!lead) throw notFound('Lead');
    return lead;
  }

  private async lockLead(tx: Tx, ctx: TenantContext, leadId: string): Promise<LeadForVisit> {
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${leadId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    return this.visibleLead(tx, ctx, leadId);
  }

  /** Locks the visit's lead, then the visit; only a scheduled visit can change. */
  private async lockOpen(tx: Tx, ctx: TenantContext, id: string, expectedVersion?: number) {
    const seen = await this.visible(tx, ctx, id);
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${seen.leadId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM site_visits WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const visit = await this.visible(tx, ctx, id);
    if (expectedVersion !== undefined && visit.version !== expectedVersion) throw staleVersion();
    if (visit.status !== 'SCHEDULED') throw businessRule('VISIT_CLOSED', `The visit is already ${label(visit.status)}`);
    const lead = await tx.lead.findFirstOrThrow({
      where: { id: visit.leadId, organizationId: ctx.organizationId },
      include: { stage: true, contact: { select: { fullName: true, email: true } } },
    });
    return { visit, lead };
  }

  /**
   * The host meets the customer, so they must be able to see the lead: its owner, or the person
   * scheduling (who passed the lead scope check). The same rule as tasks on a lead.
   */
  private async checkHost(tx: Tx, ctx: TenantContext, lead: { ownerId: string | null }, hostId?: string): Promise<string> {
    const id = hostId ?? lead.ownerId ?? ctx.membershipId;
    if (id !== lead.ownerId && id !== ctx.membershipId) {
      throw businessRule('INVALID_HOST', "The host must be the lead's owner or you; reassign the lead to hand it to someone else");
    }
    const member = await tx.membership.findFirst({
      where: { id, organizationId: ctx.organizationId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!member) throw businessRule('INVALID_HOST', 'The host must be an active member');
    return member.id;
  }

  private futureTime(iso: string, code = 'VISIT_IN_PAST', message = 'Choose a time in the future'): Date {
    const at = new Date(iso);
    const now = Date.now();
    if (at.getTime() < now - PAST_GRACE_MS) throw businessRule(code, message);
    if (at.getTime() > now + MAX_AHEAD_MS) throw businessRule('TOO_FAR_AHEAD', 'Choose a time within the next year');
    return at;
  }

  private assertDue(scheduledAt: Date) {
    if (Date.now() < scheduledAt.getTime() - EARLY_OUTCOME_MS) {
      throw businessRule('VISIT_NOT_DUE', 'The visit has not happened yet; reschedule or cancel it instead');
    }
  }

  private async closeTask(tx: Tx, ctx: TenantContext, taskId: string | null, status: 'DONE' | 'CANCELLED', outcome: string) {
    if (!taskId) return;
    await tx.task.updateMany({
      where: { id: taskId, organizationId: ctx.organizationId, status: 'OPEN' },
      data: {
        status,
        outcome,
        completedAt: status === 'DONE' ? new Date() : null,
        completedById: ctx.membershipId,
        version: { increment: 1 },
      },
    });
  }

  private activity(tx: Tx, ctx: TenantContext, leadId: string, type: VisitActivity, body: string | null, data: Prisma.InputJsonObject) {
    return tx.leadActivity.create({ data: { organizationId: ctx.organizationId, leadId, type, actorId: ctx.membershipId, body, data } });
  }

  /**
   * Moves the lead to the stage that matches the visit, when the pipeline allows that move from where
   * the lead is and the stage's required fields are filled. Otherwise the lead stays put: a visit is
   * never refused because of the pipeline.
   */
  private async advanceStage(tx: Tx, ctx: TenantContext, leadId: string, toKey: string, note: string) {
    const lead = await tx.lead.findFirstOrThrow({
      where: { id: leadId, organizationId: ctx.organizationId },
      include: { contact: { select: { email: true } } },
    });
    const stages = await this.pipeline.stages(tx, ctx);
    const from = stages.find((s) => s.id === lead.stageId);
    const to = stages.find((s) => s.key === toKey);
    if (!from || !to || !to.active || from.systemControlled || to.systemControlled || !from.next.includes(to.key)) return;
    if (missingFields(to, lead).length) return;
    await tx.lead.update({ where: { id: leadId }, data: { stageId: to.id, stageChangedAt: new Date(), version: { increment: 1 } } });
    await markResponded(tx, ctx.organizationId, leadId);
    await tx.leadActivity.create({
      data: {
        organizationId: ctx.organizationId,
        leadId,
        type: 'STAGE_CHANGED',
        actorId: ctx.membershipId,
        body: note,
        data: { from: from.key, to: to.key, fromName: from.name, toName: to.name, lostReason: null, bySiteVisit: true },
      },
    });
    await this.audit.record(tx, ctx, {
      action: 'lead.stage_changed',
      entityType: 'lead',
      entityId: leadId,
      before: { stage: from.key },
      after: { stage: to.key, bySiteVisit: true },
    });
    await emitEvent(tx, {
      organizationId: ctx.organizationId,
      type: 'lead.stage_changed',
      leadId,
      entityType: 'lead',
      entityId: leadId,
      data: { from: from.key, to: to.key },
      actorId: ctx.membershipId,
    });
  }
}

type VisitActivity =
  'SITE_VISIT_SCHEDULED' | 'SITE_VISIT_RESCHEDULED' | 'SITE_VISIT_COMPLETED' | 'SITE_VISIT_NO_SHOW' | 'SITE_VISIT_CANCELLED';

function label(s: SiteVisitStatus) {
  return { SCHEDULED: 'scheduled', COMPLETED: 'completed', NO_SHOW: 'marked as a no-show', CANCELLED: 'cancelled' }[s];
}
