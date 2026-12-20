import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { bullConnection } from '../sla/sla.scheduler';
import { NotificationEmailService } from './notification-email.service';

export const NOTIFICATION_EMAIL_QUEUE = 'notification-emails';

/**
 * Sends due notification emails every 30 seconds through a BullMQ job scheduler, so with several API
 * processes it still runs once. The outbox lives in PostgreSQL, so losing Redis only delays email.
 * Switched off with JOBS_ENABLED=false (tests call NotificationEmailService.run with their own clock).
 */
@Injectable()
export class NotificationScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('NotificationScheduler');
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly emails: NotificationEmailService,
  ) {}

  async onApplicationBootstrap() {
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(NOTIFICATION_EMAIL_QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'notification-emails',
      { every: 30_000 },
      { name: 'send', opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    this.worker = new Worker(
      NOTIFICATION_EMAIL_QUEUE,
      async () => {
        const r = await this.emails.run(new Date());
        if (r.sent || r.failed || r.retrying)
          this.logger.log(`Notification emails: ${r.sent} sent, ${r.retrying} to retry, ${r.failed} failed, ${r.skipped} skipped`);
        return r;
      },
      { connection, concurrency: 1 },
    );
    this.worker.on('failed', (_job, err) => this.logger.error(`Notification email run failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
