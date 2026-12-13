import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { addWorkingMinutes } from '../sla/working-time';
import { refreshNextFollowUp } from './follow-ups';

/**
 * Follow-up rules (milestone 3.5). They run inside the transaction that records the event, so the
 * task exists exactly when the message or call does. Each rule keeps at most one open, system-made
 * task of its type per lead: a second message or call before the owner acts changes nothing, so the
 * earliest deadline stands. Unowned leads, inactive owners and closed or merged leads get no task.
 */

/** WhatsApp lets a business send free-form replies for 24 hours after the customer's last message. */
const WINDOW_MS = 24 * 60 * 60_000;

interface Target {
  organizationId: string;
  leadId: string;
}

async function lockedOwnedOpenLead(tx: Tx, t: Target) {
  // Locks the lead so two messages arriving together cannot both create a task.
  await tx.$queryRaw`SELECT id FROM leads WHERE id = ${t.leadId}::uuid AND organization_id = ${t.organizationId}::uuid FOR UPDATE`;
  const lead = await tx.lead.findFirst({
    where: { id: t.leadId, organizationId: t.organizationId, mergedIntoId: null, stage: { category: 'OPEN' } },
    select: {
      ownerId: true,
      owner: { select: { status: true } },
      contact: { select: { fullName: true } },
    },
  });
  if (!lead?.ownerId || lead.owner?.status !== 'ACTIVE') return null;
  const organization = await tx.organization.findUniqueOrThrow({
    where: { id: t.organizationId },
    select: { timezone: true, workdayStartMinute: true, workdayEndMinute: true, followUpReplyMinutes: true, followUpCallMinutes: true },
  });
  return { ownerId: lead.ownerId, contact: lead.contact, organization };
}

function workday(o: { timezone: string; workdayStartMinute: number; workdayEndMinute: number }) {
  return { timezone: o.timezone, startMinute: o.workdayStartMinute, endMinute: o.workdayEndMinute };
}

/**
 * A customer wrote on WhatsApp: the owner gets "Reply to … on WhatsApp", due after the configured
 * working minutes but never after the 24-hour reply window closes. Returns the task id, or null.
 */
export async function onWhatsAppReceived(tx: Tx, t: Target, receivedAt: Date): Promise<string | null> {
  const lead = await lockedOwnedOpenLead(tx, t);
  if (!lead || lead.organization.followUpReplyMinutes <= 0) return null;
  const open = await tx.task.findFirst({
    where: { organizationId: t.organizationId, leadId: t.leadId, status: 'OPEN', origin: 'SYSTEM', type: 'WHATSAPP' },
    select: { id: true },
  });
  if (open) return null;
  const byRule = addWorkingMinutes(receivedAt, lead.organization.followUpReplyMinutes, workday(lead.organization));
  const windowCloses = new Date(receivedAt.getTime() + WINDOW_MS);
  const task = await tx.task.create({
    data: {
      organizationId: t.organizationId,
      title: `Reply to ${lead.contact.fullName} on WhatsApp`,
      description: 'They messaged and have not had a reply. Free-form replies are possible for 24 hours after their last message.',
      type: 'WHATSAPP',
      priority: 'HIGH',
      origin: 'SYSTEM',
      dueAt: byRule < windowCloses ? byRule : windowCloses,
      assigneeId: lead.ownerId,
      leadId: t.leadId,
    },
    select: { id: true },
  });
  await refreshNextFollowUp(tx, t, t.leadId);
  return task.id;
}

/** A WhatsApp reply went out: the open reply task is done. Returns how many tasks it closed. */
export async function onWhatsAppReplied(tx: Tx, t: Target & { membershipId: string }, at: Date): Promise<number> {
  const open = await tx.task.findMany({
    where: { organizationId: t.organizationId, leadId: t.leadId, status: 'OPEN', origin: 'SYSTEM', type: 'WHATSAPP' },
    select: { id: true, title: true },
  });
  if (!open.length) return 0;
  await tx.task.updateMany({
    where: { id: { in: open.map((o) => o.id) }, organizationId: t.organizationId, status: 'OPEN' },
    data: { status: 'DONE', completedAt: at, completedById: t.membershipId, outcome: 'Replied on WhatsApp', version: { increment: 1 } },
  });
  await tx.leadActivity.createMany({
    data: open.map((o) => ({
      organizationId: t.organizationId,
      leadId: t.leadId,
      type: 'TASK_COMPLETED' as const,
      origin: 'SYSTEM' as const,
      actorId: t.membershipId,
      body: 'Replied on WhatsApp',
      data: { taskId: o.id, title: o.title, taskType: 'WHATSAPP', automatic: true },
    })),
  });
  await refreshNextFollowUp(tx, t, t.leadId);
  return open.length;
}

/**
 * The voice agent finished an answered call: the owner gets a follow-up call task, due after the
 * configured working minutes. Skipped when an open system call task already exists (for example the
 * urgent call-back for someone who asked for a person). Returns the task id, or null.
 */
export async function onAgentCallAnswered(
  tx: Tx,
  t: Target,
  call: { endedAt: Date; recommendation: string | null; nextAction: string | null },
): Promise<string | null> {
  const lead = await lockedOwnedOpenLead(tx, t);
  if (!lead || lead.organization.followUpCallMinutes <= 0) return null;
  const open = await tx.task.findFirst({
    where: { organizationId: t.organizationId, leadId: t.leadId, status: 'OPEN', origin: 'SYSTEM', type: 'CALL' },
    select: { id: true },
  });
  if (open) return null;
  // The agent's suggestions are shown as such; they are AI output, not commitments.
  const hints = [
    call.recommendation ? `Agent's follow-up suggestion: ${call.recommendation}` : null,
    call.nextAction ? `Agent's suggested next action: ${call.nextAction}` : null,
  ].filter(Boolean);
  const task = await tx.task.create({
    data: {
      organizationId: t.organizationId,
      title: `Follow up on the voice agent call with ${lead.contact.fullName}`,
      description: (hints.length ? hints.join('\n') : 'Read the call summary on the lead, then call them.').slice(0, 2000),
      type: 'CALL',
      origin: 'SYSTEM',
      dueAt: addWorkingMinutes(call.endedAt, lead.organization.followUpCallMinutes, workday(lead.organization)),
      assigneeId: lead.ownerId,
      leadId: t.leadId,
    },
    select: { id: true },
  });
  await refreshNextFollowUp(tx, t, t.leadId);
  return task.id;
}
