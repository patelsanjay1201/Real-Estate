import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@reos/db';
import { Mailer, type OutboundEmail } from '../../infrastructure/mail/mailer';
import { PrismaService, type Tx } from '../../infrastructure/prisma/prisma.service';
import { SOURCE_LABELS } from '../assistant/labels';
import { AuditService } from '../audit/audit.service';
import { refreshNextFollowUp } from '../tasks/follow-ups';
import { evaluate, fill, type Definition, type Facts, type Recipient, type Step } from './definition';

/** A failed action is tried this many times in all, waiting these minutes between tries, then the run fails. */
export const MAX_ATTEMPTS = 3;
const BACKOFF_MINUTES = [1, 5];
/** Work done per organization per tick, so one busy organization cannot hold up the rest. */
const EVENTS_PER_TICK = 200;
const RUNS_PER_TICK = 100;
const SEND_LEASE_MINUTES = 10;

type Outcome = 'next' | 'stop';
interface StepResult {
  status: 'SUCCEEDED' | 'SKIPPED';
  detail: Record<string, unknown>;
}

const SYSTEM = (organizationId: string) => ({ organizationId });

type Who = { skip: string } | { id: string; name: string; email: string };
type NotifyTarget = { skip: string } | { memberId: string; memberName: string; mail: OutboundEmail };
interface EmailJob {
  mail: OutboundEmail;
  index: number;
  workflowId: string;
  workflowName: string;
  leadId: string | null;
  memberName: string;
  memberId: string;
}

/**
 * The workflow engine (ADR 0027). Each tick it turns new domain events into runs of the matching
 * active workflows, then moves due runs forward one step at a time. Every step's effect, its record
 * and the run's next position are saved in one transaction, so a step that fails changes nothing and
 * is retried; emails are claimed before sending and never retried after a crash, so none is sent twice.
 */
