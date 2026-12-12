import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ImapFlow } from 'imapflow';

/** What the handler decided about one email. retry leaves it unread, to be tried again on the next check. */
export type MailDecision = 'done' | 'retry';

export interface CheckResult {
  fetched: number;
  done: number;
  retry: number;
}

/**
 * Inbound email port: where lead-alert emails are collected from. The adapter is chosen by
 * INBOUND_EMAIL_PROVIDER; see docs/integrations.md.
 */
export abstract class InboundMailbox {
  abstract readonly provider: string;
  /** False when no mailbox is set up: nothing is collected and the app says "Not connected". */
  abstract readonly configured: boolean;
  /** Hands each unread email (raw RFC 822 bytes) to the handler; marks it read unless the handler says retry. */
  abstract check(handler: (raw: Buffer) => Promise<MailDecision>): Promise<CheckResult>;
}

/** INBOUND_EMAIL_PROVIDER=none (default). Collects nothing and says so. */
export class NoInboundMailbox extends InboundMailbox {
  readonly provider = 'none';
  readonly configured = false;
  check(): Promise<CheckResult> {
    return Promise.resolve({ fetched: 0, done: 0, retry: 0 });
  }
}

/** Unread emails handled per check, so one check stays short. The rest wait for the next minute. */
const BATCH = 50;

/**
 * INBOUND_EMAIL_PROVIDER=imap. Any IMAP mailbox: a free Gmail or Zoho account with an app password,
 * or a self-hosted server. Reads unread messages and marks each one read once it has been handled.
 */
export class ImapInboundMailbox extends InboundMailbox {
  readonly provider = 'imap';
  readonly configured = true;
  private readonly logger = new Logger('InboundMailbox');

  constructor(
    private readonly url: string,
    private readonly mailbox: string,
  ) {
    super();
  }

  async check(handler: (raw: Buffer) => Promise<MailDecision>): Promise<CheckResult> {
    const u = new URL(this.url);
    const client = new ImapFlow({
      host: u.hostname,
      port: Number(u.port || (u.protocol === 'imaps:' ? 993 : 143)),
      secure: u.protocol === 'imaps:',
      auth: { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) },
      logger: false,
      socketTimeout: 60_000,
    });
    // imapflow reports connection problems as events too; the awaited calls below carry the error.
    client.on('error', (e: Error) => this.logger.warn(`IMAP connection error: ${e.message}`));
    const result: CheckResult = { fetched: 0, done: 0, retry: 0 };
    await client.connect();
    try {
      const lock = await client.getMailboxLock(this.mailbox);
      try {
        const found = await client.search({ seen: false }, { uid: true });
        const uids = (found || []).slice(0, BATCH);
        for (const uid of uids) {
          const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
          if (!msg || !msg.source) continue;
          result.fetched++;
          const decision = await handler(msg.source);
          if (decision === 'done') {
            await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
            result.done++;
          } else {
            result.retry++;
          }
        }
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => client.close());
    }
    return result;
  }
}

@Injectable()
export class InboundMailboxFactory {
  constructor(private readonly config: ConfigService) {}

  create(): InboundMailbox {
    if (this.config.get<string>('INBOUND_EMAIL_PROVIDER') === 'imap') {
      return new ImapInboundMailbox(this.config.get<string>('IMAP_URL')!, this.config.get<string>('IMAP_MAILBOX') ?? 'INBOX');
    }
    return new NoInboundMailbox();
  }
}
