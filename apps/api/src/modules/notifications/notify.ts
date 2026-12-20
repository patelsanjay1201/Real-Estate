import { uuidv7 } from '../../common/uuid';
import type { Tx } from '../../infrastructure/prisma/prisma.service';

export interface NotifyInput {
  organizationId: string;
  /** The member who gets the notice. */
  memberId: string;
  /** What kind of notice, for example sla.owner_reminded. */
  kind: string;
  title: string;
  body?: string | null;
  /** A path inside the web app, for example /leads/<id>. */
  link?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  /** One notice per key and person: a second call with the same key adds nothing. */
  dedupeKey: string;
  /** Also send it by email, through the outbox job (default true). */
  email?: boolean;
}

export interface NotifyResult {
  /** False when the same key already gave this person a notice. */
  created: boolean;
  notificationId: string | null;
  /** The outbox row to send, if any. */
  emailId: string | null;
}

/**
 * Writes an in-app notice (and its email row) inside the caller's transaction, so it exists exactly
 * when the change that caused it does (ADR 0031). The unique (organization, member, dedupe key) makes
 * it safe under retries and simultaneous calls. Inserts do not read the row back, because a member may
 * only read their own notices and the caller is often someone else or the system.
 */
export async function notify(tx: Tx, n: NotifyInput): Promise<NotifyResult> {
  const id = uuidv7();
  const { count } = await tx.notification.createMany({
    data: {
      id,
      organizationId: n.organizationId,
      memberId: n.memberId,
      kind: n.kind,
      title: n.title.slice(0, 200),
      body: n.body?.slice(0, 2000) ?? null,
      link: n.link ?? null,
      entityType: n.entityType ?? null,
      entityId: n.entityId ?? null,
      dedupeKey: n.dedupeKey,
    },
    skipDuplicates: true,
  });
  if (!count) return { created: false, notificationId: null, emailId: null };
  if (n.email === false) return { created: true, notificationId: id, emailId: null };
  const emailId = uuidv7();
  await tx.notificationEmail.createMany({ data: { id: emailId, organizationId: n.organizationId, notificationId: id } });
  return { created: true, notificationId: id, emailId };
}
