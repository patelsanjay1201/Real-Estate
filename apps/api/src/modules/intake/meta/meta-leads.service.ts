import { HttpException, HttpStatus, Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MetaEventStatus, Prisma } from '@reos/db';
import { Queue, Worker } from 'bullmq';
import type Redis from 'ioredis';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { MetaGraph, MetaGraphError, type MetaLead } from '../../../infrastructure/meta/meta-graph';
import { PrismaService, Tx } from '../../../infrastructure/prisma/prisma.service';
import { REDIS } from '../../../infrastructure/redis/redis.module';
import { SecretBox } from '../../../infrastructure/secrets/secret-box';
import { toE164 } from '../../leads/phone';
import { bullConnection } from '../../sla/sla.scheduler';
import { CaptureService } from '../capture.service';
import { sourceSecretContext } from '../intake-sources.service';

export const META_QUEUE = 'meta-leads';
/** A lead Meta could not give us is retried this many times (backoff 1, 2, 4 ... 60 minutes), then marked failed. */
export const MAX_META_ATTEMPTS = 8;
/** How long a claimed event is reserved for the process reading it, so two processes never read the same lead. */
const LEASE_MS = 5 * 60_000;
const BATCH = 20;
const LAST_WEBHOOK = 'meta-leads:last-webhook';

/** Meta form field names read into the contact. Other questions are kept on the lead. */
const KNOWN = new Set(['full_name', 'first_name', 'last_name', 'phone_number', 'phone', 'email', 'work_email', 'city']);

interface LeadgenChange {
  pageId: string;
  leadgenId: string;
  formId: string | null;
  adId: string | null;
}

/**
 * Meta lead ads. Meta's webhook says only that a lead exists (ids); the lead itself is read from the
 * Graph API with the Page's token. So the webhook is accepted, checked (signature), stored as an
 * event per matching source and answered at once; a background job then reads each lead, retrying
 * when Meta is unavailable, and enters it like any other captured lead (ADR 0013).
 */
