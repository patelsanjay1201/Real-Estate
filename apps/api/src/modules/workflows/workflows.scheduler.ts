import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { bullConnection } from '../sla/sla.scheduler';
import { WorkflowEngine } from './engine.service';

export const WORKFLOW_QUEUE = 'workflows';

/**
 * Ticks the workflow engine every 10 seconds through a BullMQ job scheduler, so with several API
 * processes it still ticks once. Events, runs and timers live in PostgreSQL, so losing Redis only
 * delays work. Switched off with JOBS_ENABLED=false (tests call WorkflowEngine.tick with their own clock).
 */
@Injectable()
export class WorkflowScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('WorkflowScheduler');
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly engine: WorkflowEngine,
  ) {}

  async onApplicationBootstrap() {
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(WORKFLOW_QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'workflow-tick',
      { every: 10_000 },
      { name: 'tick', opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    this.worker = new Worker(
      WORKFLOW_QUEUE,
      async () => {
        const r = await this.engine.tick(new Date());
        if (r.started || r.steps) this.logger.log(`Workflows: ${r.started} runs started, ${r.steps} steps run`);
        return r;
      },
      { connection, concurrency: 1 },
    );
    this.worker.on('failed', (_job, err) => this.logger.error(`Workflow tick failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
