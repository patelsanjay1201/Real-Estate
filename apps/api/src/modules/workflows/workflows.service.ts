import { Injectable } from '@nestjs/common';
import { LeadSource, Prisma } from '@reos/db';
import { businessRule, conflict, notFound, staleVersion } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, type Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import {
  check,
  FIELDS,
  INTERESTS,
  MAX_DELAY_MINUTES,
  MAX_DUE_MINUTES,
  MAX_STEPS,
  OPS,
  PLACEHOLDERS,
  TASK_PRIORITIES,
  TASK_TYPES,
  type Definition,
} from './definition';
import { TRIGGERS, TRIGGER_TYPES } from './events';
import type { CreateWorkflowDto, RunQuery, UpdateWorkflowDto, WorkflowStatusDto } from './workflows.dto';

const WORKFLOW_INCLUDE = {
  createdBy: { select: { user: { select: { fullName: true } } } },
  versions: { orderBy: { number: 'desc' }, take: 1, select: { id: true, number: true, definition: true, createdAt: true } },
} satisfies Prisma.WorkflowInclude;
export type WorkflowRow = Prisma.WorkflowGetPayload<{ include: typeof WORKFLOW_INCLUDE }>;

const RUN_INCLUDE = {
  lead: { select: { id: true, contact: { select: { fullName: true } } } },
  wfVersion: { select: { number: true } },
  event: { select: { type: true, occurredAt: true } },
  steps: { orderBy: { index: 'asc' } },
} satisfies Prisma.WorkflowRunInclude;
export type RunRow = Prisma.WorkflowRunGetPayload<{ include: typeof RUN_INCLUDE }>;