@Injectable()
export class MetaLeadsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('MetaLeads');
  private readonly region: string;
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: PrismaService,
    private readonly capture: CaptureService,
    private readonly graph: MetaGraph,
    private readonly secrets: SecretBox,
    private readonly config: ConfigService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.region = config.get<string>('DEFAULT_PHONE_REGION') ?? 'IN';
  }

  /** Meta's subscription check: echo the challenge only when the verify token matches. */
  verifyChallenge(mode?: string, token?: string, challenge?: string): string {
    const expected = this.config.get<string>('META_VERIFY_TOKEN');
    if (!this.graph.configured || !expected || mode !== 'subscribe' || !token || !challenge || !safeEqual(token, expected)) {
      throw new HttpException({ code: 'VERIFY_FAILED', message: 'Verification failed' }, HttpStatus.FORBIDDEN);
    }
    return challenge;
  }

  /** Accepts a signed leadgen notification. Returns how many events were stored (one per matching source). */
  async receiveWebhook(raw: Buffer | undefined, signature: string | undefined): Promise<number> {
    if (!this.graph.configured)
      throw new HttpException({ code: 'NOT_CONNECTED', message: 'Meta lead ads are not set up on this server' }, HttpStatus.NOT_FOUND);
    if (!raw || !signature || !this.signatureValid(raw, signature)) {
      throw new HttpException(
        { code: 'BAD_SIGNATURE', message: 'The X-Hub-Signature-256 header is missing or wrong' },
        HttpStatus.UNAUTHORIZED,
      );
    }
    await this.redis.set(LAST_WEBHOOK, new Date().toISOString());
    let stored = 0;
    for (const change of readChanges(raw)) {
      const sources = await this.db.global(
        (tx) =>
          tx.$queryRaw<{ organization_id: string; source_id: string }[]>`SELECT * FROM intake_sources_for_meta_page(${change.pageId})`,
      );
      for (const s of sources) {
        const r = await this.db.tenant({ organizationId: s.organization_id, userId: '' }, (tx) =>
          tx.metaLeadEvent.createMany({
            data: [
              {
                organizationId: s.organization_id,
                sourceId: s.source_id,
                leadgenId: change.leadgenId,
                pageId: change.pageId,
                formId: change.formId,
                adId: change.adId,
              },
            ],
            // Meta resends notifications; one event per lead and source.
            skipDuplicates: true,
          }),
        );
        stored += r.count;
      }
    }
    if (stored) await this.queue?.add('drain', {}, { removeOnComplete: 100, removeOnFail: 500 });
    return stored;
  }

  async lastWebhookAt(): Promise<string | null> {
    return this.redis.get(LAST_WEBHOOK);
  }

  /** Reads every lead that is due, in every organization. Safe to run in several processes at once. */
  async drain(now = new Date()): Promise<{ done: number; retry: number; failed: number; ignored: number }> {
    const totals = { done: 0, retry: 0, failed: 0, ignored: 0 };
    const orgs = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string }[]>`SELECT * FROM organizations_with_meta_due(${now})`,
    );
    for (const { organization_id: organizationId } of orgs) {
      const ctx = { organizationId, userId: '' };
      // Claim a batch: lock the rows, push their next attempt past the lease, count the attempt.
      const claimed = await this.db.tenant(ctx, async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM meta_lead_events
          WHERE organization_id = ${organizationId}::uuid AND status = 'PENDING' AND next_attempt_at <= ${now}
          ORDER BY next_attempt_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
        if (!rows.length) return [];
        const ids = rows.map((r) => r.id);
        await tx.metaLeadEvent.updateMany({
          where: { id: { in: ids }, organizationId },
          data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 } },
        });
        return tx.metaLeadEvent.findMany({ where: { id: { in: ids }, organizationId } });
      });
      for (const ev of claimed) {
        const outcome = await this.processOne(ev, now);
        totals[outcome]++;
      }
    }
    return totals;
  }

  private async processOne(ev: Prisma.MetaLeadEventGetPayload<object>, now: Date): Promise<'done' | 'retry' | 'failed' | 'ignored'> {
    const ctx = { organizationId: ev.organizationId, userId: '' };
    const finish = (status: MetaEventStatus, data: { lastError?: string | null; intakeId?: string | null; nextAttemptAt?: Date } = {}) =>
      this.db.tenant(ctx, (tx: Tx) =>
        tx.metaLeadEvent.update({
          where: { id: ev.id },
          data: { status, lastError: data.lastError ?? null, intakeId: data.intakeId, nextAttemptAt: data.nextAttemptAt },
        }),
      );
    const source = await this.db.tenant(ctx, (tx) =>
      tx.intakeSource.findFirstOrThrow({
        where: { id: ev.sourceId, organizationId: ev.organizationId },
        include: { owner: { select: { id: true, status: true } } },
      }),
    );
    if (!source.active) {
      await finish('IGNORED', { lastError: 'The lead source was switched off' });
      return 'ignored';
    }
    if (source.metaFormIds.length && (!ev.formId || !source.metaFormIds.includes(ev.formId))) {
      await finish('IGNORED', { lastError: `Lead form ${ev.formId ?? '(none)'} is not one this source takes` });
      return 'ignored';
    }
    if (!source.secretCiphertext) {
      await finish('FAILED', { lastError: 'No Page access token is saved for this source' });
      return 'failed';
    }

    let lead: MetaLead;
    try {
      const token = this.secrets.open(source.secretCiphertext, sourceSecretContext(source.organizationId, source.id));
      lead = await this.graph.lead(ev.leadgenId, token);
    } catch (e) {
      const permanent = !(e instanceof MetaGraphError) || e.permanent;
      const msg = e instanceof MetaGraphError ? e.message : e instanceof HttpException ? e.message : 'Could not read the saved Page token';
      if (permanent || ev.attempts >= MAX_META_ATTEMPTS) {
        await finish('FAILED', { lastError: msg });
        this.logger.warn(`Meta lead ${ev.leadgenId} failed: ${msg}`);
        return 'failed';
      }
      const waitMin = Math.min(2 ** (ev.attempts - 1), 60);
      await finish('PENDING', { lastError: msg, nextAttemptAt: new Date(now.getTime() + waitMin * 60_000) });
      return 'retry';
    }

    const fields = readFields(lead);
    const ids = {
      meta_leadgen_id: ev.leadgenId,
      meta_page_id: ev.pageId,
      meta_form_id: lead.form_id ?? ev.formId,
      meta_ad_id: lead.ad_id ?? ev.adId,
    };
    const other = [...fields].filter(([k]) => !KNOWN.has(k));
    const name = fields.get('full_name') ?? ([fields.get('first_name'), fields.get('last_name')].filter(Boolean).join(' ') || undefined);
    const rawPhone = fields.get('phone_number') ?? fields.get('phone');
    const email = fields.get('email') ?? fields.get('work_email');
    const payload: Prisma.InputJsonObject = {
      ...(name ? { name } : {}),
      ...(rawPhone ? { phone: rawPhone } : {}),
      ...(email ? { email } : {}),
      ...(fields.get('city') ? { city: fields.get('city')! } : {}),
      ...(other.length ? { answers: Object.fromEntries(other) } : {}),
      ...ids,
    };
    const externalRef = `meta:${ev.leadgenId}`;
    const meta = { origin: 'meta-lead-ads' };
    const phone = rawPhone ? toE164(rawPhone, this.region) : null;
    const problem = !name
      ? 'the lead form has no name field (full_name, or first_name and last_name)'
      : !rawPhone
        ? 'the lead form has no phone number field (phone_number)'
        : !phone
          ? 'phone: not a valid phone number'
          : null;
    if (problem) {
      const r = await this.capture.logRejected(source, 'REJECTED', problem, externalRef, payload, meta);
      await finish('DONE', { intakeId: r.intakeId });
      return 'done';
    }
    const r = await this.capture.admit(source, {
      name: name!.slice(0, 120),
      phone: phone!,
      email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : undefined,
      city: fields.get('city')?.slice(0, 80),
      message: other.length ? other.map(([k, v]) => `${label(k)}: ${v}`).join('\n') : undefined,
      // Submitting an ad's lead form asks for a call back; it is not consent to marketing messages.
      whatsappEmailSmsConsent: false,
      consentSource: `Meta lead ad form ("${source.name}")`,
      campaign: source.campaign,
      attribution: { intakeSource: source.name, ...ids },
      externalRef,
      payload,
      meta,
      // Placed at the time the person submitted the form, so a lead that waited out a Meta outage keeps its place.
      occurredAt: submittedAt(lead.created_time, now),
    });
    await finish('DONE', { intakeId: r.intakeId });
    return 'done';
  }

  private signatureValid(raw: Buffer, header: string): boolean {
    const secret = this.config.get<string>('META_APP_SECRET');
    if (!secret || !header.startsWith('sha256=')) return false;
    const expected = createHmac('sha256', secret).update(raw).digest('hex');
    return safeEqual(header.slice(7).toLowerCase(), expected);
  }

  async onApplicationBootstrap() {
    if (!this.graph.configured) return;
    if (String(this.config.get('JOBS_ENABLED') ?? 'true') === 'false') return;
    const connection = bullConnection(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
    this.queue = new Queue(META_QUEUE, { connection });
    // Every minute for retries; the webhook also adds a run so new leads are read at once.
    await this.queue.upsertJobScheduler(
      'meta-drain',
      { every: 60_000 },
      { name: 'drain', opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    this.worker = new Worker(META_QUEUE, () => this.drain(new Date()), { connection, concurrency: 1 });
    this.worker.on('failed', (_job, err) => this.logger.error(`Reading Meta leads failed: ${err.message}`));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const idOf = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 40) : null);

/** The leadgen changes in a webhook body. Anything else (other fields, other objects) is skipped. */
function readChanges(raw: Buffer): LeadgenChange[] {
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpException({ code: 'BAD_BODY', message: 'The body is not JSON' }, HttpStatus.BAD_REQUEST);
  }
  const b = body as { object?: unknown; entry?: unknown };
  if (b?.object !== 'page' || !Array.isArray(b.entry)) return [];
  const out: LeadgenChange[] = [];
  for (const entry of b.entry.slice(0, 100)) {
    const changes = (entry as { changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const c of changes.slice(0, 100)) {
      const ch = c as { field?: unknown; value?: Record<string, unknown> };
      if (ch?.field !== 'leadgen' || !ch.value) continue;
      const pageId = idOf(ch.value.page_id);
      const leadgenId = idOf(ch.value.leadgen_id);
      if (!pageId || !leadgenId || !/^\d+$/.test(pageId) || !/^\d+$/.test(leadgenId)) continue;
      out.push({ pageId, leadgenId, formId: idOf(ch.value.form_id), adId: idOf(ch.value.ad_id) });
    }
  }
  return out;
}

/** field_data → name (lower case): first value. */
function readFields(lead: MetaLead): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of (lead.field_data ?? []).slice(0, 50)) {
    const name = typeof f?.name === 'string' ? f.name.trim().toLowerCase().slice(0, 80) : '';
    const v = Array.isArray(f?.values)
      ? f.values
          .filter((x) => typeof x === 'string' || typeof x === 'number')
          .map(String)
          .join(', ')
          .trim()
          .slice(0, 1000)
      : '';
    if (name && v && ![...name].some((ch) => ch.charCodeAt(0) < 32) && !out.has(name)) out.set(name, v);
  }
  return out;
}

/** budget_range → Budget range */
function label(id: string) {
  const s = id.replace(/[_.-]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Meta's created_time (ISO 8601 or Unix seconds), if it is a real time no later than now. */
export function submittedAt(v: string | number | undefined, now: Date): Date | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const d =
    typeof v === 'number' || /^\d+$/.test(String(v))
      ? new Date(Number(v) * 1000)
      : new Date(String(v).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (Number.isNaN(d.getTime())) return undefined;
  return d.getTime() > now.getTime() ? undefined : d;
}
