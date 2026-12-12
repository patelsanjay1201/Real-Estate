import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Lead, Prisma } from '@reos/db';
import { businessRule, conflict, forbidden, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { assignableMemberIds, leadScopeWhere } from './lead-scope';
import * as D from './leads.dto';
import { PipelineService, StageWithNext } from './pipeline.service';
import { toE164 } from './phone';
import { cancelLeadTasks, moveLeadTasks, setLeadFollowUp } from '../tasks/follow-ups';

export const LEAD_INCLUDE = {
  contact: true,
  stage: { select: { id: true, key: true, name: true, category: true } },
  owner: { select: { id: true, user: { select: { fullName: true } } } },
  project: { select: { id: true, name: true } },
  preferredUnitType: { select: { id: true, name: true } },
} satisfies Prisma.LeadInclude;
export type LeadRow = Prisma.LeadGetPayload<{ include: typeof LEAD_INCLUDE }>;

const CONNECTED_OUTCOMES = new Set(['CONNECTED', 'CALLBACK_REQUESTED', 'NOT_INTERESTED']);
const big = (v?: string | null) => (v === undefined ? undefined : v === null ? null : BigInt(v));
const when = (v?: string | null) => (v === undefined ? undefined : v === null ? null : new Date(v));

/** Thrown after the transaction commits, so the repeat inquiry stays on record. */
class DuplicateLead {
  constructor(
    readonly leadId: string,
    readonly visible: boolean,
  ) {}
}

@Injectable()
export class LeadsService {
  private readonly region: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly pipeline: PipelineService,
    config: ConfigService,
  ) {
    this.region = String(config.get('DEFAULT_PHONE_REGION') ?? 'IN');
  }

  // ─── Reading ───────────────────────────────────────────────────────────────

  list(ctx: TenantContext, q: D.LeadQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const where = await this.filters(tx, ctx, q);
      const rows = await tx.lead.findMany({
        where,
        include: LEAD_INCLUDE,
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        orderBy: { id: 'desc' },
      });
      const hasMore = rows.length > q.limit;
      const data = hasMore ? rows.slice(0, q.limit) : rows;
      return { data, page: { nextCursor: hasMore ? data[data.length - 1].id : null, hasMore } };
    });
  }

  /** Pipeline board: every stage with its lead count and the most recently moved leads. */
  board(ctx: TenantContext, q: D.BoardQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const stages = (await this.pipeline.stages(tx, ctx)).filter((s) => s.active);
      const base = await this.filters(tx, ctx, { projectId: q.projectId, owner: q.owner, status: 'all', limit: 0 });
      const counts = await tx.lead.groupBy({ by: ['stageId'], where: base, _count: { _all: true } });
      const columns = await Promise.all(
        stages.map(async (s) => ({
          stage: s,
          count: counts.find((c) => c.stageId === s.id)?._count._all ?? 0,
          leads: await tx.lead.findMany({
            where: { AND: [base, { stageId: s.id }] },
            include: LEAD_INCLUDE,
            orderBy: { stageChangedAt: 'desc' },
            take: q.perStage,
          }),
        })),
      );
      return columns;
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.visible(tx, ctx, id);
      const [stages, others] = await Promise.all([
        this.pipeline.stages(tx, ctx),
        // Other inquiries from the same person that this member may see.
        tx.lead.findMany({
          where: {
            AND: [await leadScopeWhere(tx, ctx), { organizationId: ctx.organizationId, contactId: lead.contactId, id: { not: id } }],
          },
          include: LEAD_INCLUDE,
          orderBy: { id: 'desc' },
          take: 20,
        }),
      ]);
      return { lead, stage: stages.find((s) => s.id === lead.stageId)!, stages, others };
    });
  }

  activities(ctx: TenantContext, id: string, cursor?: string, limit = 50) {
    return this.db.tenant(ctx, async (tx) => {
      await this.visible(tx, ctx, id);
      const rows = await tx.leadActivity.findMany({
        where: { organizationId: ctx.organizationId, leadId: id },
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        orderBy: { id: 'desc' },
      });
      const actorIds = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))];
      const actors = await tx.membership.findMany({
        where: { organizationId: ctx.organizationId, id: { in: actorIds } },
        select: { id: true, user: { select: { fullName: true } } },
      });
      const names = new Map(actors.map((a) => [a.id, a.user.fullName]));
      const hasMore = rows.length > limit;
      const data = (hasMore ? rows.slice(0, limit) : rows).map((r) => ({
        ...r,
        actorName: r.actorId ? (names.get(r.actorId) ?? null) : null,
      }));
      return { data, page: { nextCursor: hasMore ? data[data.length - 1].id : null, hasMore } };
    });
  }

  /** Active members this member may assign leads to (and who can see leads). */
  assignees(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const allowed = await assignableMemberIds(tx, ctx);
      return tx.membership.findMany({
        where: {
          organizationId: ctx.organizationId,
          status: 'ACTIVE',
          ...(allowed === 'any' ? {} : { id: { in: allowed } }),
          roles: { some: { role: { permissions: { some: { permissionKey: 'lead:read' } } } } },
        },
        select: { id: true, user: { select: { fullName: true, email: true } } },
        orderBy: { user: { fullName: 'asc' } },
      });
    });
  }

  // ─── Writing ───────────────────────────────────────────────────────────────

  /**
   * Enters a lead. The phone number identifies the person: a known number reuses the
   * existing contact. If that person already has an open lead for the same project,
   * no new lead is made; the repeat inquiry is logged on the existing lead and the
   * caller gets 409 DUPLICATE_LEAD (with its id when they may see it).
   */
  async create(ctx: TenantContext, dto: D.CreateLeadDto): Promise<LeadRow> {
    const phone = this.phone(dto.contact.phone, 'contact.phone');
    const altPhone = dto.contact.altPhone ? this.phone(dto.contact.altPhone, 'contact.altPhone') : undefined;
    const result = await this.db.tenant(ctx, async (tx): Promise<LeadRow | DuplicateLead> => {
      const { projectId, preferredUnitTypeId } = await this.checkInterest(tx, ctx, dto.projectId, dto.preferredUnitTypeId);
      this.checkBudget(dto.budgetMinMinor, dto.budgetMaxMinor);
      let ownerId = ctx.membershipId;
      if (dto.ownerId && dto.ownerId !== ctx.membershipId) {
        if (!ctx.permissions.has('lead:assign')) throw forbidden('You may only enter leads for yourself');
        ownerId = await this.checkAssignee(tx, ctx, dto.ownerId);
      }

      const c = dto.contact;
      const anyOptIn = !!(c.whatsappOptIn || c.smsOptIn || c.emailOptIn);
      const existing = await tx.contact.findUnique({ where: { organizationId_phone: { organizationId: ctx.organizationId, phone } } });
      const contact =
        existing ??
        (await tx.contact.create({
          data: {
            organizationId: ctx.organizationId,
            fullName: c.fullName,
            phone,
            email: c.email?.toLowerCase(),
            altPhone,
            city: c.city,
            callOptIn: c.callOptIn ?? true,
            whatsappOptIn: c.whatsappOptIn ?? false,
            smsOptIn: c.smsOptIn ?? false,
            emailOptIn: c.emailOptIn ?? false,
            dnd: c.dnd ?? false,
            consentSource: c.consentSource ?? (anyOptIn ? `${dto.source.toLowerCase()} lead entry` : undefined),
            consentAt: anyOptIn ? new Date() : undefined,
          },
        }));
      // A known person keeps their profile; only a missing email is filled in.
      if (existing && !existing.email && c.email) {
        await tx.contact.update({ where: { id: existing.id }, data: { email: c.email.toLowerCase(), version: { increment: 1 } } });
      }

      if (existing) {
        const open = await tx.lead.findFirst({
          where: { organizationId: ctx.organizationId, contactId: contact.id, projectId: projectId ?? null, stage: { category: 'OPEN' } },
        });
        if (open) {
          await tx.leadActivity.create({
            data: {
              organizationId: ctx.organizationId,
              leadId: open.id,
              type: 'REPEAT_INQUIRY',
              origin: 'HUMAN',
              actorId: ctx.membershipId,
              body: dto.requirements ?? null,
              data: { source: dto.source, sourceDetail: dto.sourceDetail ?? null, campaign: dto.campaign ?? null },
            },
          });
          await tx.lead.update({ where: { id: open.id }, data: { lastInteractionAt: new Date() } });
          await this.audit.record(tx, ctx, {
            action: 'lead.repeat_inquiry',
            entityType: 'lead',
            entityId: open.id,
            after: { source: dto.source, campaign: dto.campaign },
          });
          const visible = !!(await tx.lead.findFirst({
            where: { AND: [{ id: open.id }, await leadScopeWhere(tx, ctx)] },
            select: { id: true },
          }));
          return new DuplicateLead(open.id, visible);
        }
      }

      const firstStage = await tx.pipelineStage.findFirst({
        where: { organizationId: ctx.organizationId, category: 'OPEN', systemControlled: false, active: true },
        orderBy: { position: 'asc' },
      });
      if (!firstStage) throw businessRule('NO_PIPELINE', 'The organization has no pipeline stages configured');
      const lead = await tx.lead.create({
        data: {
          organizationId: ctx.organizationId,
          contactId: contact.id,
          source: dto.source,
          sourceDetail: dto.sourceDetail,
          campaign: dto.campaign,
          projectId,
          preferredUnitTypeId,
          budgetMinMinor: big(dto.budgetMinMinor),
          budgetMaxMinor: big(dto.budgetMaxMinor),
          bedrooms: dto.bedrooms,
          requirements: dto.requirements,
          ownerId,
          stageId: firstStage.id,
          createdById: ctx.membershipId,
        },
        include: LEAD_INCLUDE,
      });
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: lead.id,
          type: 'CREATED',
          actorId: ctx.membershipId,
          data: { source: dto.source, campaign: dto.campaign ?? null, ownerId, repeatContact: !!existing },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'lead.created',
        entityType: 'lead',
        entityId: lead.id,
        after: { source: dto.source, campaign: dto.campaign, projectId, ownerId, contactId: contact.id, newContact: !existing },
      });
      if (dto.nextFollowUpAt) {
        await this.followUp(tx, ctx, lead, new Date(dto.nextFollowUpAt));
        return this.reload(tx, lead.id);
      }
      return lead;
    });
    if (result instanceof DuplicateLead) {
      throw conflict(
        'DUPLICATE_LEAD',
        result.visible
          ? `This person already has an open lead for this project (${result.leadId}). The new inquiry was added to its timeline.`
          : 'This person already has an open lead for this project, owned by someone else. The new inquiry was added to its timeline.',
        result.visible ? { leadId: result.leadId } : undefined,
      );
    }
    return result;
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateLeadDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lockVisible(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      await this.assertOpen(tx, ctx, before);
      const interest = await this.checkInterest(
        tx,
        ctx,
        dto.projectId === undefined ? before.projectId : dto.projectId,
        dto.preferredUnitTypeId === undefined ? before.preferredUnitTypeId : dto.preferredUnitTypeId,
      );
      this.checkBudget(
        dto.budgetMinMinor === undefined ? before.budgetMinMinor?.toString() : dto.budgetMinMinor,
        dto.budgetMaxMinor === undefined ? before.budgetMaxMinor?.toString() : dto.budgetMaxMinor,
      );
      const after = await tx.lead.update({
        where: { id },
        data: {
          projectId: interest.projectId ?? null,
          preferredUnitTypeId: interest.preferredUnitTypeId ?? null,
          budgetMinMinor: big(dto.budgetMinMinor),
          budgetMaxMinor: big(dto.budgetMaxMinor),
          bedrooms: dto.bedrooms,
          requirements: dto.requirements,
          qualification: dto.qualification,
          score: dto.score,
          scoreOrigin: dto.score === undefined ? undefined : dto.score === null ? null : 'HUMAN',
          version: { increment: 1 },
        },
        include: LEAD_INCLUDE,
      });
      const changed = Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined);
      await tx.leadActivity.create({
        data: { organizationId: ctx.organizationId, leadId: id, type: 'UPDATED', actorId: ctx.membershipId, data: { fields: changed } },
      });
      await this.audit.record(tx, ctx, {
        action: 'lead.updated',
        entityType: 'lead',
        entityId: id,
        before: pick(before, changed),
        after: dto,
      });
      if (dto.nextFollowUpAt !== undefined) {
        await this.followUp(tx, ctx, after, when(dto.nextFollowUpAt) ?? null);
        return this.reload(tx, id);
      }
      return after;
    });
  }

  updateContact(ctx: TenantContext, leadId: string, dto: D.UpdateContactDto) {
    return this.db
      .tenant(ctx, async (tx) => {
        const lead = await this.visible(tx, ctx, leadId);
        const before = lead.contact;
        const consentChanged = (['callOptIn', 'whatsappOptIn', 'smsOptIn', 'emailOptIn', 'dnd'] as const).some(
          (k) => dto[k] !== undefined && dto[k] !== before[k],
        );
        const contact = await tx.contact.update({
          where: { id: before.id },
          data: {
            fullName: dto.fullName,
            phone: dto.phone ? this.phone(dto.phone, 'phone') : undefined,
            email: dto.email === undefined ? undefined : (dto.email?.toLowerCase() ?? null),
            altPhone: dto.altPhone === undefined ? undefined : dto.altPhone === null ? null : this.phone(dto.altPhone, 'altPhone'),
            city: dto.city,
            callOptIn: dto.callOptIn,
            whatsappOptIn: dto.whatsappOptIn,
            smsOptIn: dto.smsOptIn,
            emailOptIn: dto.emailOptIn,
            dnd: dto.dnd,
            consentSource: dto.consentSource ?? (consentChanged ? 'updated by staff' : undefined),
            consentAt: consentChanged ? new Date() : undefined,
            version: { increment: 1 },
          },
        });
        const changed = Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined);
        await tx.leadActivity.create({
          data: {
            organizationId: ctx.organizationId,
            leadId,
            type: 'UPDATED',
            actorId: ctx.membershipId,
            data: { contactFields: changed },
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'contact.updated',
          entityType: 'contact',
          entityId: before.id,
          before: pick(before, changed),
          after: dto,
        });
        return contact;
      })
      .catch((e: unknown) => {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          throw conflict('PHONE_IN_USE', 'Another contact already has this phone number');
        }
        throw e;
      });
  }

  /**
   * Moves a lead along the pipeline. Only configured moves are allowed, the target
   * stage's required fields must be filled, and stages run by other modules
   * (booking onward) can be neither entered nor left by hand.
   */
  moveStage(ctx: TenantContext, id: string, dto: D.MoveStageDto) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.lockVisible(tx, ctx, id);
      const stages = await this.pipeline.stages(tx, ctx);
      const from = stages.find((s) => s.id === lead.stageId)!;
      const to = stages.find((s) => s.key === dto.stage);
      if (!to || !to.active) throw businessRule('UNKNOWN_STAGE', `There is no stage "${dto.stage}"`);
      if (from.systemControlled)
        throw businessRule('STAGE_SYSTEM_CONTROLLED', `A lead in ${from.name} is moved by the booking process, not by hand`);
      if (to.systemControlled) throw businessRule('STAGE_SYSTEM_CONTROLLED', `${to.name} is set by the booking process, not by hand`);
      if (!from.next.includes(to.key)) throw businessRule('INVALID_TRANSITION', `A lead cannot move from ${from.name} to ${to.name}`);
      const lostReason = dto.lostReason?.trim();
      const missing = missingFields(to, lead, lostReason);
      if (missing.length) {
        throw businessRule('STAGE_REQUIREMENTS_NOT_MET', `Before moving to ${to.name}, fill in: ${missing.join(', ')}`, {
          errors: missing,
        });
      }
      const closing = to.category !== 'OPEN';
      const after = await tx.lead.update({
        where: { id },
        data: {
          stageId: to.id,
          stageChangedAt: new Date(),
          lostReason: to.category === 'LOST' ? lostReason : null,
          closedAt: closing ? new Date() : null,
          version: { increment: 1 },
        },
        include: LEAD_INCLUDE,
      });
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: id,
          type: 'STAGE_CHANGED',
          actorId: ctx.membershipId,
          body: dto.note ?? null,
          data: { from: from.key, to: to.key, fromName: from.name, toName: to.name, lostReason: lostReason ?? null },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'lead.stage_changed',
        entityType: 'lead',
        entityId: id,
        before: { stage: from.key },
        after: { stage: to.key, lostReason },
      });
      if (closing) {
        await cancelLeadTasks(tx, ctx, id, `Lead moved to ${to.name}`);
        return this.reload(tx, id);
      }
      return after;
    });
  }

  assign(ctx: TenantContext, id: string, dto: D.AssignLeadDto) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.lockVisible(tx, ctx, id);
      if (lead.ownerId === dto.ownerId) return lead;
      const ownerId = await this.checkAssignee(tx, ctx, dto.ownerId);
      const after = await tx.lead.update({ where: { id }, data: { ownerId, version: { increment: 1 } }, include: LEAD_INCLUDE });
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: id,
          type: 'ASSIGNED',
          actorId: ctx.membershipId,
          body: dto.note ?? null,
          data: {
            from: lead.ownerId,
            to: ownerId,
            fromName: lead.owner?.user.fullName ?? null,
            toName: after.owner?.user.fullName ?? null,
          },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'lead.assigned',
        entityType: 'lead',
        entityId: id,
        before: { ownerId: lead.ownerId },
        after: { ownerId },
      });
      const moved = await moveLeadTasks(tx, ctx, id, lead.ownerId, ownerId);
      if (moved) {
        await this.audit.record(tx, ctx, {
          action: 'task.reassigned_with_lead',
          entityType: 'lead',
          entityId: id,
          after: { tasks: moved, to: ownerId },
        });
      }
      return after;
    });
  }

  logActivity(ctx: TenantContext, id: string, dto: D.LogActivityDto) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.lockVisible(tx, ctx, id);
      if (dto.nextFollowUpAt && lead.stage.category !== 'OPEN')
        throw businessRule('LEAD_CLOSED', 'This lead is closed, so it cannot have a follow-up');
      if (dto.type === 'NOTE' && !dto.body) throw businessRule('NOTE_EMPTY', 'A note needs some text');
      if (dto.type === 'CALL_LOGGED' && !dto.outcome) throw businessRule('CALL_OUTCOME_REQUIRED', 'Choose how the call went');
      const activity = await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: id,
          type: dto.type,
          actorId: ctx.membershipId,
          body: dto.body ?? null,
          data:
            dto.type === 'CALL_LOGGED'
              ? { outcome: dto.outcome, direction: dto.direction ?? 'OUTBOUND', durationSeconds: dto.durationSeconds ?? null }
              : undefined,
        },
      });
      const interacted = dto.type === 'CALL_LOGGED' && CONNECTED_OUTCOMES.has(dto.outcome!);
      if (interacted || dto.nextFollowUpAt) {
        await tx.lead.update({
          where: { id },
          data: { lastInteractionAt: interacted ? new Date() : undefined, version: { increment: 1 } },
        });
      }
      if (dto.nextFollowUpAt) await this.followUp(tx, ctx, lead, new Date(dto.nextFollowUpAt));
      return activity;
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async filters(tx: Tx, ctx: TenantContext, q: D.LeadQuery): Promise<Prisma.LeadWhereInput> {
    const and: Prisma.LeadWhereInput[] = [{ organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)];
    if (q.projectId) and.push({ projectId: q.projectId });
    if (q.source) and.push({ source: q.source });
    if (q.qualification) and.push({ qualification: q.qualification });
    if (q.stage) and.push({ stage: { key: q.stage } });
    if (q.owner === 'me') and.push({ ownerId: ctx.membershipId });
    else if (q.owner === 'none') and.push({ ownerId: null });
    else if (q.owner) and.push({ ownerId: q.owner });
    const status = q.status ?? 'open';
    if (status !== 'all') and.push({ stage: { category: status === 'open' ? 'OPEN' : status === 'won' ? 'WON' : 'LOST' } });
    if (q.followUpDue) and.push({ nextFollowUpAt: { lte: new Date() } });
    if (q.q) {
      const digits = q.q.replace(/\D/g, '');
      and.push({
        contact: {
          OR: [
            { fullName: { contains: q.q, mode: 'insensitive' } },
            { email: { contains: q.q, mode: 'insensitive' } },
            ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
          ],
        },
      });
    }
    return { AND: and };
  }

  /** The lead, if this member may see it; otherwise 404, so existence is not revealed. */
  private async visible(tx: Tx, ctx: TenantContext, id: string): Promise<LeadRow> {
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
      include: LEAD_INCLUDE,
    });
    if (!lead) throw notFound('Lead');
    return lead;
  }

  /** Locks the lead row for the rest of the transaction, then checks visibility. */
  /** Keeps the lead's single automatic follow-up task in step with the follow-up time set on the lead. */
  private followUp(tx: Tx, ctx: TenantContext, lead: LeadRow, dueAt: Date | null) {
    return setLeadFollowUp(tx, ctx, lead.id, dueAt, `Follow up with ${lead.contact.fullName}`, lead.ownerId ?? ctx.membershipId);
  }

  private reload(tx: Tx, id: string): Promise<LeadRow> {
    return tx.lead.findUniqueOrThrow({ where: { id }, include: LEAD_INCLUDE });
  }

  private async lockVisible(tx: Tx, ctx: TenantContext, id: string): Promise<LeadRow> {
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    return this.visible(tx, ctx, id);
  }

  private async assertOpen(tx: Tx, ctx: TenantContext, lead: Lead) {
    const stage = await tx.pipelineStage.findFirstOrThrow({ where: { id: lead.stageId, organizationId: ctx.organizationId } });
    if (stage.category !== 'OPEN')
      throw businessRule('LEAD_CLOSED', `The lead is ${stage.name.toLowerCase()}; reopen it before changing it`);
  }

  private phone(input: string, field: string): string {
    const e164 = toE164(input, this.region);
    if (!e164) throw businessRule('INVALID_PHONE', `${field}: "${input}" is not a valid phone number`);
    return e164;
  }

  private checkBudget(min?: string | null, max?: string | null) {
    if (min && max && BigInt(min) > BigInt(max)) throw businessRule('INVALID_BUDGET', 'The minimum budget is above the maximum');
  }

  /** The project and unit type must exist in this organization and match each other. */
  private async checkInterest(tx: Tx, ctx: TenantContext, projectId?: string | null, unitTypeId?: string | null) {
    let pid = projectId ?? null;
    if (unitTypeId) {
      const ut = await tx.unitType.findFirst({ where: { id: unitTypeId, organizationId: ctx.organizationId } });
      if (!ut) throw businessRule('UNKNOWN_UNIT_TYPE', 'The unit type does not exist');
      if (pid && ut.projectId !== pid) throw businessRule('UNIT_TYPE_NOT_IN_PROJECT', 'The unit type does not belong to this project');
      pid = ut.projectId;
    }
    if (pid && !(await tx.project.findFirst({ where: { id: pid, organizationId: ctx.organizationId }, select: { id: true } }))) {
      throw businessRule('UNKNOWN_PROJECT', 'The project does not exist');
    }
    return { projectId: pid, preferredUnitTypeId: unitTypeId ?? null };
  }

  /** The new owner must be active, able to see leads, and within the assigner's scope. */
  private async checkAssignee(tx: Tx, ctx: TenantContext, ownerId: string): Promise<string> {
    const allowed = await assignableMemberIds(tx, ctx);
    const member = await tx.membership.findFirst({
      where: {
        id: ownerId,
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        roles: { some: { role: { permissions: { some: { permissionKey: 'lead:read' } } } } },
      },
      select: { id: true },
    });
    if (!member || (allowed !== 'any' && !allowed.includes(member.id))) {
      throw businessRule('INVALID_ASSIGNEE', 'The lead can only be assigned to an active member within your scope who can work on leads');
    }
    return member.id;
  }
}

function missingFields(stage: StageWithNext, lead: Lead & { contact: { email: string | null } }, lostReason?: string): string[] {
  const required = new Set(stage.requiredFields);
  if (stage.category === 'LOST') required.add('lostReason');
  const has: Record<string, boolean> = {
    projectId: !!lead.projectId,
    preferredUnitTypeId: !!lead.preferredUnitTypeId,
    budgetMaxMinor: lead.budgetMaxMinor !== null,
    nextFollowUpAt: !!lead.nextFollowUpAt && lead.nextFollowUpAt > new Date(),
    email: !!lead.contact.email,
    lostReason: !!lostReason,
  };
  return [...required].filter((f) => !has[f]);
}

function pick(obj: object, keys: string[]) {
  const src = obj as Record<string, unknown>;
  return Object.fromEntries(keys.filter((k) => k in src).map((k) => [k, typeof src[k] === 'bigint' ? String(src[k]) : src[k]]));
}
