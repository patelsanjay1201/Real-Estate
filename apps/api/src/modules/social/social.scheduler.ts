import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { SocialGraph } from '../../infrastructure/meta/social-graph';
import { bullConnection } from '../sla/sla.scheduler';
import { SocialAccountsService } from './social-accounts.service';
import { SocialPublisherService } from './social-publisher.service';
import { SocialSettingsService } from './social-settings.service';

export const SOCIAL_QUEUE = 'social';

/**
 * Social jobs through BullMQ job schedulers, so with several API processes each runs once: the publisher
 * every minute, the token check and the festival reminders daily. Switched off with JOBS_ENABLED=false
 * (tests call the services with their own clock). The publisher and token check only run with SOCIAL_PROVIDER=graph.
 */
@Injectable()
export class SocialScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('SocialScheduler');
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly graph: SocialGraph,
    private readonly publisher: SocialPublisherService,
    private readonly accounts: SocialAccountsService,
    private readonly settings: SocialSettingsService,
  ) {}

  async onApplicationBootstrap() {
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(SOCIAL_QUEUE, { connection });
    const opts = { removeOnComplete: 100, removeOnFail: 500 };
    if (this.graph.socialConfigured) {
      await this.queue.upsertJobScheduler('social-publish', { every: 60_000 }, { name: 'publish', opts });
      await this.queue.upsertJobScheduler('social-token-check', { pattern: '30 2 * * *' }, { name: 'token-check', opts });
    }
    await this.queue.upsertJobScheduler('social-festival-reminders', { pattern: '0 3 * * *' }, { name: 'festival-reminders', opts });
    this.worker = new Worker(
      SOCIAL_QUEUE,
      async (job) => {
        if (job.name === 'publish') {
          const r = await this.publisher.drain(new Date());
          if (Object.values(r).some(Boolean)) this.logger.log(`Social publishing: ${JSON.stringify(r)}`);
          return r;
        }
        if (job.name === 'token-check') return this.accounts.checkAll(new Date());
        if (job.name === 'festival-reminders') return this.settings.remindFestivals(new Date());
        return null;
      },
      { connection, concurrency: 1 },
    );
    this.worker.on('failed', (job, err) => this.logger.error(`Social job ${job?.name} failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
