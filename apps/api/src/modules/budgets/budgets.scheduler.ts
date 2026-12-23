import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { bullConnection } from '../sla/sla.scheduler';
import { BudgetAlertsService } from './budget-alerts.service';

export const BUDGET_QUEUE = 'budgets';

/**
 * The budget job every 15 minutes, through a BullMQ job scheduler so it runs once with several API
 * processes: alerts for spend (in case a figure arrived without one), and pausing campaigns whose
 * lowered budget was not confirmed in time. Switched off with JOBS_ENABLED=false (tests call it directly).
 */
@Injectable()
export class BudgetsScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('BudgetsScheduler');
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly alerts: BudgetAlertsService,
  ) {}

  async onApplicationBootstrap() {
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(BUDGET_QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'budget-alerts',
      { every: 15 * 60_000 },
      { name: 'alerts', opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    this.worker = new Worker(
      BUDGET_QUEUE,
      async (job) => {
        if (job.name !== 'alerts') return null;
        const r = await this.alerts.runAll(new Date());
        if (r.raised) this.logger.log(`Budget alerts: ${JSON.stringify(r)}`);
        return r;
      },
      { connection, concurrency: 1 },
    );
    this.worker.on('failed', (job, err) => this.logger.error(`Budget job ${job?.name} failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
