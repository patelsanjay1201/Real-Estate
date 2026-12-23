import type { Tx } from '../../infrastructure/prisma/prisma.service';

/**
 * Tickets follow the person when their leads are merged. A customer who signs in to the portal with the
 * other record keeps seeing their tickets there, because portal access stays with that record (ADR 0023).
 */
export async function moveTickets(
  tx: Tx,
  organizationId: string,
  keep: { id: string; contactId: string },
  other: { id: string; contactId: string },
) {
  await tx.ticket.updateMany({ where: { organizationId, leadId: other.id }, data: { leadId: keep.id, version: { increment: 1 } } });
  if (keep.contactId === other.contactId) return;
  const portal = await tx.portalAccount.count({ where: { organizationId, contactId: other.contactId } });
  if (portal) return;
  await tx.ticket.updateMany({
    where: { organizationId, leadId: keep.id, contactId: other.contactId },
    data: { contactId: keep.contactId },
  });
}