/** Building, switching on and watching workflows (ADR 0027). The engine runs them. */
@Injectable()
export class WorkflowsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Everything the builder needs to offer: triggers, what conditions can check, step types and limits. */
  catalog() {
    return {
      triggers: TRIGGER_TYPES.map((key) => ({
        key,
        label: TRIGGERS[key],
        fields: Object.entries(FIELDS)
          .filter(([, f]) => (f.triggers as readonly string[]).includes(key))
          .map(([field, f]) => ({ field, label: f.label, kind: f.kind })),
      })),
      operators: OPS,
      sources: Object.values(LeadSource),
      interests: INTERESTS,
      taskTypes: TASK_TYPES,
      taskPriorities: TASK_PRIORITIES,
      placeholders: PLACEHOLDERS,
      limits: { steps: MAX_STEPS, delayMinutes: MAX_DELAY_MINUTES, dueMinutes: MAX_DUE_MINUTES },
    };
  }

  list(ctx: TenantContext, archived: boolean) {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.workflow.findMany({
        where: { organizationId: ctx.organizationId, ...(archived ? {} : { status: { not: 'ARCHIVED' } }) },
        include: WORKFLOW_INCLUDE,
        orderBy: { name: 'asc' },
        take: 200,
      });
      const counts = await tx.workflowRun.groupBy({
        by: ['workflowId', 'status'],
        where: { organizationId: ctx.organizationId, workflowId: { in: rows.map((r) => r.id) } },
        _count: { _all: true },
      });
      return rows.map((r) => ({
        row: r,
        runs: Object.fromEntries(counts.filter((c) => c.workflowId === r.id).map((c) => [c.status, c._count._all])),
      }));
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  create(ctx: TenantContext, dto: CreateWorkflowDto) {
    return this.db
      .tenant(ctx, async (tx) => {
        const definition = await this.checkDefinition(tx, ctx, dto.definition);
        const w = await tx.workflow.create({
          data: {
            organizationId: ctx.organizationId,
            name: dto.name.trim(),
            description: dto.description?.trim() || null,
            trigger: definition.trigger,
            createdById: ctx.membershipId,
          },
        });
        await tx.workflowVersion.create({
          data: {
            organizationId: ctx.organizationId,
            workflowId: w.id,
            number: 1,
            definition: definition as unknown as Prisma.InputJsonValue,
            createdById: ctx.membershipId,
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'workflow.created',
          entityType: 'workflow',
          entityId: w.id,
          after: { name: w.name, trigger: w.trigger, version: 1 },
        });
        return this.visible(tx, ctx, w.id);
      })
      .catch(duplicateName);
  }

  /** Saves changes. A changed definition becomes a new version; runs already started keep theirs. */
  update(ctx: TenantContext, id: string, dto: UpdateWorkflowDto) {
    return this.db
      .tenant(ctx, async (tx) => {
        const w = await this.lock(tx, ctx, id, dto.version);
        if (w.status === 'ARCHIVED') throw businessRule('WORKFLOW_ARCHIVED', 'An archived workflow cannot be changed');
        const latest = w.versions[0];
        let number = latest.number;
        let trigger = w.trigger;
        if (dto.definition) {
          const definition = await this.checkDefinition(tx, ctx, dto.definition);
          if (canonical(definition) !== canonical(latest.definition)) {
            number += 1;
            trigger = definition.trigger;
            await tx.workflowVersion.create({
              data: {
                organizationId: ctx.organizationId,
                workflowId: id,
                number,
                definition: definition as unknown as Prisma.InputJsonValue,
                createdById: ctx.membershipId,
              },
            });
          }
        }
        await tx.workflow.update({
          where: { id },
          data: {
            name: dto.name?.trim() ?? undefined,
            description: dto.description === undefined ? undefined : dto.description.trim() || null,
            trigger,
            version: { increment: 1 },
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'workflow.updated',
          entityType: 'workflow',
          entityId: id,
          before: { name: w.name, trigger: w.trigger, version: latest.number },
          after: { name: dto.name ?? w.name, trigger, version: number },
        });
        return this.visible(tx, ctx, id);
      })
      .catch(duplicateName);
  }

  /** Switches a workflow on, pauses it or archives it. Pausing or archiving cancels its runs that have not finished. */
  setStatus(ctx: TenantContext, id: string, dto: WorkflowStatusDto) {
    return this.db.tenant(ctx, async (tx) => {
      const w = await this.lock(tx, ctx, id, dto.version);
      if (w.status === dto.status) return this.visible(tx, ctx, id);
      if (w.status === 'ARCHIVED') throw businessRule('WORKFLOW_ARCHIVED', 'An archived workflow cannot be switched on again');
      if (dto.status === 'ACTIVE') {
        // Checked again: a member or project it names may have gone since it was saved.
        await this.checkDefinition(tx, ctx, w.versions[0].definition);
      }
      let cancelled = 0;
      if (dto.status !== 'ACTIVE') {
        const r = await tx.workflowRun.updateMany({
          where: { organizationId: ctx.organizationId, workflowId: id, status: 'RUNNING' },
          data: {
            status: 'CANCELLED',
            finishedAt: new Date(),
            resumeAt: null,
            lastError: `The workflow was ${dto.status === 'PAUSED' ? 'paused' : 'archived'}`,
          },
        });
        cancelled = r.count;
      }
      await tx.workflow.update({ where: { id }, data: { status: dto.status, version: { increment: 1 } } });
      await this.audit.record(tx, ctx, {
        action: { ACTIVE: 'workflow.activated', PAUSED: 'workflow.paused', ARCHIVED: 'workflow.archived' }[dto.status],
        entityType: 'workflow',
        entityId: id,
        before: { status: w.status },
        after: { status: dto.status, version: w.versions[0].number, cancelledRuns: cancelled },
      });
      return this.visible(tx, ctx, id);
    });
  }

  /** A workflow's runs, newest first. */
  runs(ctx: TenantContext, id: string, q: RunQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.visible(tx, ctx, id);
      const rows = await tx.workflowRun.findMany({
        where: { organizationId: ctx.organizationId, workflowId: id, ...(q.status ? { status: q.status } : {}) },
        include: RUN_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  /** Tries a failed run again from the step that failed, with a fresh set of attempts. */
  retry(ctx: TenantContext, runId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM workflow_runs WHERE id = ${runId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      if (!locked.length) throw notFound('Workflow run');
      const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: runId }, include: { workflow: { select: { status: true } } } });
      if (run.status !== 'FAILED') throw businessRule('RUN_NOT_FAILED', 'Only a failed run can be tried again');
      if (run.workflow.status !== 'ACTIVE')
        throw businessRule('WORKFLOW_NOT_ACTIVE', 'Switch the workflow on before trying its runs again');
      const now = new Date();
      await tx.workflowStepRun.updateMany({
        where: { organizationId: ctx.organizationId, runId, index: run.stepIndex, status: 'FAILED' },
        data: { attempts: 0 },
      });
      await tx.workflowRun.update({ where: { id: runId }, data: { status: 'RUNNING', resumeAt: now, finishedAt: null, lastError: null } });
      await this.audit.record(tx, ctx, {
        action: 'workflow.run_retried',
        entityType: 'workflow_run',
        entityId: runId,
        after: { step: run.stepIndex + 1, lastError: run.lastError },
      });
      return tx.workflowRun.findUniqueOrThrow({ where: { id: runId }, include: RUN_INCLUDE });
    });
  }

  private async visible(tx: Tx, ctx: TenantContext, id: string): Promise<WorkflowRow> {
    const w = await tx.workflow.findFirst({ where: { id, organizationId: ctx.organizationId }, include: WORKFLOW_INCLUDE });
    if (!w) throw notFound('Workflow');
    return w;
  }

  private async lock(tx: Tx, ctx: TenantContext, id: string, version: number): Promise<WorkflowRow> {
    await tx.$queryRaw`SELECT id FROM workflows WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const w = await this.visible(tx, ctx, id);
    if (w.version !== version) throw staleVersion();
    return w;
  }

  /** The shape, then every member, project and stage it names must exist in this organization. */
  private async checkDefinition(tx: Tx, ctx: TenantContext, raw: unknown): Promise<Definition> {
    const { errors, definition, refs } = check(raw);
    if (!definition) throw businessRule('INVALID_WORKFLOW', errors.join('; '), { errors });
    const problems: string[] = [];
    const members = [...refs.members];
    if (members.length) {
      const found = await tx.membership.findMany({
        where: { organizationId: ctx.organizationId, status: 'ACTIVE', id: { in: members.filter(isUuid) } },
        select: { id: true },
      });
      if (found.length !== members.length) problems.push('It names a member who is not an active member of this organization');
    }
    const projects = [...refs.projects];
    if (projects.length) {
      const found = await tx.project.findMany({
        where: { organizationId: ctx.organizationId, id: { in: projects.filter(isUuid) } },
        select: { id: true },
      });
      if (found.length !== projects.length) problems.push('It names a project that does not exist');
    }
    const stages = [...refs.stages];
    if (stages.length) {
      const found = await tx.pipelineStage.findMany({
        where: { organizationId: ctx.organizationId, key: { in: stages } },
        select: { key: true },
      });
      const known = new Set(found.map((s) => s.key));
      const missing = stages.filter((s) => !known.has(s));
      if (missing.length) problems.push(`Unknown stages: ${missing.join(', ')}`);
    }
    if (problems.length) throw businessRule('INVALID_WORKFLOW', problems.join('; '), { errors: problems });
    return definition;
  }
}

/** JSON with keys sorted: the database stores objects with its own key order. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );
}

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

function duplicateName(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
    throw conflict('WORKFLOW_NAME_TAKEN', 'Another workflow already has this name');
  throw e;
}
