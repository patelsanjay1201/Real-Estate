import type { Tx } from '../../infrastructure/prisma/prisma.service';

/** The events a workflow can start from (ADR 0027). Each is written by the module that makes the change. */
export const TRIGGERS = {
  'lead.created': 'A new lead arrives',
  'lead.stage_changed': 'A lead moves to another stage',
  'lead.assigned': 'A lead gets a new owner',
  'site_visit.completed': 'A site visit is completed',
} as const;
export type TriggerType = keyof typeof TRIGGERS;
export const TRIGGER_TYPES = Object.keys(TRIGGERS) as TriggerType[];

/**
 * Events recorded for reports (campaign results from Milestone M1) and, later, the workflow builder.
 * They are not yet offered as workflow triggers; the engine marks them dispatched and starts nothing.
 */
export const RECORDED_EVENTS = {
  'booking.confirmed': 'A booking is approved',
  'booking.cancelled': 'A confirmed booking is cancelled',
  'payment.confirmed': 'A payment is confirmed',
  'refund.paid': 'A refund is paid out',
  'partner.lead_registered': 'A channel partner registers a customer',
  'partner.commission_created': 'A partner commission is drafted for a confirmed booking',
  'ticket.created': 'A support ticket is raised',
  'ticket.sla_breached': 'A support ticket misses its response or resolution deadline',
  'ticket.resolved': 'A support ticket is resolved',
  'social_post.published': 'A scheduled post is published on every account',
} as const;
export type RecordedEventType = keyof typeof RECORDED_EVENTS;

export interface DomainEventInput {
  organizationId: string;
  type: TriggerType | RecordedEventType;
  /** The lead it concerns, if any (campaign and post events have none). */
  leadId: string | null;
  entityType: string;
  entityId: string;
  /** Ids and keys only: no names, phone numbers or emails. */
  data: Record<string, string | number | boolean | null>;
  actorId: string | null;
}

/**
 * Writes the event to the outbox inside the caller's transaction, so it exists exactly when the
 * change does. The workflow engine picks it up within seconds.
 */
export async function emitEvent(tx: Tx, e: DomainEventInput): Promise<void> {
  await tx.domainEvent.createMany({
    data: {
      organizationId: e.organizationId,
      type: e.type,
      leadId: e.leadId,
      entityType: e.entityType,
      entityId: e.entityId,
      data: e.data,
      actorId: e.actorId,
    },
  });
}
