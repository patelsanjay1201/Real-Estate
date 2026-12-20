import { HttpException, HttpStatus } from '@nestjs/common';
import type { PermissionKey } from '@reos/db';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { notify } from '../notifications/notify';
import { rollUp } from './social-rules';

/** The AAD a social account's token is sealed with, so it cannot be moved to another row. */
export const accountSecretContext = (organizationId: string, accountId: string) => `social_account:${organizationId}:${accountId}`;

export const socialNotConnected = () =>
  new HttpException(
    { code: 'NOT_CONNECTED', message: 'Facebook and Instagram publishing is not set up on this server (SOCIAL_PROVIDER)' },
    HttpStatus.SERVICE_UNAVAILABLE,
  );

/** Active members whose roles hold a permission. */
export async function membersWith(tx: Tx, organizationId: string, permission: PermissionKey): Promise<string[]> {
  const rows = await tx.membership.findMany({
    where: {
      organizationId,
      status: 'ACTIVE',
      roles: { some: { role: { permissions: { some: { permissionKey: permission } } } } },
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => r.id);
}

/** Notifies several people once each about the same event. */
export async function notifyMany(
  tx: Tx,
  organizationId: string,
  memberIds: (string | null | undefined)[],
  n: { kind: string; title: string; body?: string | null; link?: string | null; entityType: string; entityId: string; dedupeKey: string },
) {
  for (const memberId of new Set(memberIds.filter((m): m is string => !!m))) {
    await notify(tx, { organizationId, memberId, ...n });
  }
}

/** Recomputes a post's status from its accounts' results; returns the new status if it changed. */
export async function refreshPostStatus(tx: Tx, organizationId: string, postId: string) {
  const post = await tx.socialPost.findFirstOrThrow({ where: { id: postId, organizationId }, select: { status: true } });
  const targets = await tx.socialPostTarget.findMany({ where: { postId, organizationId }, select: { status: true } });
  const next = rollUp(
    post.status,
    targets.map((t) => t.status),
  );
  if (next === post.status) return null;
  await tx.socialPost.update({ where: { id: postId }, data: { status: next, version: { increment: 1 } } });
  return next;
}

/**
 * Holds every account target that was queued to publish (the account was disconnected or needs
 * reconnecting): a person decides what happens to it. Returns the posts touched.
 */
export async function holdQueuedTargets(tx: Tx, organizationId: string, accountId: string, reason: string) {
  const held = await tx.socialPostTarget.findMany({
    where: { organizationId, accountId, status: 'QUEUED' },
    select: { id: true, postId: true },
  });
  if (!held.length) return [];
  await tx.socialPostTarget.updateMany({
    where: { organizationId, id: { in: held.map((h) => h.id) } },
    data: { status: 'HELD', lastError: reason.slice(0, 500), nextAttemptAt: null },
  });
  const posts = [...new Set(held.map((h) => h.postId))];
  for (const p of posts) await refreshPostStatus(tx, organizationId, p);
  return posts;
}
