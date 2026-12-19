import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mailer, type OutboundEmail } from '../../infrastructure/mail/mailer';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { assignByRules } from '../assignment/assignment-engine';
import { AuditService } from '../audit/audit.service';
import { moveLeadTasks } from '../tasks/follow-ups';
import { slaSettings, startResponseSla, type SlaSettings } from './sla-clock';
import { addWorkingMinutes } from './working-time';
import { emitEvent } from '../workflows/events';
import type { TenantContext } from '../../common/tenant-context';

/** Escalation steps once a first-response deadline has passed. */
export const SLA_STEPS = { 1: 'OWNER_REMINDED', 2: 'MANAGERS_ALERTED', 3: 'REASSIGNED' } as const;

export interface SweepResult {
  organizations: number;
  escalated: number;
  emails: number;
}

interface Person {
  id: string;
  fullName: string;
  email: string;
}

const BATCH = 100;

/**
 * Walks leads whose response deadline (or next escalation step) has passed and escalates them one
 * step at a time: remind the owner, alert managers, then, if the organization allows it, hand the lead
 * to someone else through the assignment rules. Each lead's step is committed before any email goes
 * out, so a crash or a second worker never repeats a step (an email may be lost, never doubled).
 */
@Injectable()
export class SlaService {
  private readonly logger = new Logger('SlaService');
  private readonly webOrigin: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
    config: ConfigService,
  ) {
    this.webOrigin = config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000';
  }

  async sweep(now = new Date()): Promise<SweepResult> {
    const orgs = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string }[]>`SELECT organization_id FROM organizations_with_sla_due(${now}::timestamptz)`,
    );
    const result: SweepResult = { organizations: orgs.length, escalated: 0, emails: 0 };
    for (const { organization_id: organizationId } of orgs) {
      try {
        const { escalated, mail } = await this.sweepOrganization(organizationId, now);
        result.escalated += escalated;
        for (const m of mail) {
          const sent = await this.mailer.send(m).catch((e: unknown) => {
            this.logger.warn(`SLA email failed: ${e instanceof Error ? e.message : String(e)}`);
            return { delivered: false };
          });
          if (sent.delivered) result.emails++;
        }
      } catch (e) {
        // One organization's failure must not stop the others; the leads stay due and are retried next sweep.
        this.logger.error(`SLA sweep failed for an organization: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return result;
  }

  private sweepOrganization(organizationId: string, now: Date) {
    return this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM leads
        WHERE organization_id = ${organizationId}::uuid AND sla_next_at <= ${now}::timestamptz
        ORDER BY sla_next_at
        LIMIT ${BATCH}
        FOR UPDATE SKIP LOCKED`;
      const settings = await slaSettings(tx, organizationId);
      const mail: OutboundEmail[] = [];
      let escalated = 0;
      for (const { id } of due) {
        const out = await this.escalate(tx, organizationId, id, now, settings);
        if (out) {
          escalated++;
          mail.push(...out);
        }
      }
      return { escalated, mail };
    });
  }

  private async escalate(tx: Tx, organizationId: string, leadId: string, now: Date, s: SlaSettings): Promise<OutboundEmail[] | null> {
    const lead = await tx.lead.findFirstOrThrow({
      where: { id: leadId, organizationId },
      include: {
        contact: { select: { fullName: true } },
        stage: { select: { category: true } },
        owner: { select: { id: true, status: true, user: { select: { fullName: true, email: true } } } },
      },
    });
    if (lead.stage.category !== 'OPEN' || lead.respondedAt || !lead.responseDueAt) {
      await tx.lead.update({ where: { id: leadId }, data: { slaNextAt: null } });
      return null;
    }
    const level = lead.slaLevel + 1;
    const owner: Person | null =
      lead.owner && lead.owner.status === 'ACTIVE'
        ? { id: lead.owner.id, fullName: lead.owner.user.fullName, email: lead.owner.user.email }
        : null;
    const link = `${this.webOrigin}/leads/${lead.id}`;
    const name = lead.contact.fullName;
    const dueText = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: s.timezone }).format(
      lead.responseDueAt,
    );

    let notified: Person[] = [];
    let mail: OutboundEmail[] = [];
    let next: Date | null = null;
    let reassignedTo: { id: string; name: string; rule: string } | null = null;

    if (level === 1) {
      notified = owner ? [owner] : await this.managers(tx, organizationId, null);
      mail = notified.map((p) => ({
        to: p.email,
        subject: `Overdue: first call to ${name}`,
        text: owner
          ? `${name} is waiting for a first call. It was due by ${dueText}.\n\nOpen the lead: ${link}`
          : `${name} has no owner and nobody has called yet. A first call was due by ${dueText}.\n\nOpen the lead: ${link}`,
      }));
      next = addWorkingMinutes(now, s.escalateMinutes, s);
    } else if (level === 2) {
      notified = (await this.managers(tx, organizationId, owner?.id ?? null)).filter((p) => p.id !== owner?.id);
      mail = notified.map((p) => ({
        to: p.email,
        subject: `Escalation: ${name} still not contacted`,
        text: `${owner ? `${owner.fullName} has` : 'Nobody has'} not called ${name} yet. A first call was due by ${dueText}, and a reminder has already gone out.\n\nOpen the lead: ${link}`,
      }));
      next = s.autoReassign ? addWorkingMinutes(now, s.escalateMinutes, s) : null;
    } else {
      const pick = await assignByRules(tx, organizationId, { source: lead.source, projectId: lead.projectId }, owner ? [owner.id] : []);
      if (pick) {
        reassignedTo = { id: pick.memberId, name: pick.memberName, rule: pick.ruleName };
        await tx.lead.update({ where: { id: leadId }, data: { ownerId: pick.memberId, version: { increment: 1 } } });
        await tx.leadActivity.create({
          data: {
            organizationId,
            leadId,
            type: 'ASSIGNED',
            origin: 'SYSTEM',
            data: {
              from: lead.ownerId,
              to: pick.memberId,
              fromName: lead.owner?.user.fullName ?? null,
              toName: pick.memberName,
              ruleId: pick.ruleId,
              ruleName: pick.ruleName,
              reason: 'RESPONSE_SLA',
            },
          },
        });
        await this.audit.record(
          tx,
          { organizationId },
          {
            action: 'lead.assigned',
            entityType: 'lead',
            entityId: leadId,
            before: { ownerId: lead.ownerId },
            after: { ownerId: pick.memberId, ruleId: pick.ruleId, reason: 'RESPONSE_SLA' },
          },
          'SYSTEM',
        );
        await emitEvent(tx, {
          organizationId,
          type: 'lead.assigned',
          leadId,
          entityType: 'lead',
          entityId: leadId,
          data: { from: lead.ownerId, to: pick.memberId },
          actorId: null,
        });
        await moveLeadTasks(tx, { organizationId }, leadId, lead.ownerId, pick.memberId);
        const newOwner = await tx.membership.findUniqueOrThrow({
          where: { id: pick.memberId },
          select: { user: { select: { email: true } } },
        });
        mail = [
          {
            to: newOwner.user.email,
            subject: `New lead for you: ${name}`,
            text: `${name} was handed to you because nobody called them in time. Please call them now.\n\nOpen the lead: ${link}`,
          },
        ];
        notified = [{ id: pick.memberId, fullName: pick.memberName, email: newOwner.user.email }];
      }
    }

    await tx.leadActivity.create({
      data: {
        organizationId,
        leadId,
        type: 'SLA_ESCALATED',
        origin: 'SYSTEM',
        data: {
          level,
          step: level === 3 && !reassignedTo ? 'NOBODY_TO_REASSIGN' : SLA_STEPS[level as 1 | 2 | 3],
          dueAt: lead.responseDueAt.toISOString(),
          notified: notified.map((p) => p.fullName),
          reassignedTo: reassignedTo?.name ?? null,
        },
      },
    });
    await this.audit.record(
      tx,
      { organizationId },
      {
        action: 'lead.sla_escalated',
        entityType: 'lead',
        entityId: leadId,
        after: { level, notified: notified.map((p) => p.id), reassignedTo: reassignedTo?.id ?? null },
      },
      'SYSTEM',
    );
    if (reassignedTo) {
      // The new owner starts with a fresh deadline.
      await startResponseSla(tx, organizationId, leadId, now);
    } else {
      await tx.lead.update({ where: { id: leadId }, data: { slaLevel: level, slaNextAt: next } });
    }
    return mail;
  }

  /**
   * Who hears about a missed deadline: the managers of the owner's teams, or, when there are none,
   * active members who can assign leads across a company or the whole organization.
   */
  /**
   * Shows what escalation looks like without waiting for a real deadline to pass (fix list F-21):
   * one email, marked as a test, to the person asking, with the reminder and alert texts and who
   * would get each. No lead changes and nobody else is emailed.
   */
  async sendTest(ctx: TenantContext) {
    const prepared = await this.db.tenant(ctx, async (tx) => {
      const s = await slaSettings(tx, ctx.organizationId);
      const me = await tx.membership.findFirstOrThrow({
        where: { id: ctx.membershipId, organizationId: ctx.organizationId },
        select: { user: { select: { fullName: true, email: true } } },
      });
      const managers = (await this.managers(tx, ctx.organizationId, ctx.membershipId)).filter((p) => p.id !== ctx.membershipId);
      const names = managers.map((p) => p.fullName);
      const example = 'Example Buyer';
      const text = [
        'This is a test. No lead is overdue and nobody else received this email.',
        '',
        `When a lead from a lead source is not called within ${s.responseMinutes} working minutes:`,
        '',
        `1. The owner gets "Overdue: first call to ${example}":`,
        `   ${example} is waiting for a first call. It was due by <deadline>. Open the lead: <link>`,
        '',
        `2. ${s.escalateMinutes} working minutes later, ${names.length ? names.join(', ') : 'nobody (no team manager or organization-wide lead manager is set up)'} would get "Escalation: ${example} still not contacted".`,
        '',
        s.autoReassign
          ? `3. After another ${s.escalateMinutes} working minutes, the lead is handed to someone else through the lead assignment rules.`
          : '3. Leads are not handed to someone else automatically (switched off in the response settings).',
        '',
        `Response settings: ${this.webOrigin}/assignment-rules`,
      ].join('\n');
      await this.audit.record(tx, ctx, {
        action: 'sla.test_sent',
        entityType: 'organization',
        entityId: ctx.organizationId,
        after: { managers: managers.map((p) => p.id) },
      });
      return { mail: { to: me.user.email, subject: '[Test] Overdue first call: what escalation looks like', text }, managers: names, s };
    });
    const sent = await this.mailer.send(prepared.mail).catch((e: unknown) => {
      this.logger.warn(`SLA test email failed: ${e instanceof Error ? e.message : String(e)}`);
      return { delivered: false };
    });
    return {
      sentTo: prepared.mail.to,
      delivered: sent.delivered,
      managers: prepared.managers,
      responseMinutes: prepared.s.responseMinutes,
      escalateMinutes: prepared.s.escalateMinutes,
      autoReassign: prepared.s.autoReassign,
    };
  }

  private async managers(tx: Tx, organizationId: string, ownerId: string | null): Promise<Person[]> {
    const select = { id: true, user: { select: { fullName: true, email: true } } } as const;
    const toPerson = (m: { id: string; user: { fullName: string; email: string } }): Person => ({
      id: m.id,
      fullName: m.user.fullName,
      email: m.user.email,
    });
    if (ownerId) {
      const teamManagers = await tx.membership.findMany({
        where: { organizationId, status: 'ACTIVE', managedTeams: { some: { members: { some: { membershipId: ownerId } } } } },
        select,
      });
      if (teamManagers.length) return teamManagers.map(toPerson);
    }
    const leads = await tx.membership.findMany({
      where: {
        organizationId,
        status: 'ACTIVE',
        roles: { some: { role: { scope: { in: ['ORGANIZATION', 'COMPANY'] }, permissions: { some: { permissionKey: 'lead:assign' } } } } },
      },
      select,
      orderBy: { createdAt: 'asc' },
    });
    return leads.map(toPerson);
  }
}
