import type { DataOrigin, LeadSource } from '@reos/db';
import { businessRule } from '../../common/errors';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import type { AuditActor, AuditService } from '../audit/audit.service';
import { assignByRules } from '../assignment/assignment-engine';
import { emitEvent } from '../workflows/events';
import { LEAD_INCLUDE, type LeadRow } from './lead-include';
import { recordTouch, type TouchEvent } from './lead-touches';

/** Who is entering the lead: a member (manual entry) or the system (capture from a form, portal or import). */
export interface EntryActor extends AuditActor {
  organizationId: string;
  /** The member entering it, or null for the system. */
  membershipId: string | null;
}

export interface LeadEntry {
  contact: {
    fullName: string;
    /** Already normalised to E.164. */
    phone: string;
    altPhone?: string;
    email?: string;
    city?: string;
    callOptIn?: boolean;
    whatsappOptIn?: boolean;
    smsOptIn?: boolean;
    emailOptIn?: boolean;
    dnd?: boolean;
    consentSource?: string;
  };
  source: LeadSource;
  sourceDetail?: string | null;
  campaign?: string | null;
  /** A campaign record a person picked (ADR 0034), already checked to belong to the organization. */
  campaignId?: string | null;
  /** Already checked to belong to the organization. */
  projectId: string | null;
  preferredUnitTypeId?: string | null;
  budgetMinMinor?: bigint | null;
  budgetMaxMinor?: bigint | null;
  bedrooms?: number | null;
  requirements?: string | null;
  /** Null lets the organization's assignment rules choose; it stays unassigned if none match. */
  ownerId: string | null;
  /** Owner when no assignment rule matches (manual entry routed to the rules); otherwise the lead stays unassigned. */
  fallbackOwnerId?: string | null;
  origin: DataOrigin;
  /** Extra attribution kept on the CREATED or REPEAT_INQUIRY timeline entry (UTM tags, page, intake id). */
  attribution?: Record<string, string | null>;
  /** The event that brought the inquiry; it keys the lead touch (ADR 0033), so a resent event adds none. */
  touch: TouchEvent;
}

export type EntryResult = { kind: 'created'; lead: LeadRow; newContact: boolean } | { kind: 'repeat'; leadId: string };

/**
 * The one place a lead is born. The phone number identifies the person: a known number reuses the
 * existing contact. If that person already has an open lead for the same project, no new lead is
 * made; the inquiry is logged on the existing lead as a repeat, so its original source and campaign
 * stay intact. Runs inside the caller's tenant transaction.
 */
