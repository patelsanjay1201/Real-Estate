import type { Prisma } from '@reos/db';
import { notFound } from '../../common/errors';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { ymd } from './allocate';

const RECEIPT_SELECT = {
  id: true,
  amountMinor: true,
  currency: true,
  receivedOn: true,
  method: true,
  reference: true,
  receiptNumber: true,
  decidedAt: true,
  decidedBy: { select: { user: { select: { fullName: true } } } },
  booking: {
    select: {
      id: true,
      number: true,
      lead: { select: { contact: { select: { fullName: true } } } },
      project: { select: { name: true, reraNumber: true, company: { select: { name: true, reraNumber: true } } } },
      unit: { select: { unitNumber: true, tower: { select: { name: true } } } },
    },
  },
} satisfies Prisma.PaymentSelect;

/**
 * A confirmed payment's receipt (fix list F-12), for staff and for the customer portal. Only
 * confirmed payments have one; every figure comes from the payment record, nothing is computed.
 * `withStaff` adds who confirmed it and the bank reference, which the customer portal leaves out
 * (as its booking view does).
 */
export async function loadReceipt(tx: Tx, organizationId: string, where: Prisma.PaymentWhereInput, withStaff: boolean) {
  const p = await tx.payment.findFirst({
    where: { AND: [where, { organizationId, status: 'CONFIRMED', receiptNumber: { not: null } }] },
    select: RECEIPT_SELECT,
  });
  if (!p) throw notFound('Receipt');
  const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true, timezone: true } });
  const b = p.booking;
  return {
    receipt: `RCPT-${p.receiptNumber}`,
    issuer: {
      name: b.project.company.name,
      organization: org.name,
      reraNumber: b.project.company.reraNumber,
    },
    project: { name: b.project.name, reraNumber: b.project.reraNumber },
    unit: [b.unit.tower?.name, b.unit.unitNumber].filter(Boolean).join(' '),
    booking: { id: b.id, number: `BK-${b.number}` },
    receivedFrom: b.lead.contact.fullName,
    amountMinor: p.amountMinor.toString(),
    currency: p.currency,
    method: p.method,
    reference: withStaff ? p.reference : undefined,
    receivedOn: ymd(p.receivedOn),
    confirmedAt: p.decidedAt,
    confirmedBy: withStaff ? (p.decidedBy?.user.fullName ?? null) : undefined,
    timezone: org.timezone,
  };
}

export type Receipt = Awaited<ReturnType<typeof loadReceipt>>;
