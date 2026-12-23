import { Injectable } from '@nestjs/common';
import type { Prisma } from '@reos/db';
import { businessRule, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { markResponded } from '../sla/sla-clock';
import { refreshNextFollowUp } from '../tasks/follow-ups';
import { movePartnerRegistrations } from '../partners/partner-lifecycle';
import { moveTickets } from '../tickets/ticket-lifecycle';
import { emitEvent } from '../workflows/events';
import { LEAD_INCLUDE, type LeadRow } from './lead-include';
import { leadScopeWhere } from './lead-scope';

export type DuplicateReason = 'SAME_EMAIL' | 'SAME_PHONE' | 'SAME_NAME';

export interface DuplicateCandidate {
  lead: LeadRow;
  reasons: DuplicateReason[];
}

/** Lower-case, single-spaced name for comparison. */
const normName = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Finding and merging leads that belong to the same person under two contacts (a second phone number,
 * or a typo). Phone numbers already identify a person at entry, so these are the cases that slip past.
 * A merge keeps everything: the merged lead is closed and kept, its source and campaign stay on it, and
 * its timeline shows on the surviving lead (ADR 0010).
 */
@Injectable()
export class LeadMergeService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Open leads within the caller's scope that look like the same person as this lead. */
  duplicates(ctx: TenantContext, id: string): Promise<DuplicateCandidate[]> {
    return this.db.tenant(ctx, async (tx) => {
      const scope = await leadScopeWhere(tx, ctx);
      const lead = await this.visible(tx, ctx, scope, id);
      if (lead.stage.category !== 'OPEN' || lead.mergedIntoId) return [];
      const c = lead.contact;
      const phones = [c.phone, c.altPhone].filter((p): p is string => !!p);
      const or: Prisma.ContactWhereInput[] = [{ phone: { in: phones } }, { altPhone: { in: phones } }];
      if (c.email) or.push({ email: c.email.toLowerCase() });
      // A same-name match only counts with a second signal: same project or same city.
      const nameOr: Prisma.LeadWhereInput[] = [];
      const firstWord = normName(c.fullName)
        .split(' ')
        .find((w) => w.length >= 2);
      if (lead.projectId) nameOr.push({ projectId: lead.projectId });
      if (c.city) nameOr.push({ contact: { city: { equals: c.city, mode: 'insensitive' } } });
      const candidates = await tx.lead.findMany({
        where: {
          AND: [
            scope,
            {
              organizationId: ctx.organizationId,
              id: { not: lead.id },
              contactId: { not: c.id },
              mergedIntoId: null,
              stage: { category: 'OPEN' },
              contact: { mergedIntoId: null },
              OR: [
                { contact: { OR: or } },
                // Names are compared loosely below; here any lead whose name shares the first word is a candidate.
                ...(nameOr.length && firstWord
                  ? [{ contact: { fullName: { contains: firstWord, mode: 'insensitive' as const } }, OR: nameOr }]
                  : []),
              ],
            },
          ],
        },
        include: LEAD_INCLUDE,
        orderBy: { createdAt: 'asc' },
        take: 50,
      });
      return candidates
        .map((d) => {
          const reasons: DuplicateReason[] = [];
          if (c.email && d.contact.email?.toLowerCase() === c.email.toLowerCase()) reasons.push('SAME_EMAIL');
          if (phones.includes(d.contact.phone) || (d.contact.altPhone && phones.includes(d.contact.altPhone))) reasons.push('SAME_PHONE');
          if (normName(d.contact.fullName) === normName(c.fullName)) reasons.push('SAME_NAME');
          return { lead: d, reasons };
        })
        .filter((d) => d.reasons.length > 0);
    });
  }

  /**
   * Merges `otherId` into `survivorId`. Both must be open, visible to the caller and for the same
   * project (or one without a project). The survivor keeps its own source and stage and fills in what
   * it lacks; the other lead is cancelled and points at the survivor. The owner is `ownerId` when given
   * (one of the two leads' owners), otherwise the owner of the lead that came in first (F-08).
   */
  merge(ctx: TenantContext, survivorId: string, otherId: string, expectedVersion?: number, ownerId?: string): Promise<LeadRow> {
    return this.db.tenant(ctx, async (tx) => {
      if (survivorId === otherId) throw businessRule('SAME_LEAD', 'Choose a different lead to merge');
      // Lock both rows in a fixed order so two opposite merges cannot deadlock.
      for (const id of [survivorId, otherId].sort()) {
        await tx.$queryRaw`SELECT id FROM leads WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      }
      const scope = await leadScopeWhere(tx, ctx);
      const keep = await this.visible(tx, ctx, scope, survivorId);
      const other = await this.visible(tx, ctx, scope, otherId);
      if (expectedVersion !== undefined && keep.version !== expectedVersion) throw staleVersion();
      for (const l of [keep, other]) {
        if (l.mergedIntoId) throw businessRule('LEAD_ALREADY_MERGED', `${l.contact.fullName}'s lead was already merged into another lead`);
        if (l.stage.category !== 'OPEN')
          throw businessRule('LEAD_CLOSED', `${l.contact.fullName}'s lead is ${l.stage.name.toLowerCase()}; only open leads can be merged`);
      }
      if (keep.projectId && other.projectId && keep.projectId !== other.projectId) {
        throw businessRule(
          'DIFFERENT_PROJECTS',
          'These leads are for different projects, so they are separate interests and stay as two leads',
        );
      }

      // A lead with a booking stays the record of that booking: merge the other lead into it instead.
      const booked = await tx.booking.count({
        where: { organizationId: ctx.organizationId, leadId: other.id, status: { in: ['PENDING_APPROVAL', 'CONFIRMED'] } },
      });
      if (booked) {
        throw businessRule('LEAD_HAS_BOOKING', `${other.contact.fullName}'s lead has a booking; merge the other lead into it instead`);
      }

      const newOwner = await this.pickOwner(tx, ctx, keep, other, ownerId);

      const cancelled = await tx.pipelineStage.findFirst({ where: { organizationId: ctx.organizationId, key: 'cancelled' } });
      if (!cancelled) throw businessRule('NO_CANCELLED_STAGE', 'The pipeline has no Cancelled stage to close the merged lead');
      const now = new Date();

      // The survivor fills in only what it lacks; its own values always win.
      const takeProject = !keep.projectId && !!other.projectId;
      const requirements =
        keep.requirements && other.requirements && keep.requirements !== other.requirements
          ? `${keep.requirements}\n\nFrom the merged lead: ${other.requirements}`
          : (keep.requirements ?? other.requirements);
      await tx.lead.update({
        where: { id: keep.id },
        data: {
          projectId: takeProject ? other.projectId : undefined,
          preferredUnitTypeId:
            keep.preferredUnitTypeId ?? (takeProject || keep.projectId === other.projectId ? other.preferredUnitTypeId : null),
          budgetMinMinor: keep.budgetMinMinor ?? other.budgetMinMinor,
          budgetMaxMinor: keep.budgetMaxMinor ?? other.budgetMaxMinor,
          bedrooms: keep.bedrooms ?? other.bedrooms,
          requirements,
          score: keep.score ?? other.score,
          scoreOrigin: keep.score === null ? other.scoreOrigin : undefined,
          ownerId: newOwner,
          lastInteractionAt:
            [keep.lastInteractionAt, other.lastInteractionAt].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ??
            null,
          version: { increment: 1 },
        },
      });
      // If someone already called the person on the other lead, the survivor counts as answered.
      if (other.respondedAt) await markResponded(tx, ctx.organizationId, keep.id, other.respondedAt);

      await tx.lead.update({
        where: { id: other.id },
        data: {
          stageId: cancelled.id,
          stageChangedAt: now,
          closedAt: now,
          lostReason: `Merged into the lead for ${keep.contact.fullName}`,
          mergedIntoId: keep.id,
          slaNextAt: null,
          version: { increment: 1 },
        },
      });
      // Anything merged into the other lead earlier now points at the survivor too.
      await tx.lead.updateMany({ where: { organizationId: ctx.organizationId, mergedIntoId: other.id }, data: { mergedIntoId: keep.id } });

      // A lead has at most one automatic follow-up. When both have one, the survivor's stays, at the earlier time.
      const autoFollowUp = (leadId: string) =>
        tx.task.findFirst({
          where: { organizationId: ctx.organizationId, leadId, status: 'OPEN', origin: 'SYSTEM', type: 'FOLLOW_UP' },
          select: { id: true, dueAt: true },
        });
      const [mine, theirs] = [await autoFollowUp(keep.id), await autoFollowUp(other.id)];
      if (mine && theirs) {
        await tx.task.update({
          where: { id: theirs.id },
          data: {
            status: 'CANCELLED',
            outcome: 'Leads merged; the other lead has a follow-up',
            completedById: ctx.membershipId,
            version: { increment: 1 },
          },
        });
        if (theirs.dueAt < mine.dueAt)
          await tx.task.update({ where: { id: mine.id }, data: { dueAt: theirs.dueAt, version: { increment: 1 } } });
      }

      // Open tasks follow the person; the other owner's tasks go to the survivor's owner.
      const tasks = await tx.task.findMany({
        where: { organizationId: ctx.organizationId, leadId: other.id, status: 'OPEN' },
        select: { id: true, assigneeId: true },
      });
      for (const task of tasks) {
        await tx.task.update({
          where: { id: task.id },
          data: {
            leadId: keep.id,
            assigneeId: task.assigneeId === other.ownerId && newOwner ? newOwner : undefined,
            version: { increment: 1 },
          },
        });
      }
      // When the survivor changes hands, its own open tasks for the old owner go to the new one.
      const ownerChanged = !!newOwner && newOwner !== keep.ownerId;
      if (ownerChanged && keep.ownerId) {
        await tx.task.updateMany({
          where: {
            organizationId: ctx.organizationId,
            leadId: keep.id,
            status: 'OPEN',
            assigneeId: keep.ownerId,
            id: { notIn: tasks.map((x) => x.id) },
          },
          data: { assigneeId: newOwner, version: { increment: 1 } },
        });
      }
      // Site visits follow the person too; scheduled ones hosted by an owner who lost the lead go to the new owner.
      const losers = [keep.ownerId, other.ownerId].filter((o): o is string => !!o && o !== newOwner);
      if (newOwner && losers.length) {
        await tx.siteVisit.updateMany({
          where: { organizationId: ctx.organizationId, leadId: { in: [keep.id, other.id] }, status: 'SCHEDULED', hostId: { in: losers } },
          data: { hostId: newOwner, version: { increment: 1 } },
        });
      }
      await tx.siteVisit.updateMany({
        where: { organizationId: ctx.organizationId, leadId: other.id },
        data: { leadId: keep.id, version: { increment: 1 } },
      });
      await refreshNextFollowUp(tx, ctx, keep.id);
      await refreshNextFollowUp(tx, ctx, other.id);

      await movePartnerRegistrations(tx, ctx, keep, other);
      await moveTickets(tx, ctx.organizationId, keep, other);

      // Contacts: the survivor's details win; the other number becomes its second number.
      const contactChanges: Record<string, unknown> = {};
      if (keep.contactId !== other.contactId) {
        const kc = keep.contact;
        const oc = other.contact;
        await tx.contact.update({
          where: { id: kc.id },
          data: {
            altPhone: kc.altPhone ?? (oc.phone !== kc.phone ? oc.phone : oc.altPhone),
            email: kc.email ?? oc.email,
            city: kc.city ?? oc.city,
            // Do-not-disturb from either record is honoured. Opt-ins are per number, so they are not copied.
            dnd: kc.dnd || oc.dnd,
            version: { increment: 1 },
          },
        });
        const stillUsed = await tx.lead.count({
          where: { organizationId: ctx.organizationId, contactId: oc.id, mergedIntoId: null, id: { not: other.id } },
        });
        if (!stillUsed) {
          await tx.contact.update({ where: { id: oc.id }, data: { mergedIntoId: kc.id, version: { increment: 1 } } });
          await tx.contact.updateMany({
            where: { organizationId: ctx.organizationId, mergedIntoId: oc.id },
            data: { mergedIntoId: kc.id },
          });
          contactChanges.contactMerged = true;
        }
      }

      const summary = {
        mergedLeadId: other.id,
        contactName: other.contact.fullName,
        phone: other.contact.phone,
        source: other.source,
        sourceDetail: other.sourceDetail,
        campaign: other.campaign,
        createdAt: other.createdAt.toISOString(),
        ownerName: other.owner?.user.fullName ?? null,
        tasksMoved: tasks.length,
      };
      await tx.leadActivity.create({
        data: { organizationId: ctx.organizationId, leadId: keep.id, type: 'MERGED', actorId: ctx.membershipId, data: summary },
      });
      if (ownerChanged) {
        const names = new Map([keep.owner, other.owner].filter((o) => !!o).map((o) => [o.id, o.user.fullName]));
        await tx.leadActivity.create({
          data: {
            organizationId: ctx.organizationId,
            leadId: keep.id,
            type: 'ASSIGNED',
            actorId: ctx.membershipId,
            body: 'Owner chosen when the leads were merged',
            data: { from: keep.ownerId, to: newOwner, fromName: keep.owner?.user.fullName ?? null, toName: names.get(newOwner) ?? null },
          },
        });
        await emitEvent(tx, {
          organizationId: ctx.organizationId,
          type: 'lead.assigned',
          leadId: keep.id,
          entityType: 'lead',
          entityId: keep.id,
          data: { from: keep.ownerId, to: newOwner },
          actorId: ctx.membershipId,
        });
      }
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: other.id,
          type: 'MERGED',
          actorId: ctx.membershipId,
          data: { mergedIntoId: keep.id, contactName: keep.contact.fullName },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'lead.merged',
        entityType: 'lead',
        entityId: keep.id,
        before: {
          survivor: { ownerId: keep.ownerId, projectId: keep.projectId },
          merged: { id: other.id, ownerId: other.ownerId, contactId: other.contactId },
        },
        after: { mergedLeadId: other.id, ownerId: newOwner, tasksMoved: tasks.length, ...contactChanges },
      });
      return tx.lead.findUniqueOrThrow({ where: { id: keep.id }, include: LEAD_INCLUDE });
    });
  }

  /**
   * The merged lead's owner: the one asked for, which must own one of the two leads and be active, or
   * else the active owner of the lead that came in first, so whoever was working the person keeps them.
   */
  private async pickOwner(tx: Tx, ctx: TenantContext, keep: LeadRow, other: LeadRow, asked?: string): Promise<string | null> {
    const owners = [keep.ownerId, other.ownerId].filter((o): o is string => !!o);
    if (asked !== undefined && !owners.includes(asked)) {
      throw businessRule('OWNER_NOT_IN_MERGE', 'Choose the owner of one of the two leads being merged');
    }
    const active = new Set(
      (
        await tx.membership.findMany({
          where: { organizationId: ctx.organizationId, id: { in: owners }, status: 'ACTIVE' },
          select: { id: true },
        })
      ).map((m) => m.id),
    );
    if (asked !== undefined) {
      if (!active.has(asked)) throw businessRule('OWNER_INACTIVE', 'That person is no longer active; choose the other owner');
      return asked;
    }
    const [first, second] = keep.createdAt <= other.createdAt ? [keep, other] : [other, keep];
    for (const o of [first.ownerId, second.ownerId]) if (o && active.has(o)) return o;
    return keep.ownerId ?? other.ownerId;
  }

  private async visible(tx: Tx, ctx: TenantContext, scope: Prisma.LeadWhereInput, id: string): Promise<LeadRow> {
    const lead = await tx.lead.findFirst({ where: { AND: [{ id, organizationId: ctx.organizationId }, scope] }, include: LEAD_INCLUDE });
    if (!lead) throw notFound('Lead');
    return lead;
  }
}
