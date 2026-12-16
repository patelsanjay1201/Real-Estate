import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { bullConnection } from '../sla/sla.scheduler';
import { ScoringService } from './scoring.service';

export const SCORING_QUEUE = 'lead-scoring';

/**
 * Rescores open leads once a day, so each score follows the lead's latest first-week activity. The
 * schedule lives in Redis (one run per day across API processes); switched off with JOBS_ENABLED=false.
 */
@Injectable()
export class ScoringScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('ScoringScheduler');
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly scoring: ScoringService,
  ) {}

  async onApplicationBootstrap() {
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(SCORING_QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'daily-rescore',
      { every: 24 * 3_600_000 },
      { name: 'rescore', opts: { removeOnComplete: 30, removeOnFail: 100 } },
    );
    this.worker = new Worker(
      SCORING_QUEUE,
      async () => {
        const r = await this.scoring.rescoreAll(new Date());
        this.logger.log(`Daily rescoring: ${r.leads} leads in ${r.organizations} organizations`);
        return r;
      },
      { connection, concurrency: 1 },
    );
    this.worker.on('failed', (_job, err) => this.logger.error(`Daily rescoring failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
