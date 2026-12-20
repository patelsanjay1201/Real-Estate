import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Notification } from '@reos/db';
import { Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { NotificationQuery } from './notifications.dto';
import { NotificationsService } from './notifications.service';

const notice = (n: Notification) => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  body: n.body,
  link: n.link,
  entity: n.entityType && n.entityId ? { type: n.entityType, id: n.entityId } : null,
  readAt: n.readAt,
  createdAt: n.createdAt,
});

/** The signed-in member's own notices. Being signed in is enough: nobody can read anyone else's. */
@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  async list(@Tenant() ctx: TenantContext, @Query() q: NotificationQuery) {
    const page = await this.notifications.list(ctx, q);
    return { data: page.data.map(notice), page: page.page };
  }

  @Get('unread-count')
  async unreadCount(@Tenant() ctx: TenantContext) {
    return { data: { count: await this.notifications.unreadCount(ctx) } };
  }

  @Post('read-all')
  @HttpCode(200)
  async readAll(@Tenant() ctx: TenantContext) {
    return { data: { marked: await this.notifications.markAllRead(ctx) } };
  }

  @Post(':id/read')
  @HttpCode(200)
  async read(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: notice(await this.notifications.markRead(ctx, id)) };
  }
}