export async function enterLead(tx: Tx, audit: AuditService, actor: EntryActor, e: LeadEntry): Promise<EntryResult> {
  const org = actor.organizationId;
  const c = e.contact;
  const anyOptIn = !!(c.whatsappOptIn || c.smsOptIn || c.emailOptIn);
  const byPhone = await tx.contact.findUnique({ where: { organizationId_phone: { organizationId: org, phone: c.phone } } });
  // A contact merged into another person sends new inquiries to that person.
  const existing = byPhone?.mergedIntoId
    ? await tx.contact.findUniqueOrThrow({ where: { organizationId_id: { organizationId: org, id: byPhone.mergedIntoId } } })
    : byPhone;
  const contact =
    existing ??
    (await tx.contact.create({
      data: {
        organizationId: org,
        fullName: c.fullName,
        phone: c.phone,
        email: c.email?.toLowerCase(),
        altPhone: c.altPhone,
        city: c.city,
        callOptIn: c.callOptIn ?? true,
        whatsappOptIn: c.whatsappOptIn ?? false,
        smsOptIn: c.smsOptIn ?? false,
        emailOptIn: c.emailOptIn ?? false,
        dnd: c.dnd ?? false,
        consentSource: c.consentSource ?? (anyOptIn ? `${e.source.toLowerCase()} lead entry` : undefined),
        consentAt: anyOptIn ? new Date() : undefined,
      },
    }));
  // A known person keeps their profile; only a missing email is filled in.
  if (existing && !existing.email && c.email) {
    await tx.contact.update({ where: { id: existing.id }, data: { email: c.email.toLowerCase(), version: { increment: 1 } } });
  }
  const actorType = actor.membershipId ? 'USER' : 'SYSTEM';

  if (existing) {
    const open = await tx.lead.findFirst({
      where: { organizationId: org, contactId: contact.id, projectId: e.projectId, stage: { category: 'OPEN' } },
    });
    if (open) {
      const repeat = await tx.leadActivity.create({
        data: {
          organizationId: org,
          leadId: open.id,
          type: 'REPEAT_INQUIRY',
          origin: e.origin,
          actorId: actor.membershipId,
          body: e.requirements ?? null,
          data: { source: e.source, sourceDetail: e.sourceDetail ?? null, campaign: e.campaign ?? null, ...e.attribution },
        },
        select: { id: true },
      });
      await recordTouch(tx, {
        organizationId: org,
        leadId: open.id,
        contactId: open.contactId,
        kind: 'REPEAT_INQUIRY',
        occurredAt: e.touch.occurredAt ?? new Date(),
        source: e.source,
        sourceDetail: e.sourceDetail ?? null,
        campaignText: e.campaign ?? null,
        attribution: e.attribution,
        event: e.touch,
        activityId: repeat.id,
        intakeSourceId: e.touch.intakeSourceId ?? null,
        campaignId: e.campaignId ?? null,
      });
      await tx.lead.update({ where: { id: open.id }, data: { lastInteractionAt: new Date() } });
      await audit.record(
        tx,
        actor,
        { action: 'lead.repeat_inquiry', entityType: 'lead', entityId: open.id, after: { source: e.source, campaign: e.campaign } },
        actorType,
      );
      return { kind: 'repeat', leadId: open.id };
    }
  }

  const firstStage = await tx.pipelineStage.findFirst({
    where: { organizationId: org, category: 'OPEN', systemControlled: false, active: true },
    orderBy: { position: 'asc' },
  });
  if (!firstStage) throw businessRule('NO_PIPELINE', 'The organization has no pipeline stages configured');
  const byRule = e.ownerId ? null : await assignByRules(tx, org, { source: e.source, projectId: e.projectId });
  const ownerId = e.ownerId ?? byRule?.memberId ?? e.fallbackOwnerId ?? null;
  const lead = await tx.lead.create({
    data: {
      organizationId: org,
      contactId: contact.id,
      source: e.source,
      sourceDetail: e.sourceDetail,
      campaign: e.campaign,
      projectId: e.projectId,
      preferredUnitTypeId: e.preferredUnitTypeId ?? null,
      budgetMinMinor: e.budgetMinMinor,
      budgetMaxMinor: e.budgetMaxMinor,
      bedrooms: e.bedrooms,
      requirements: e.requirements,
      ownerId,
      stageId: firstStage.id,
      createdById: actor.membershipId,
    },
    include: LEAD_INCLUDE,
  });
  const created = await tx.leadActivity.create({
    data: {
      organizationId: org,
      leadId: lead.id,
      type: 'CREATED',
      origin: e.origin,
      actorId: actor.membershipId,
      data: { source: e.source, campaign: e.campaign ?? null, ownerId, repeatContact: !!existing, ...e.attribution },
    },
    select: { id: true },
  });
  await recordTouch(tx, {
    organizationId: org,
    leadId: lead.id,
    contactId: contact.id,
    kind: 'NEW_LEAD',
    occurredAt: e.touch.occurredAt ?? new Date(),
    source: e.source,
    sourceDetail: e.sourceDetail ?? null,
    campaignText: e.campaign ?? null,
    attribution: e.attribution,
    event: e.touch,
    activityId: created.id,
    intakeSourceId: e.touch.intakeSourceId ?? null,
    campaignId: e.campaignId ?? null,
  });
  await audit.record(
    tx,
    actor,
    {
      action: 'lead.created',
      entityType: 'lead',
      entityId: lead.id,
      after: {
        source: e.source,
        campaign: e.campaign,
        projectId: e.projectId,
        ownerId,
        contactId: contact.id,
        newContact: !existing,
      },
    },
    actorType,
  );
  if (byRule) {
    await tx.leadActivity.create({
      data: {
        organizationId: org,
        leadId: lead.id,
        type: 'ASSIGNED',
        origin: 'SYSTEM',
        actorId: null,
        body: null,
        data: {
          from: null,
          to: byRule.memberId,
          fromName: null,
          toName: byRule.memberName,
          ruleId: byRule.ruleId,
          ruleName: byRule.ruleName,
        },
      },
    });
    await audit.record(
      tx,
      actor,
      {
        action: 'lead.assigned',
        entityType: 'lead',
        entityId: lead.id,
        before: { ownerId: null },
        after: { ownerId, ruleId: byRule.ruleId },
      },
      'SYSTEM',
    );
  }
  await emitEvent(tx, {
    organizationId: org,
    type: 'lead.created',
    leadId: lead.id,
    entityType: 'lead',
    entityId: lead.id,
    data: { source: e.source, projectId: e.projectId, ownerId },
    actorId: actor.membershipId,
  });
  return { kind: 'created', lead, newContact: !existing };
}
