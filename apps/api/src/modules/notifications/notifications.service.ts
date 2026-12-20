import { Injectable } from '@nestjs/common';
import type { Notification } from '@reos/db';
import { notFound } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import type { NotificationQuery } from './notifications.dto';

/**
 * A member's own notices (ADR 0031). Every query filters by the member as well as the organization;
 * row-level security also hides other members' notices, so another person's notice is simply not found.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly db: PrismaService) {}

  list(ctx: TenantContext, q: NotificationQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.notification.findMany({
        where: { organizationId: ctx.organizationId, memberId: ctx.membershipId, ...(q.unread === 'true' ? { readAt: null } : {}) },
        // Newest first; ids are UUIDv7, so they sort by creation time.
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (n: Notification) => n);
    });
  }

  unreadCount(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) =>
      tx.notification.count({ where: { organizationId: ctx.organizationId, memberId: ctx.membershipId, readAt: null } }),
    );
  }

  /** Marks one notice read; reading it again keeps the first time. */
  markRead(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const where = { id, organizationId: ctx.organizationId, memberId: ctx.membershipId };
      const n = await tx.notification.findFirst({ where });
      if (!n) throw notFound('Notification');
      if (n.readAt) return n;
      await tx.notification.updateMany({ where: { ...where, readAt: null }, data: { readAt: new Date() } });
      return tx.notification.findFirstOrThrow({ where });
    });
  }

  markAllRead(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const r = await tx.notification.updateMany({
        where: { organizationId: ctx.organizationId, memberId: ctx.membershipId, readAt: null },
        data: { readAt: new Date() },
      });
      return r.count;
    });
  }
}
