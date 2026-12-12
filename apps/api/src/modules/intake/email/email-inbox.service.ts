import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import type Redis from 'ioredis';
import { createHash } from 'node:crypto';
import { InboundMailbox, InboundMailboxFactory, type CheckResult } from '../../../infrastructure/inbound-mail/inbound-mailbox';
import { REDIS } from '../../../infrastructure/redis/redis.module';
import { bullConnection } from '../../sla/sla.scheduler';
import { EmailIntakeService } from './email-intake.service';

export const EMAIL_QUEUE = 'email-intake';
const STATUS_KEY = 'email-intake:status';
/** An email that fails this many checks in a row is set aside (marked read) and logged as an error. */
export const MAX_ATTEMPTS = 5;

export interface InboxStatus {
  provider: string;
  connected: boolean;
  /** The platform mailbox; each email source's address is this with +<key> before the @. */
  address: string | null;
  lastCheckAt: string | null;
  lastError: string | null;
  lastResult: CheckResult | null;
}

/**
 * Checks the platform mailbox for lead-alert emails once a minute (BullMQ job scheduler, so several
 * API processes still check once a minute) and records how the last check went. Off when
 * INBOUND_EMAIL_PROVIDER=none or JOBS_ENABLED=false; tests call checkNow directly.
 */
@Injectable()
export class EmailInboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('EmailInbox');
  readonly mailbox: InboundMailbox;
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly intake: EmailIntakeService,
    @Inject(REDIS) private readonly redis: Redis,
    factory: InboundMailboxFactory,
  ) {
    this.mailbox = factory.create();
  }

  /** Builds a source's address from its key. Null when no platform mailbox is set. */
  addressFor(key: string): string | null {
    const box = this.config.get<string>('INBOUND_EMAIL_ADDRESS');
    if (!box) return null;
    const [local, domain] = box.split('@');
    return `${local}+${key}@${domain}`;
  }

  async status(): Promise<InboxStatus> {
    const raw = await this.redis.get(STATUS_KEY);
    const s = raw ? (JSON.parse(raw) as { at: string; error: string | null; result: CheckResult | null }) : null;
    return {
      provider: this.mailbox.provider,
      connected: this.mailbox.configured && !!s && !s.error,
      address: this.mailbox.configured ? (this.config.get<string>('INBOUND_EMAIL_ADDRESS') ?? null) : null,
      lastCheckAt: s?.at ?? null,
      lastError: s?.error ?? null,
      lastResult: s?.result ?? null,
    };
  }

  /** One check of the mailbox. Each email is handled on its own; one failure does not stop the rest. */
  async checkNow(): Promise<CheckResult> {
    try {
      const result = await this.mailbox.check(async (raw) => {
        try {
          const r = await this.intake.receive(raw);
          if (r.status === 'CREATED' || r.status === 'REPEAT')
            this.logger.log(`Lead-alert email: ${r.status.toLowerCase()} lead ${r.leadId}`);
          return 'done';
        } catch (e) {
          const k = `email-intake:fail:${createHash('sha256').update(raw).digest('hex')}`;
          const n = await this.redis.incr(k);
          await this.redis.expire(k, 86_400);
          const msg = e instanceof Error ? e.message : String(e);
          if (n >= MAX_ATTEMPTS) {
            this.logger.error(`Lead-alert email set aside after ${n} failed attempts: ${msg}`);
            return 'done';
          }
          this.logger.warn(`Lead-alert email failed (attempt ${n} of ${MAX_ATTEMPTS}), will retry: ${msg}`);
          return 'retry';
        }
      });
      await this.record(null, result);
      return result;
    } catch (e) {
      // Usually the mailbox: wrong password, server unreachable. The message never contains the password.
      const msg = e instanceof Error ? e.message : String(e);
      await this.record(msg.slice(0, 300), null);
      throw e;
    }
  }

  private record(error: string | null, result: CheckResult | null) {
    return this.redis.set(STATUS_KEY, JSON.stringify({ at: new Date().toISOString(), error, result }));
  }

  async onApplicationBootstrap() {
    if (!this.mailbox.configured) return;
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(EMAIL_QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'email-check',
      { every: 60_000 },
      { name: 'check', opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    this.worker = new Worker(EMAIL_QUEUE, () => this.checkNow(), { connection, concurrency: 1 });
    this.worker.on('failed', (_job, err) => this.logger.error(`Mailbox check failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
