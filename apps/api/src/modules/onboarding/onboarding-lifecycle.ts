import type { TenantContext } from '../../common/tenant-context';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import type { StepRequirement } from '@reos/db';
import type { AuditService } from '../audit/audit.service';

const DAY = 24 * 60 * 60_000;

/**
 * The checklist an organization starts with. A safe, general default for residential sales;
 * each organization changes it under Organization settings (`onboarding:configure`).
 */
export const DEFAULT_ONBOARDING_STEPS: {
  name: string;
  description: string;
  required: boolean;
  dueDays: number;
  requirement?: StepRequirement;
}[] = [
  {
    name: 'Welcome call to the customer',
    description: 'Thank them, confirm the unit and price, and explain the next steps.',
    required: true,
    dueDays: 1,
  },
  {
    name: 'Collect KYC documents',
    description: 'Identity and address proof, and the tax ID (PAN) of every applicant.',
    required: true,
    dueDays: 3,
    requirement: 'VERIFIED_DOCUMENT',
  },
  {
    name: 'Collect photographs of the applicants',
    description: 'Recent passport-size photographs.',
    required: true,
    dueDays: 3,
    requirement: 'VERIFIED_DOCUMENT',
  },
  {
    name: 'Booking application form signed',
    description: 'Every applicant signs the booking form.',
    required: true,
    dueDays: 3,
    requirement: 'VERIFIED_DOCUMENT',
  },
  {
    name: 'Share the payment plan',
    description: 'The agreed payment schedule and the bank details for payments.',
    required: true,
    dueDays: 2,
    requirement: 'APPROVED_PAYMENT_PLAN',
  },
  {
    name: 'Home loan details',
    description: 'If the customer takes a loan: the lender and the sanction status.',
    required: false,
    dueDays: 14,
  },
  {
    name: 'Agreement for sale shared',
    description: 'The draft agreement shared with the customer for review.',
    required: true,
    dueDays: 30,
  },
];

/** The organization's template steps, creating the default list the first time. Locks the organization row. */
export async function ensureTemplates(tx: Tx, organizationId: string) {
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
  const rows = await tx.onboardingStepTemplate.findMany({ where: { organizationId }, orderBy: { position: 'asc' } });
  if (rows.length) return rows;
  await tx.onboardingStepTemplate.createMany({
    data: DEFAULT_ONBOARDING_STEPS.map((s, i) => ({ organizationId, position: i + 1, ...s })),
  });
  return tx.onboardingStepTemplate.findMany({ where: { organizationId }, orderBy: { position: 'asc' } });
}

/** Called in the transaction that confirms a booking: copies the organization's steps into a new checklist. */
export async function startOnboarding(
  tx: Tx,
  ctx: TenantContext,
  audit: AuditService,
  booking: { id: string; leadId: string; number: number },
  confirmedAt: Date,
) {
  const templates = await ensureTemplates(tx, ctx.organizationId);
  const checklist = await tx.onboardingChecklist.create({
    data: { organizationId: ctx.organizationId, bookingId: booking.id, leadId: booking.leadId },
  });
  await tx.onboardingStep.createMany({
    data: templates.map((t) => ({
      organizationId: ctx.organizationId,
      checklistId: checklist.id,
      position: t.position,
      name: t.name,
      description: t.description,
      required: t.required,
      requirement: t.requirement,
      dueAt: new Date(confirmedAt.getTime() + t.dueDays * DAY),
    })),
  });
  await tx.leadActivity.create({
    data: {
      organizationId: ctx.organizationId,
      leadId: booking.leadId,
      type: 'ONBOARDING_STARTED',
      actorId: ctx.membershipId,
      data: { checklistId: checklist.id, bookingId: booking.id, number: `BK-${booking.number}`, steps: templates.length },
    },
  });
  await audit.record(tx, ctx, {
    action: 'onboarding.started',
    entityType: 'onboarding_checklist',
    entityId: checklist.id,
    after: { bookingId: booking.id, steps: templates.map((t) => t.name) },
  });
  return checklist;
}

/** Called in the transaction that cancels a confirmed booking. Finished steps stay as a record. */
export async function cancelOnboarding(tx: Tx, ctx: TenantContext, audit: AuditService, bookingId: string) {
  const c = await tx.onboardingChecklist.findFirst({ where: { organizationId: ctx.organizationId, bookingId } });
  if (!c || c.status === 'CANCELLED') return;
  await tx.onboardingChecklist.update({
    where: { id: c.id },
    data: { status: 'CANCELLED', completedAt: null, version: { increment: 1 } },
  });
  await audit.record(tx, ctx, {
    action: 'onboarding.cancelled',
    entityType: 'onboarding_checklist',
    entityId: c.id,
    before: { status: c.status },
    after: { status: 'CANCELLED' },
  });
}
