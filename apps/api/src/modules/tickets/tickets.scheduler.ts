import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { bullConnection } from '../sla/sla.scheduler';
import { TicketJobsService } from './ticket-jobs.service';

export const TICKET_QUEUE = 'tickets';

/**
 * The ticket job every 5 minutes, through a BullMQ job scheduler so it runs once with several API
 * processes: missed deadlines and closing old resolved tickets. Switched off with JOBS_ENABLED=false
 * (tests call it directly).
 */
@Injectable()
export class TicketsScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('TicketsScheduler');
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly jobs: TicketJobsService,
  ) {}

  async onApplicationBootstrap() {
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(TICKET_QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'ticket-deadlines',
      { every: 5 * 60_000 },
      { name: 'deadlines', opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    this.worker = new Worker(
      TICKET_QUEUE,
      async (job) => {
        if (job.name !== 'deadlines') return null;
        const r = await this.jobs.runAll(new Date());
        if (r.missed || r.closed) this.logger.log(`Tickets: ${JSON.stringify(r)}`);
        return r;
      },
      { connection, concurrency: 1 },
    );
    this.worker.on('failed', (job, err) => this.logger.error(`Ticket job ${job?.name} failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
