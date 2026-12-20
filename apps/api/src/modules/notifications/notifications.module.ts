import { Global, Module } from '@nestjs/common';
import { NotificationEmailService } from './notification-email.service';
import { NotificationsController } from './notifications.controller';
import { NotificationScheduler } from './notifications.scheduler';
import { NotificationsService } from './notifications.service';

/**
 * In-app notifications and their email copies (ADR 0031). Global, so any module that makes notices
 * can send their emails at once after its transaction commits.
 */
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationEmailService, NotificationScheduler],
  exports: [NotificationEmailService],
})
export class NotificationsModule {}
