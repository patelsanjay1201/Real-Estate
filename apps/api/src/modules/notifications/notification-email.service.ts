import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mailer, type OutboundEmail } from '../../infrastructure/mail/mailer';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

/** A failed email is tried this many times in all, waiting these minutes between tries (ADR 0031). */
export const EMAIL_MAX_ATTEMPTS = 5;
export const EMAIL_RETRY_MINUTES = [1, 5, 15, 15];
/** How long a claim on a row lasts while its email is being sent. */
const SEND_LEASE_MINUTES = 10;
const BATCH = 50;

export interface EmailRunResult {
  organizations: number;
  sent: number;
  retrying: number;
  failed: number;
  skipped: number;
}

interface Claimed {
  id: string;
  attempts: number;
  mail: OutboundEmail;
}

/**
 * Sends the email copies of notices (the outbox). Each row is claimed (SENDING, with a lease) and
 * committed before the email goes out; a row found still SENDING after its lease means the process
 * stopped mid-send, so it is marked FAILED and never tried again: an email may be lost, never doubled.
 * Errors are retried after 1, 5, 15 and 15 minutes, five tries in all. With email not connected
 * (EMAIL_PROVIDER=log) rows are marked SKIPPED with that reason, never SENT.
 */
@Injectable()
export class NotificationEmailService {
  private readonly logger = new Logger('NotificationEmails');
  private readonly webOrigin: string;

  constructor(
    private readonly db: PrismaService,
    private readonly mailer: Mailer,
    config: ConfigService,
  ) {
    this.webOrigin = config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000';
  }

  /** Every organization's due emails. Called by the job every 30 seconds. */
  async run(now = new Date()): Promise<EmailRunResult> {
    const orgs = await this.db.global(
      (tx) =>
        tx.$queryRaw<
          { organization_id: string }[]
        >`SELECT organization_id FROM organizations_with_notification_email_due(${now}::timestamptz)`,
    );
    const total: EmailRunResult = { organizations: orgs.length, sent: 0, retrying: 0, failed: 0, skipped: 0 };
    for (const { organization_id: org } of orgs) {
      try {
        const r = await this.sendFor(org, now);
        total.sent += r.sent;
        total.retrying += r.retrying;
        total.failed += r.failed;
        total.skipped += r.skipped;
      } catch (e) {
        // One organization's failure must not stop the others; its rows stay due.
        this.logger.error(`Notification emails failed for an organization: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return total;
  }

  /**
   * Sends one organization's due emails, or only the given rows (used right after a change that made
   * notices, so the email goes out at once instead of at the next job run).
   */
  async sendFor(organizationId: string, now = new Date(), onlyIds?: string[]): Promise<Omit<EmailRunResult, 'organizations'>> {
    const r = { sent: 0, retrying: 0, failed: 0, skipped: 0 };
    if (onlyIds && !onlyIds.length) return r;
    const claimed = await this.claim(organizationId, now, onlyIds, r);
    for (const c of claimed) {
      let outcome: { delivered: boolean } | Error;
      try {
        outcome = await this.mailer.send(c.mail);
      } catch (e) {
        outcome = e instanceof Error ? e : new Error(String(e));
      }
      const at = new Date();
      await this.db.systemJob(organizationId, async (tx) => {
        if (outcome instanceof Error) {
          const last = c.attempts >= EMAIL_MAX_ATTEMPTS;
          const wait = EMAIL_RETRY_MINUTES[Math.min(c.attempts - 1, EMAIL_RETRY_MINUTES.length - 1)];
          await tx.notificationEmail.update({
            where: { id: c.id },
            data: {
              status: last ? 'FAILED' : 'WAITING',
              // Counted on the job's clock, like the claim.
              nextAttemptAt: last ? now : new Date(now.getTime() + wait * 60_000),
              lastError: outcome.message.slice(0, 500),
            },
          });
          if (last) r.failed++;
          else r.retrying++;
        } else if (outcome.delivered) {
          await tx.notificationEmail.update({ where: { id: c.id }, data: { status: 'SENT', sentAt: at, lastError: null } });
          r.sent++;
        } else {
          await tx.notificationEmail.update({
            where: { id: c.id },
            data: { status: 'SKIPPED', lastError: 'Email is not connected (EMAIL_PROVIDER), so it was not sent' },
          });
          r.skipped++;
        }
      });
    }
    return r;
  }

  private claim(organizationId: string, now: Date, onlyIds: string[] | undefined, r: { failed: number; skipped: number }) {
    return this.db.systemJob(organizationId, async (tx) => {
      const rows = onlyIds
        ? await tx.$queryRaw<{ id: string; status: string; attempts: number; notification_id: string }[]>`
            SELECT id, status, attempts, notification_id FROM notification_emails
            WHERE organization_id = ${organizationId}::uuid AND id = ANY(${onlyIds}::uuid[]) AND status = 'WAITING'
            FOR UPDATE SKIP LOCKED`
        : await tx.$queryRaw<{ id: string; status: string; attempts: number; notification_id: string }[]>`
            SELECT id, status, attempts, notification_id FROM notification_emails
            WHERE organization_id = ${organizationId}::uuid AND status IN ('WAITING', 'SENDING') AND next_attempt_at <= ${now}::timestamptz
            ORDER BY next_attempt_at LIMIT ${BATCH}
            FOR UPDATE SKIP LOCKED`;
      const out: Claimed[] = [];
      for (const row of rows) {
        if (row.status === 'SENDING') {
          // The claim lapsed: the process stopped while sending. It may have gone out, so it is not tried again.
          await tx.notificationEmail.update({
            where: { id: row.id },
            data: { status: 'FAILED', lastError: 'Stopped while sending. Not tried again, so the email is never sent twice.' },
          });
          r.failed++;
          continue;
        }
        const n = await tx.notification.findFirstOrThrow({
          where: { id: row.notification_id, organizationId },
          select: { title: true, body: true, link: true, member: { select: { status: true, user: { select: { email: true } } } } },
        });
        if (n.member.status !== 'ACTIVE') {
          await tx.notificationEmail.update({ where: { id: row.id }, data: { status: 'SKIPPED', lastError: 'The member is not active' } });
          r.skipped++;
          continue;
        }
        const attempts = row.attempts + 1;
        await tx.notificationEmail.update({
          where: { id: row.id },
          data: { status: 'SENDING', attempts, nextAttemptAt: new Date(now.getTime() + SEND_LEASE_MINUTES * 60_000) },
        });
        const text = [n.body, n.link ? `Open: ${this.webOrigin}${n.link}` : null].filter(Boolean).join('\n\n');
        out.push({ id: row.id, attempts, mail: { to: n.member.user.email, subject: n.title, text: text || n.title } });
      }
      return out;
    });
  }
}
