import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { SlaService } from './sla.service';

export const SLA_QUEUE = 'sla';

/** Turns a redis:// URL into BullMQ connection options (BullMQ needs its own connections). */
export function bullConnection(url: string): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

/**
 * Runs the SLA sweep once a minute through a BullMQ job scheduler. The schedule lives in Redis, so
 * with several API processes the sweep still runs once per minute; the deadlines themselves live in
 * PostgreSQL, so losing Redis loses nothing but a minute. Switched off with JOBS_ENABLED=false
 * (tests call SlaService.sweep directly with their own clock).
 */
@Injectable()
export class SlaScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('SlaScheduler');
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly sla: SlaService,
  ) {}

  async onApplicationBootstrap() {
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(SLA_QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'sla-sweep',
      { every: 60_000 },
      { name: 'sweep', opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    this.worker = new Worker(
      SLA_QUEUE,
      async () => {
        const r = await this.sla.sweep(new Date());
        if (r.escalated)
          this.logger.log(`SLA sweep: ${r.escalated} escalations in ${r.organizations} organizations, ${r.emails} emails delivered`);
        return r;
      },
      { connection, concurrency: 1 },
    );
    this.worker.on('failed', (_job, err) => this.logger.error(`SLA sweep failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
