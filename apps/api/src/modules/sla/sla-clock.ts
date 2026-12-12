import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { addWorkingMinutes, type Workday } from './working-time';

export interface SlaSettings extends Workday {
  responseMinutes: number;
  escalateMinutes: number;
  autoReassign: boolean;
}

export async function slaSettings(tx: Tx, organizationId: string): Promise<SlaSettings> {
  const o = await tx.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: {
      timezone: true,
      slaResponseMinutes: true,
      slaEscalateMinutes: true,
      slaAutoReassign: true,
      workdayStartMinute: true,
      workdayEndMinute: true,
    },
  });
  return {
    timezone: o.timezone,
    startMinute: o.workdayStartMinute,
    endMinute: o.workdayEndMinute,
    responseMinutes: o.slaResponseMinutes,
    escalateMinutes: o.slaEscalateMinutes,
    autoReassign: o.slaAutoReassign,
  };
}

/**
 * Starts (or restarts) the first-response clock on a lead and returns its deadline, or null when the
 * organization has response SLAs switched off. Runs in the caller's transaction.
 */
export async function startResponseSla(tx: Tx, organizationId: string, leadId: string, from = new Date()): Promise<Date | null> {
  const s = await slaSettings(tx, organizationId);
  if (s.responseMinutes <= 0) return null;
  const due = addWorkingMinutes(from, s.responseMinutes, s);
  await tx.lead.update({
    where: { id: leadId },
    data: { responseDueAt: due, respondedAt: null, slaLevel: 0, slaNextAt: due },
  });
  return due;
}

/**
 * A new owner of a lead nobody has responded to yet gets a fresh deadline; a lead already responded
 * to, or never under an SLA, is left alone.
 */
export async function restartSlaOnReassign(
  tx: Tx,
  organizationId: string,
  lead: { id: string; responseDueAt: Date | null; respondedAt: Date | null },
) {
  if (!lead.responseDueAt || lead.respondedAt) return null;
  return startResponseSla(tx, organizationId, lead.id);
}

/** The first call logged or stage move stops the clock. Later ones change nothing. */
export async function markResponded(tx: Tx, organizationId: string, leadId: string, at = new Date()) {
  await tx.lead.updateMany({
    where: { id: leadId, organizationId, responseDueAt: { not: null }, respondedAt: null },
    data: { respondedAt: at, slaNextAt: null },
  });
}
