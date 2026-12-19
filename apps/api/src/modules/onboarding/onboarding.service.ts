import { Injectable } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { businessRule, notFound, staleVersion } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import * as D from './onboarding.dto';
import { ensureTemplates } from './onboarding-lifecycle';

export const CHECKLIST_INCLUDE = {
  steps: {
    orderBy: { position: 'asc' },
    include: {
      doneBy: { select: { id: true, user: { select: { fullName: true } } } },
      documents: {
        where: { status: { not: 'ARCHIVED' } },
        select: { id: true, fileName: true, status: true, category: true },
        orderBy: { id: 'asc' },
      },
    },
  },
  booking: {
    select: {
      id: true,
      number: true,
      status: true,
      decidedAt: true,
      project: { select: { id: true, name: true } },
      unit: { select: { id: true, unitNumber: true, tower: { select: { name: true } } } },
      lead: { select: { id: true, contact: { select: { fullName: true, phone: true } } } },
    },
  },
} satisfies Prisma.OnboardingChecklistInclude;
export type ChecklistRow = Prisma.OnboardingChecklistGetPayload<{ include: typeof CHECKLIST_INCLUDE }>;

type StepAction = 'done' | 'skip' | 'reopen';

@Injectable()
export class OnboardingService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext, q: D.OnboardingQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const and: Prisma.OnboardingChecklistWhereInput[] = [await this.scope(tx, ctx)];
      if (q.status) and.push({ status: q.status });
      if (q.projectId) and.push({ booking: { projectId: q.projectId } });
      if (q.overdue) and.push({ status: 'IN_PROGRESS', steps: { some: { status: 'PENDING', dueAt: { lt: new Date() } } } });
      const rows = await tx.onboardingChecklist.findMany({
        where: { AND: and },
        include: CHECKLIST_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, { id }));
  }

  /** The checklist of a booking; null while the booking is not confirmed (and for bookings never confirmed). */
  forBooking(ctx: TenantContext, bookingId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const booking = await tx.booking.findFirst({
        where: { AND: [{ id: bookingId }, await this.bookingScope(tx, ctx)] },
        select: { id: true },
      });
      if (!booking) throw notFound('Booking');
      return tx.onboardingChecklist.findFirst({ where: { organizationId: ctx.organizationId, bookingId }, include: CHECKLIST_INCLUDE });
    });
  }

  /** Mark a step done, skip an optional one (with a reason), or reopen a finished one (with a reason). */
  step(ctx: TenantContext, checklistId: string, stepId: string, action: StepAction, text: string | undefined, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      await this.visible(tx, ctx, { id: checklistId });
      await tx.$queryRaw`SELECT id FROM onboarding_checklists WHERE id = ${checklistId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const checklist = await tx.onboardingChecklist.findUniqueOrThrow({ where: { id: checklistId } });
      const step = await tx.onboardingStep.findFirst({ where: { id: stepId, checklistId, organizationId: ctx.organizationId } });
      if (!step) throw notFound('Onboarding step');
      if (expectedVersion !== undefined && step.version !== expectedVersion) throw staleVersion();
      if (checklist.status === 'CANCELLED')
        throw businessRule('ONBOARDING_CANCELLED', 'The booking was cancelled, so its onboarding is closed');

      const now = new Date();
      let data: Prisma.OnboardingStepUncheckedUpdateInput;
      if (action === 'done') {
        if (step.status !== 'PENDING') throw businessRule('STEP_NOT_PENDING', 'This step is already finished');
        await this.assertRequirement(tx, ctx, step, checklist.bookingId);
        data = { status: 'DONE', note: text ?? null, doneById: ctx.membershipId, doneAt: now };
      } else if (action === 'skip') {
        if (step.status !== 'PENDING') throw businessRule('STEP_NOT_PENDING', 'This step is already finished');
        if (step.required) throw businessRule('STEP_REQUIRED', 'A required step cannot be skipped');
        data = { status: 'SKIPPED', note: text!, doneById: ctx.membershipId, doneAt: now };
      } else {
        if (step.status === 'PENDING') throw businessRule('STEP_NOT_FINISHED', 'This step is not finished');
        data = { status: 'PENDING', note: null, doneById: null, doneAt: null };
      }
      const after = await tx.onboardingStep.update({ where: { id: stepId }, data: { ...data, version: { increment: 1 } } });
      await this.audit.record(tx, ctx, {
        action: `onboarding.step_${action === 'done' ? 'done' : action === 'skip' ? 'skipped' : 'reopened'}`,
        entityType: 'onboarding_step',
        entityId: stepId,
        before: { status: step.status, note: step.note },
        after: { status: after.status, note: after.note, ...(action === 'reopen' ? { reason: text } : {}) },
      });
      if (action === 'done') {
        await tx.leadActivity.create({
          data: {
            organizationId: ctx.organizationId,
            leadId: checklist.leadId,
            type: 'ONBOARDING_STEP_DONE',
            actorId: ctx.membershipId,
            body: text ?? null,
            data: { checklistId, stepId, step: step.name },
          },
        });
      }
      await this.settle(tx, ctx, checklist.id, checklist.leadId, checklist.status);
      return this.visible(tx, ctx, { id: checklistId });
    });
  }

  template(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) => ensureTemplates(tx, ctx.organizationId));
  }

  /** Replaces the organization's checklist for bookings confirmed from now on. Running checklists keep their steps. */
  setTemplate(ctx: TenantContext, dto: D.TemplateDto) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await ensureTemplates(tx, ctx.organizationId);
      const names = dto.steps.map((s) => s.name.toLowerCase());
      if (new Set(names).size !== names.length) throw businessRule('DUPLICATE_STEP', 'Each step needs its own name');
      await tx.onboardingStepTemplate.deleteMany({ where: { organizationId: ctx.organizationId } });
      await tx.onboardingStepTemplate.createMany({
        data: dto.steps.map((s, i) => ({
          organizationId: ctx.organizationId,
          position: i + 1,
          name: s.name,
          description: s.description || null,
          required: s.required,
          requirement: s.requirement ?? 'NONE',
          dueDays: s.dueDays,
        })),
      });
      const after = await tx.onboardingStepTemplate.findMany({
        where: { organizationId: ctx.organizationId },
        orderBy: { position: 'asc' },
      });
      const view = (rows: typeof after) =>
        rows.map((r) => ({ name: r.name, required: r.required, dueDays: r.dueDays, requirement: r.requirement }));
      await this.audit.record(tx, ctx, {
        action: 'onboarding.template_changed',
        entityType: 'organization',
        entityId: ctx.organizationId,
        before: { steps: view(before) },
        after: { steps: view(after) },
      });
      return after;
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** F-11, F-23: a document step closes only with verified documents; the plan step only with an approved plan. */
  private async assertRequirement(tx: Tx, ctx: TenantContext, step: { id: string; requirement: string }, bookingId: string) {
    if (step.requirement === 'VERIFIED_DOCUMENT') {
      const docs = await tx.document.findMany({
        where: { organizationId: ctx.organizationId, onboardingStepId: step.id, status: { in: ['UPLOADED', 'VERIFIED'] } },
        select: { fileName: true, status: true },
      });
      if (!docs.length) throw businessRule('STEP_NEEDS_DOCUMENT', 'Attach the document to this step first');
      const unchecked = docs.filter((d) => d.status !== 'VERIFIED');
      if (unchecked.length)
        throw businessRule(
          'STEP_DOCUMENT_UNVERIFIED',
          `Waiting for verification: ${unchecked.map((d) => d.fileName).join(', ')} must be verified by someone else first`,
        );
    }
    if (step.requirement === 'APPROVED_PAYMENT_PLAN') {
      const plan = await tx.paymentPlan.findFirst({ where: { organizationId: ctx.organizationId, bookingId }, select: { status: true } });
      if (plan?.status !== 'APPROVED')
        throw businessRule('STEP_NEEDS_APPROVED_PLAN', 'The payment plan must be approved before it is shared with the customer');
    }
  }

  /** Complete when every required step is done; back in progress when one is reopened. */
  private async settle(tx: Tx, ctx: TenantContext, id: string, leadId: string, status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED') {
    const open = await tx.onboardingStep.count({
      where: { organizationId: ctx.organizationId, checklistId: id, required: true, status: { not: 'DONE' } },
    });
    const next = open === 0 ? 'COMPLETED' : 'IN_PROGRESS';
    if (next === status) return;
    await tx.onboardingChecklist.update({
      where: { id },
      data: { status: next, completedAt: next === 'COMPLETED' ? new Date() : null, version: { increment: 1 } },
    });
    await this.audit.record(tx, ctx, {
      action: next === 'COMPLETED' ? 'onboarding.completed' : 'onboarding.reopened',
      entityType: 'onboarding_checklist',
      entityId: id,
      before: { status },
      after: { status: next },
    });
    if (next === 'COMPLETED') {
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId,
          type: 'ONBOARDING_COMPLETED',
          actorId: ctx.membershipId,
          data: { checklistId: id },
        },
      });
    }
  }

  /** Bookings a member may see: those on leads in their scope, and those they requested. */
  private async bookingScope(tx: Tx, ctx: TenantContext): Promise<Prisma.BookingWhereInput> {
    const leads = await leadScopeWhere(tx, ctx);
    // An empty lead filter means every lead; Prisma does not read `lead: {}` inside OR that way.
    if (Object.keys(leads).length === 0) return { organizationId: ctx.organizationId };
    return { organizationId: ctx.organizationId, OR: [{ lead: leads }, { requestedById: ctx.membershipId }] };
  }

  private async scope(tx: Tx, ctx: TenantContext): Promise<Prisma.OnboardingChecklistWhereInput> {
    return { organizationId: ctx.organizationId, booking: await this.bookingScope(tx, ctx) };
  }

  private async visible(tx: Tx, ctx: TenantContext, where: { id: string }): Promise<ChecklistRow> {
    const c = await tx.onboardingChecklist.findFirst({ where: { AND: [where, await this.scope(tx, ctx)] }, include: CHECKLIST_INCLUDE });
    if (!c) throw notFound('Onboarding checklist');
    return c;
  }
}
