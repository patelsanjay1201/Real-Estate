import type { TenantContext } from '../../common/tenant-context';

/** A member, or the system (membershipId null) when a lead arrives on its own. */
type Actor = Pick<TenantContext, 'organizationId'> & { membershipId: string | null };
import type { Tx } from '../../infrastructure/prisma/prisma.service';

/**
 * Lead follow-ups are tasks. Setting a lead's follow-up time keeps one open,
 * system-made follow-up task for the lead's owner, and the lead's
 * nextFollowUpAt is always the earliest open task due on that lead.
 */

/** Sets (or clears, with null) the lead's automatic follow-up task, then refreshes nextFollowUpAt. */
export async function setLeadFollowUp(
  tx: Tx,
  ctx: Actor,
  leadId: string,
  dueAt: Date | null,
  title: string,
  assigneeId: string,
  /** Also give an existing open follow-up task this title (a new reason, such as a visit's next step). */
  retitle = false,
) {
  const existing = await tx.task.findFirst({
    where: { organizationId: ctx.organizationId, leadId, status: 'OPEN', origin: 'SYSTEM', type: 'FOLLOW_UP' },
  });
  if (dueAt && existing) {
    await tx.task.update({
      where: { id: existing.id },
      data: { dueAt, assigneeId, ...(retitle ? { title } : {}), version: { increment: 1 } },
    });
  } else if (dueAt) {
    await tx.task.create({
      data: {
        organizationId: ctx.organizationId,
        title,
        type: 'FOLLOW_UP',
        origin: 'SYSTEM',
        dueAt,
        assigneeId,
        leadId,
        createdById: ctx.membershipId,
      },
    });
  } else if (existing) {
    await tx.task.update({
      where: { id: existing.id },
      data: { status: 'CANCELLED', outcome: 'Follow-up cleared', completedById: ctx.membershipId, version: { increment: 1 } },
    });
  }
  await refreshNextFollowUp(tx, ctx, leadId);
}

/** nextFollowUpAt = the earliest due open task on the lead, or null. */
export async function refreshNextFollowUp(tx: Tx, ctx: Pick<TenantContext, 'organizationId'>, leadId: string) {
  const next = await tx.task.findFirst({
    where: { organizationId: ctx.organizationId, leadId, status: 'OPEN' },
    orderBy: { dueAt: 'asc' },
    select: { dueAt: true },
  });
  await tx.lead.update({ where: { id: leadId }, data: { nextFollowUpAt: next?.dueAt ?? null } });
}

/** A reassigned lead takes its open tasks from the previous owner to the new one. */
export async function moveLeadTasks(
  tx: Tx,
  ctx: Pick<TenantContext, 'organizationId'>,
  leadId: string,
  fromId: string | null,
  toId: string,
) {
  if (!fromId) return 0;
  const { count } = await tx.task.updateMany({
    where: { organizationId: ctx.organizationId, leadId, status: 'OPEN', assigneeId: fromId },
    data: { assigneeId: toId, version: { increment: 1 } },
  });
  // Visits the previous owner was hosting go with their tasks.
  await tx.siteVisit.updateMany({
    where: { organizationId: ctx.organizationId, leadId, status: 'SCHEDULED', hostId: fromId },
    data: { hostId: toId, version: { increment: 1 } },
  });
  return count;
}

/** Closing a lead (won, lost or cancelled) cancels its open tasks and scheduled site visits. */
export async function cancelLeadTasks(tx: Tx, ctx: TenantContext, leadId: string, reason: string) {
  await tx.siteVisit.updateMany({
    where: { organizationId: ctx.organizationId, leadId, status: 'SCHEDULED' },
    data: { status: 'CANCELLED', closeReason: reason, closedAt: new Date(), closedById: ctx.membershipId, version: { increment: 1 } },
  });
  const { count } = await tx.task.updateMany({
    where: { organizationId: ctx.organizationId, leadId, status: 'OPEN' },
    data: { status: 'CANCELLED', outcome: reason, completedById: ctx.membershipId, version: { increment: 1 } },
  });
  await refreshNextFollowUp(tx, ctx, leadId);
  return count;
}
