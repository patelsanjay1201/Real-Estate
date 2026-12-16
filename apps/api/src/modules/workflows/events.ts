import type { Prisma } from '@reos/db';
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

export interface DomainEventInput {
  organizationId: string;
  type: TriggerType;
  leadId: string;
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
      data: e.data as Prisma.InputJsonValue,
      actorId: e.actorId,
    },
  });
}
