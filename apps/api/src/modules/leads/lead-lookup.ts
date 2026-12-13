import type { TenantContext } from '../../common/tenant-context';
import { notFound } from '../../common/errors';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { leadScopeWhere } from './lead-scope';

/** The person's open lead (most recently active), found by phone, following contact merges. */
export async function openLeadFor(tx: Tx, organizationId: string, phone: string) {
  const contact = await contactByPhone(tx, organizationId, phone);
  if (!contact) return null;
  const lead = await tx.lead.findFirst({
    where: { organizationId, contactId: contact.id, mergedIntoId: null, stage: { category: 'OPEN' } },
    orderBy: [{ lastInteractionAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    select: { id: true },
  });
  return lead ? { contactId: contact.id, leadId: lead.id as string | null } : null;
}

/** The contact with this phone number, or the contact it was merged into. */
export async function contactByPhone(tx: Tx, organizationId: string, phone: string) {
  const byPhone = await tx.contact.findUnique({
    where: { organizationId_phone: { organizationId, phone } },
    select: { id: true, mergedIntoId: true },
  });
  if (!byPhone) return null;
  return { id: byPhone.mergedIntoId ?? byPhone.id };
}

/** A lead the member may see (data scope), or 404. */
export async function visibleLead(tx: Tx, ctx: TenantContext, leadId: string) {
  const scope = await leadScopeWhere(tx, ctx);
  const lead = await tx.lead.findFirst({
    where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, scope] },
    select: { id: true, contactId: true, mergedIntoId: true, ownerId: true, contact: { select: { phone: true, dnd: true } } },
  });
  if (!lead) throw notFound('Lead');
  return lead;
}

/** The contact and any contacts merged into it: their messages and calls are one history. */
export async function personContactIds(tx: Tx, organizationId: string, contactId: string) {
  const merged = await tx.contact.findMany({ where: { organizationId, mergedIntoId: contactId }, select: { id: true } });
  return [contactId, ...merged.map((c) => c.id)];
}
