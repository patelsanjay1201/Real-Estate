import { Injectable } from '@nestjs/common';
import { ActorType, Prisma } from '@reos/db';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
export interface AuditActor {
  organizationId: string | null;
  userId?: string;
  requestId?: string;
  ip?: string;
}

export interface AuditEntry {
  action: string; // e.g. "member.invited"
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
}

/** Writes audit records inside the caller's transaction, so a rolled-back change leaves no record. */
@Injectable()
export class AuditService {
  async record(tx: Tx, ctx: AuditActor | null, entry: AuditEntry, actorType: ActorType = 'USER') {
    // createMany issues no RETURNING, so platform-level rows (no organization) can be written
    // without granting anyone SELECT on them.
    await tx.auditLog.createMany({
      data: {
        organizationId: ctx?.organizationId ?? null,
        actorType,
        actorId: ctx?.userId ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        before: toJson(entry.before),
        after: toJson(entry.after),
        requestId: ctx?.requestId,
        ip: ctx?.ip,
      },
    });
  }
}

function toJson(v: unknown): Prisma.InputJsonValue | undefined {
  return v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue);
}