@Injectable()
export class WorkflowEngine {
  private readonly logger = new Logger('WorkflowEngine');

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
  ) {}

  async tick(now = new Date()) {
    const orgs = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string }[]>`SELECT organization_id FROM organizations_with_workflow_work(${now})`,
    );
    const result = { organizations: orgs.length, started: 0, steps: 0 };
    for (const { organization_id: org } of orgs) {
      try {
        result.started += await this.dispatch(org, now);
        result.steps += await this.runDue(org, now);
      } catch (e) {
        // One organization's failure must not stop the others; its events and runs wait for the next tick.
        this.logger.error(`Workflow tick failed for an organization: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return result;
  }

  /** Starts a run of every active workflow whose trigger matches a new event. Returns the runs started. */
  async dispatch(organizationId: string, now: Date): Promise<number> {
    return this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const events = await tx.$queryRaw<{ id: string; type: string; lead_id: string | null }[]>`
        SELECT id, type, lead_id FROM domain_events
        WHERE organization_id = ${organizationId}::uuid AND dispatched_at IS NULL
        ORDER BY occurred_at, id LIMIT ${EVENTS_PER_TICK} FOR UPDATE SKIP LOCKED`;
      if (!events.length) return 0;
      const workflows = await tx.workflow.findMany({
        where: { organizationId, status: 'ACTIVE', trigger: { in: [...new Set(events.map((e) => e.type))] } },
        select: { id: true, trigger: true, versions: { orderBy: { number: 'desc' }, take: 1, select: { id: true } } },
      });
      const runs = events.flatMap((e) =>
        workflows
          .filter((w) => w.trigger === e.type && w.versions.length)
          .map((w) => ({ organizationId, workflowId: w.id, versionId: w.versions[0].id, eventId: e.id, leadId: e.lead_id, resumeAt: now })),
      );
      // (workflow, event) is unique: an event dispatched twice never starts a second run.
      const started = runs.length ? (await tx.workflowRun.createMany({ data: runs, skipDuplicates: true })).count : 0;
      await tx.domainEvent.updateMany({
        where: { organizationId, id: { in: events.map((e) => e.id) } },
        data: { dispatchedAt: now },
      });
      return started;
    });
  }

  /** Moves every due run forward until it waits, finishes or fails. Returns the steps run. */
  async runDue(organizationId: string, now: Date): Promise<number> {
    const due = await this.db.tenant({ organizationId, userId: '' }, (tx) =>
      tx.workflowRun.findMany({
        where: { organizationId, status: 'RUNNING', resumeAt: { lte: now } },
        orderBy: { resumeAt: 'asc' },
        take: RUNS_PER_TICK,
        select: { id: true },
      }),
    );
    let steps = 0;
    for (const { id } of due) {
      // A definition has at most 20 steps; the bound only guards against a bug looping forever.
      for (let i = 0; i < 25; i++) {
        const r = await this.advance(organizationId, id, now);
        if (r.ran) steps++;
        if (r.outcome === 'stop') break;
      }
    }
    return steps;
  }

  /** Runs the run's next step. */
  private async advance(organizationId: string, runId: string, now: Date): Promise<{ outcome: Outcome; ran: boolean }> {
    const box: { email?: EmailJob; at?: { index: number; type: string } } = {};
    try {
      const outcome = await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM workflow_runs WHERE id = ${runId}::uuid AND organization_id = ${organizationId}::uuid
            AND status = 'RUNNING' AND resume_at <= ${now} FOR UPDATE SKIP LOCKED`;
        if (!locked.length) return null;
        const run = await tx.workflowRun.findUniqueOrThrow({
          where: { id: runId },
          include: {
            workflow: { select: { id: true, name: true, status: true } },
            wfVersion: { select: { definition: true } },
            event: { select: { type: true, data: true } },
          },
        });
        if (run.workflow.status !== 'ACTIVE') {
          await this.finish(tx, runId, 'CANCELLED', now, `The workflow was ${run.workflow.status === 'PAUSED' ? 'paused' : 'archived'}`);
          return 'stop' as const;
        }
        const def = run.wfVersion.definition as unknown as Definition;
        const step = def.steps[run.stepIndex];
        if (!step) {
          await this.finish(tx, runId, 'SUCCEEDED', now, null);
          return 'stop' as const;
        }
        box.at = { index: run.stepIndex, type: step.type };
        const prior = await tx.workflowStepRun.findUnique({
          where: { organizationId_runId_index: { organizationId, runId, index: run.stepIndex } },
        });
        const ctx = { organizationId, runId, workflowId: run.workflow.id, workflowName: run.workflow.name, leadId: run.leadId };
        const eventData = run.event.data as Record<string, unknown>;

        if (step.type === 'notify') {
          if (prior?.status === 'RUNNING') {
            // The process stopped while sending. It may or may not have gone out, so it is not tried again.
            await tx.workflowStepRun.update({
              where: { id: prior.id },
              data: {
                status: 'FAILED',
                error: 'Stopped while sending. Not tried again, so the email is never sent twice.',
                finishedAt: now,
              },
            });
            await this.finish(tx, runId, 'FAILED', now, 'Stopped while sending an email');
            return 'stop' as const;
          }
          const target = await this.notifyTarget(tx, ctx, step);
          if ('skip' in target) {
            await this.record(tx, ctx, run.stepIndex, step.type, { status: 'SKIPPED', detail: { reason: target.skip } }, now, prior);
            await this.next(tx, runId, run.stepIndex + 1, now);
            return 'next' as const;
          }
          // Claimed before sending: the claim is saved even if the send never returns.
          await this.claim(tx, ctx, run.stepIndex, step.type, now, prior);
          // A lease: no other tick touches the run while this one sends. If the process dies, the
          // run comes back after the lease and the claim above shows the email may have gone out.
          await tx.workflowRun.update({ where: { id: runId }, data: { resumeAt: new Date(now.getTime() + SEND_LEASE_MINUTES * 60_000) } });
          box.email = { ...target, index: run.stepIndex, workflowId: run.workflow.id, workflowName: run.workflow.name, leadId: run.leadId };
          return 'send' as const;
        }

        if (step.type === 'delay') {
          const until = new Date(now.getTime() + step.minutes * 60_000);
          await this.record(tx, ctx, run.stepIndex, step.type, { status: 'SUCCEEDED', detail: { until: until.toISOString() } }, now, prior);
          await this.next(tx, runId, run.stepIndex + 1, until);
          return 'stop' as const;
        }

        if (step.type === 'condition') {
          const facts = await this.facts(tx, organizationId, run.leadId, eventData, run.event.type);
          const checks = step.all.map((c) => ({ ...c, actual: facts ? facts[c.field] : null, passed: !!facts && evaluate(c, facts) }));
          const passed = !!facts && checks.every((c) => c.passed);
          await this.record(
            tx,
            ctx,
            run.stepIndex,
            step.type,
            { status: 'SUCCEEDED', detail: { passed, checks, ...(facts ? {} : { reason: 'The lead no longer exists or was merged' }) } },
            now,
            prior,
          );
          if (!passed) {
            await this.finish(tx, runId, 'SUCCEEDED', now, null, 'Stopped: the conditions were not met');
            return 'stop' as const;
          }
          await this.next(tx, runId, run.stepIndex + 1, now);
          return 'next' as const;
        }

        const result = await this.act(tx, ctx, step, now);
        await this.record(tx, ctx, run.stepIndex, step.type, result, now, prior);
        await this.next(tx, runId, run.stepIndex + 1, now);
        return 'next' as const;
      });

      if (outcome === null) return { outcome: 'stop', ran: false };
      if (outcome !== 'send') return { outcome, ran: true };
      const e = box.email!;
      const sent = await this.mailer.send(e.mail);
      await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
        const ctx = { organizationId, runId, workflowId: e.workflowId, workflowName: e.workflowName, leadId: e.leadId };
        await tx.workflowStepRun.update({
          where: { organizationId_runId_index: { organizationId, runId, index: e.index } },
          data: {
            status: 'SUCCEEDED',
            error: null,
            finishedAt: new Date(),
            detail: { to: e.memberId, toName: e.memberName, subject: e.mail.subject, delivered: sent.delivered },
          },
        });
        if (e.leadId)
          await this.timeline(
            tx,
            ctx,
            `Emailed ${e.memberName}: ${e.mail.subject}${sent.delivered ? '' : ' (email is not connected, so it was not delivered)'}`,
            {},
          );
        await this.audit.record(
          tx,
          SYSTEM(organizationId),
          {
            action: 'workflow.email_sent',
            entityType: 'workflow_run',
            entityId: runId,
            after: { to: e.memberId, delivered: sent.delivered },
          },
          'SYSTEM',
        );
        await this.next(tx, runId, e.index + 1, now);
      });
      return { outcome: 'next', ran: true };
    } catch (err) {
      if (!box.at) throw err;
      const step = box.at;
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Workflow step ${step.index + 1} (${step.type}) failed: ${message}`);
      await this.fail(organizationId, runId, step.index, step.type, message.slice(0, 500), now);
      return { outcome: 'stop', ran: true };
    }
  }

  /** The step failed and its changes were rolled back: count the attempt, then wait and retry, or fail the run. */
  private async fail(organizationId: string, runId: string, index: number, type: string, message: string, now: Date) {
    await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const run = await tx.workflowRun.findFirst({ where: { id: runId, organizationId, status: 'RUNNING', stepIndex: index } });
      if (!run) return;
      const prior = await tx.workflowStepRun.findUnique({ where: { organizationId_runId_index: { organizationId, runId, index } } });
      // A claimed email already counted its attempt when it was claimed.
      const attempts = prior ? (prior.status === 'RUNNING' ? prior.attempts : prior.attempts + 1) : 1;
      if (prior) {
        await tx.workflowStepRun.update({ where: { id: prior.id }, data: { status: 'FAILED', attempts, error: message, finishedAt: now } });
      } else {
        await tx.workflowStepRun.create({
          data: { organizationId, runId, index, type, status: 'FAILED', attempts, error: message, finishedAt: now },
        });
      }
      if (attempts >= MAX_ATTEMPTS) {
        await this.finish(tx, runId, 'FAILED', now, message);
        await this.audit.record(
          tx,
          SYSTEM(organizationId),
          { action: 'workflow.run_failed', entityType: 'workflow_run', entityId: runId, after: { step: index + 1, type, error: message } },
          'SYSTEM',
        );
      } else {
        const wait = BACKOFF_MINUTES[attempts - 1] ?? BACKOFF_MINUTES[BACKOFF_MINUTES.length - 1];
        await tx.workflowRun.update({
          where: { id: runId },
          data: { resumeAt: new Date(now.getTime() + wait * 60_000), lastError: message },
        });
      }
    });
  }

  private next(tx: Tx, runId: string, stepIndex: number, resumeAt: Date) {
    return tx.workflowRun.update({ where: { id: runId }, data: { stepIndex, resumeAt, lastError: null } });
  }

  private finish(tx: Tx, runId: string, status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED', now: Date, error: string | null, note?: string) {
    return tx.workflowRun.update({
      where: { id: runId },
      data: { status, finishedAt: now, resumeAt: null, lastError: error ?? note ?? null },
    });
  }

  private async record(
    tx: Tx,
    ctx: { organizationId: string; runId: string },
    index: number,
    type: string,
    r: StepResult,
    now: Date,
    prior: { id: string; attempts: number } | null,
  ) {
    const detail = r.detail as Prisma.InputJsonValue;
    if (prior) {
      await tx.workflowStepRun.update({
        where: { id: prior.id },
        data: { status: r.status, detail, error: null, attempts: prior.attempts + 1, finishedAt: now },
      });
    } else {
      await tx.workflowStepRun.create({
        data: { organizationId: ctx.organizationId, runId: ctx.runId, index, type, status: r.status, detail, finishedAt: now },
      });
    }
  }

  private async claim(
    tx: Tx,
    ctx: { organizationId: string; runId: string },
    index: number,
    type: string,
    now: Date,
    prior: { id: string; attempts: number } | null,
  ) {
    if (prior) {
      await tx.workflowStepRun.update({
        where: { id: prior.id },
        data: { status: 'RUNNING', attempts: prior.attempts + 1, error: null, startedAt: now, finishedAt: null },
      });
    } else {
      await tx.workflowStepRun.create({
        data: { organizationId: ctx.organizationId, runId: ctx.runId, index, type, status: 'RUNNING', startedAt: now },
      });
    }
  }

  /** The lead as conditions and messages see it now. Null when it no longer exists or was merged. */
  private async lead(tx: Tx, organizationId: string, leadId: string | null) {
    if (!leadId) return null;
    return tx.lead.findFirst({
      where: { id: leadId, organizationId, mergedIntoId: null },
      select: {
        id: true,
        source: true,
        projectId: true,
        ownerId: true,
        stage: { select: { key: true, name: true, category: true } },
        project: { select: { name: true } },
        owner: { select: { status: true, user: { select: { fullName: true, email: true } } } },
        contact: { select: { fullName: true } },
      },
    });
  }

  private async facts(
    tx: Tx,
    organizationId: string,
    leadId: string | null,
    data: Record<string, unknown>,
    trigger: string,
  ): Promise<Facts | null> {
    const lead = await this.lead(tx, organizationId, leadId);
    if (!lead) return null;
    const ev = (k: string) => (typeof data[k] === 'string' ? data[k] : null);
    return {
      'lead.source': lead.source,
      'lead.project': lead.projectId,
      'lead.stage': lead.stage.key,
      'lead.owner': lead.ownerId,
      'event.from_stage': trigger === 'lead.stage_changed' ? ev('from') : null,
      'event.to_stage': trigger === 'lead.stage_changed' ? ev('to') : null,
      'event.interest': trigger === 'site_visit.completed' ? ev('interest') : null,
    };
  }

  private placeholders(lead: NonNullable<Awaited<ReturnType<WorkflowEngine['lead']>>>, workflowName: string) {
    return {
      lead_name: lead.contact.fullName,
      project: lead.project?.name ?? 'no project',
      stage: lead.stage.name,
      owner: lead.owner?.user.fullName ?? 'nobody',
      source: SOURCE_LABELS[lead.source] ?? lead.source,
      workflow: workflowName,
    };
  }

  /** The active member a task or email goes to, or why there is nobody. */
  private async recipient(tx: Tx, organizationId: string, r: Recipient, ownerId: string | null): Promise<Who> {
    const id = r.to === 'owner' ? ownerId : r.memberId;
    if (!id) return { skip: 'The lead has no owner' };
    const m = await tx.membership.findFirst({
      where: { id, organizationId },
      select: { id: true, status: true, user: { select: { fullName: true, email: true } } },
    });
    if (!m || m.status !== 'ACTIVE') return { skip: 'The member is no longer active' };
    return { id: m.id, name: m.user.fullName, email: m.user.email };
  }

  private async notifyTarget(
    tx: Tx,
    ctx: { organizationId: string; workflowName: string; leadId: string | null },
    step: Extract<Step, { type: 'notify' }>,
  ): Promise<NotifyTarget> {
    const lead = await this.lead(tx, ctx.organizationId, ctx.leadId);
    if (!lead) return { skip: 'The lead no longer exists or was merged' };
    const to = await this.recipient(tx, ctx.organizationId, step.recipient, lead.ownerId);
    if ('skip' in to) return to;
    const values = this.placeholders(lead, ctx.workflowName);
    return {
      memberId: to.id,
      memberName: to.name,
      mail: {
        to: to.email,
        subject: fill(step.subject, values).slice(0, 200),
        text: `${fill(step.message, values)}\n\nSent by the workflow "${ctx.workflowName}".`,
      },
    };
  }

  /** Runs a task or note action inside the step's transaction. */
  private async act(
    tx: Tx,
    ctx: { organizationId: string; runId: string; workflowId: string; workflowName: string; leadId: string | null },
    step: Step,
    now: Date,
  ): Promise<StepResult> {
    // Locks the lead so the action sees and changes it consistently.
    if (ctx.leadId)
      await tx.$queryRaw`SELECT id FROM leads WHERE id = ${ctx.leadId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const lead = await this.lead(tx, ctx.organizationId, ctx.leadId);
    if (!lead) return { status: 'SKIPPED', detail: { reason: 'The lead no longer exists or was merged' } };
    const values = this.placeholders(lead, ctx.workflowName);
    if (step.type === 'create_task') {
      if (lead.stage.category !== 'OPEN') return { status: 'SKIPPED', detail: { reason: `The lead is closed (${lead.stage.name})` } };
      const to = await this.recipient(tx, ctx.organizationId, step.assignTo, lead.ownerId);
      if ('skip' in to) return { status: 'SKIPPED', detail: { reason: to.skip } };
      const title = fill(step.title, values).slice(0, 200);
      const task = await tx.task.create({
        data: {
          organizationId: ctx.organizationId,
          title,
          description: step.description ? fill(step.description, values).slice(0, 2000) : `Created by the workflow "${ctx.workflowName}".`,
          type: step.taskType,
          priority: step.priority,
          origin: 'SYSTEM',
          dueAt: new Date(now.getTime() + step.dueInMinutes * 60_000),
          assigneeId: to.id,
          leadId: lead.id,
        },
        select: { id: true },
      });
      await refreshNextFollowUp(tx, ctx, lead.id);
      await this.timeline(tx, ctx, `Created the task "${title}" for ${to.name}`, { taskId: task.id });
      await this.audit.record(
        tx,
        SYSTEM(ctx.organizationId),
        {
          action: 'workflow.task_created',
          entityType: 'task',
          entityId: task.id,
          after: { runId: ctx.runId, leadId: lead.id, assigneeId: to.id, title },
        },
        'SYSTEM',
      );
      return { status: 'SUCCEEDED', detail: { taskId: task.id, title, assigneeId: to.id, assigneeName: to.name } };
    }
    if (step.type === 'add_note') {
      const text = fill(step.text, values).slice(0, 2000);
      await this.timeline(tx, ctx, text, { note: true });
      await this.audit.record(
        tx,
        SYSTEM(ctx.organizationId),
        { action: 'workflow.note_added', entityType: 'lead', entityId: lead.id, after: { runId: ctx.runId } },
        'SYSTEM',
      );
      return { status: 'SUCCEEDED', detail: { text } };
    }
    throw new Error(`Step type ${step.type} is not an action`);
  }

  private timeline(
    tx: Tx,
    ctx: { organizationId: string; runId: string; workflowId: string; workflowName: string; leadId: string | null },
    body: string,
    extra: Record<string, unknown>,
  ) {
    return tx.leadActivity.create({
      data: {
        organizationId: ctx.organizationId,
        leadId: ctx.leadId!,
        type: 'WORKFLOW',
        origin: 'SYSTEM',
        actorId: null,
        body,
        data: { workflowId: ctx.workflowId, workflowName: ctx.workflowName, runId: ctx.runId, ...extra },
      },
    });
  }
}
