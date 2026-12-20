import { HttpException, HttpStatus, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IntakeStatus, LeadSource, MemberStatus, Prisma } from '@reos/db';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type Redis from 'ioredis';
import { businessRule, forbidden } from '../../common/errors';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { REDIS } from '../../infrastructure/redis/redis.module';
import { AuditService } from '../audit/audit.service';
import { enterLead, type EntryActor } from '../leads/lead-entry';
import { budgetFromMessage, parseBedrooms } from '../leads/budget-parse';
import { uuidv7 } from '../../common/uuid';
import { startResponseSla } from '../sla/sla-clock';
import { toE164 } from '../leads/phone';
import { setLeadFollowUp } from '../tasks/follow-ups';
import { CaptchaFactory, CaptchaVerifier } from './captcha';
import { CaptureDto } from './intake.dto';
import { hashKey } from './intake-sources.service';

export interface CaptureMeta {
  ip?: string;
  origin?: string;
  requestId?: string;
}

export interface CaptureOutcome {
  /** Our reference for the submission, safe to show the sender. */
  reference: string;
  /** Where a plain HTML form should send the visitor next, if the source has a thank-you page. */
  redirectUrl: string | null;
}

export interface AdmitSource {
  id: string;
  organizationId: string;
  name: string;
  channel: LeadSource;
  projectId: string | null;
  owner: { id: string; status: MemberStatus } | null;
}

/** Budget and bedrooms read from what a buyer wrote. Nothing is filled in when it cannot be read. */
function fromMessage(message: string | undefined) {
  const budget = budgetFromMessage(message);
  return { budgetMinMinor: budget?.minMinor ?? null, budgetMaxMinor: budget?.maxMinor ?? null, bedrooms: parseBedrooms(message) };
}

export interface AdmitInput {
  name: string;
  /** Already in E.164. */
  phone: string;
  email?: string;
  city?: string;
  message?: string;
  /** The message was written by an AI (a voice agent's summary), not the buyer: budget and bedrooms are not read from it. */
  messageFromAi?: boolean;
  /** The person agreed to WhatsApp, SMS and email. Calling back is always allowed: they asked to be contacted. */
  whatsappEmailSmsConsent: boolean;
  consentSource: string;
  campaign: string | null;
  attribution: Record<string, string | null>;
  externalRef: string | null;
  payload: Prisma.InputJsonObject;
  meta: CaptureMeta;
  /** When the customer submitted it, if the channel says and it was earlier than now (an ad platform's lead time). */
  occurredAt?: Date;
}

export interface AdmitOutcome {
  intakeId: string;
  leadId: string | null;
  /** SEEN: this source already logged the same externalRef; nothing was changed. */
  status: 'CREATED' | 'REPEAT' | 'SEEN';
}

/** What the API sends back to a public sender. It never says whether the person was already known. */
const RECEIVED = 'received';
export { RECEIVED };

const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;

/**
 * Turns a submission from a website form or partner system into a lead.
 * Order: key, rate limit, source state, origin, validation, spam checks, idempotency, then the
 * same lead entry rules as manual entry. Every submission that reaches a source is logged.
 */
@Injectable()
export class CaptureService {
  readonly captcha: CaptchaVerifier;
  private readonly region: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(REDIS) private readonly redis: Redis,
    captcha: CaptchaFactory,
  ) {
    this.captcha = captcha.create();
    this.region = config.get<string>('DEFAULT_PHONE_REGION') ?? 'IN';
  }

  async capture(key: string | undefined, raw: Record<string, unknown>, meta: CaptureMeta): Promise<CaptureOutcome> {
    if (!key) throw new UnauthorizedException({ code: 'KEY_REQUIRED', message: 'Send the lead source key in X-Api-Key or the _key field' });
    const found = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string; source_id: string }[]>`SELECT * FROM intake_source_for_key(${hashKey(key)})`,
    );
    if (!found.length) throw new UnauthorizedException({ code: 'INVALID_KEY', message: 'This lead source key is not valid' });
    const { organization_id: organizationId, source_id: sourceId } = found[0];
    await this.rateLimit(sourceId);

    const ctx = { organizationId, userId: '' };

    const source = await this.db.tenant(ctx, (tx) =>
      tx.intakeSource.findFirstOrThrow({
        where: { id: sourceId, organizationId },
        include: { owner: { select: { id: true, status: true } } },
      }),
    );
    if (!source.active) throw forbidden('This lead source is switched off');
    if (source.kind !== 'WEB_FORM' && source.kind !== 'API') {
      const where: Record<string, string> = {
        EMAIL: 'This key belongs to an email alert source; forward alert emails to its address instead',
        GOOGLE_LEAD_FORM: 'This key belongs to a Google Ads lead form; Google sends its leads to /ingest/google-lead-forms',
        META_LEAD_ADS: 'This key belongs to a Meta lead ads source; Meta sends its leads to /ingest/meta-lead-ads',
        WHATSAPP: 'This key belongs to a WhatsApp number; WhatsApp messages arrive through /ingest/whatsapp',
        VOICE_AGENT: 'This key belongs to a voice agent; its calls arrive through /ingest/voice/elevenlabs',
      };
      throw new HttpException(
        { code: 'WRONG_SOURCE_KIND', message: where[source.kind] ?? 'This key cannot be used here' },
        HttpStatus.FORBIDDEN,
      );
    }
    const origin = meta.origin?.toLowerCase();
    if (source.kind === 'WEB_FORM' && origin && source.allowedOrigins.length && !source.allowedOrigins.includes(origin)) {
      throw new HttpException(
        { code: 'ORIGIN_NOT_ALLOWED', message: 'This website is not allowed to send leads to this source' },
        HttpStatus.FORBIDDEN,
      );
    }

    const dto = plainToInstance(CaptureDto, raw, { excludeExtraneousValues: false });
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: false });
    const payload = sanitise(dto);
    const log = (status: IntakeStatus, reason: string | null, leadId: string | null = null, externalRef: string | null = null) =>
      this.db.tenant(ctx, (tx) => this.writeIntake(tx, { organizationId, sourceId, status, reason, leadId, externalRef, payload, meta }));

    if (errors.length) {
      const fields = errors.map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`);
      await log('REJECTED', fields.join('; '));
      throw businessRule('VALIDATION_FAILED', 'Some fields are missing or invalid', { errors: fields });
    }
    if (dto.website) {
      // Honeypot filled: almost certainly a bot. Answer as if accepted so it learns nothing.
      const r = await log('SPAM', 'honeypot field filled');
      return { reference: r.id, redirectUrl: source.redirectUrl };
    }
    if (source.kind === 'WEB_FORM' && this.captcha.enabled) {
      const check = await this.captcha.verify(dto['cf-turnstile-response'], meta.ip);
      if (!check.ok) {
        await log('SPAM', `captcha: ${check.reason ?? 'failed'}`);
        throw businessRule('CAPTCHA_FAILED', 'Please complete the "I am human" check and try again');
      }
    }
    const phone = toE164(dto.phone, this.region);
    if (!phone) {
      await log('REJECTED', 'phone: not a valid phone number');
      throw businessRule('VALIDATION_FAILED', 'The phone number is not valid', { errors: ['phone: not a valid phone number'] });
    }

    const attribution: Record<string, string | null> = { intakeSource: source.name, pageUrl: dto.page_url ?? null };
    for (const k of UTM) if (dto[k]) attribution[k] = dto[k]!;
    const consent = !!dto.consent;
    const r = await this.admit(source, {
      name: dto.name,
      phone,
      email: dto.email,
      city: dto.city,
      message: dto.message,
      whatsappEmailSmsConsent: consent,
      consentSource: consent ? `Consent box on "${source.name}"` : `Submitted "${source.name}"`,
      campaign: dto.utm_campaign ?? source.campaign,
      attribution,
      externalRef: dto.external_id ?? null,
      payload,
      meta,
    });
    return { reference: r.intakeId, redirectUrl: source.redirectUrl };
  }

  /**
   * Makes or joins the lead for a submission that passed its channel's checks, and logs it, in one
   * transaction. Shared by website forms, partner systems and email alerts. A submission whose
   * externalRef the source has already logged is not entered again (status SEEN).
   */
  async admit(source: AdmitSource, a: AdmitInput): Promise<AdmitOutcome> {
    const { organizationId, id: sourceId } = source;
    const ctx = { organizationId, userId: '' };
    const actor: EntryActor = { organizationId, membershipId: null, ip: a.meta.ip, requestId: a.meta.requestId };
    const ownerId = source.owner?.status === 'ACTIVE' ? source.owner.id : null;
    // Two copies of one submission can race; the unique keys decide, and the loser re-reads.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.tenant(ctx, async (tx): Promise<AdmitOutcome> => {
          if (a.externalRef) {
            const seen = await tx.leadIntake.findFirst({
              where: { organizationId, sourceId, externalRef: a.externalRef },
              select: { id: true, leadId: true },
            });
            if (seen) return { intakeId: seen.id, leadId: seen.leadId, status: 'SEEN' };
          }
          // The intake's id is chosen first so the lead touch can name it (ADR 0033).
          const intakeId = uuidv7();
          const entry = await enterLead(tx, this.audit, actor, {
            contact: {
              fullName: a.name,
              phone: a.phone,
              email: a.email,
              city: a.city,
              // They asked to be contacted, so calling them back is expected.
              callOptIn: true,
              whatsappOptIn: a.whatsappEmailSmsConsent,
              smsOptIn: a.whatsappEmailSmsConsent,
              emailOptIn: a.whatsappEmailSmsConsent,
              consentSource: a.consentSource,
            },
            source: source.channel,
            sourceDetail: source.name,
            campaign: a.campaign,
            projectId: source.projectId,
            requirements: a.message ?? null,
            // F-19: budget and bedrooms the buyer wrote are filled in; the message itself is kept as written.
            ...(a.messageFromAi ? {} : fromMessage(a.message)),
            ownerId,
            origin: 'SYSTEM',
            attribution: a.attribution,
            touch: { type: 'intake', id: intakeId, occurredAt: a.occurredAt, intakeSourceId: sourceId },
          });
          const leadId = entry.kind === 'created' ? entry.lead.id : entry.leadId;
          // The source's owner, or whoever the assignment rules picked.
          const firstCallTo = entry.kind === 'created' ? entry.lead.ownerId : null;
          // A captured lead starts the response SLA; its first-call task is due at the same deadline.
          const responseDue = entry.kind === 'created' ? await startResponseSla(tx, organizationId, leadId) : null;
          if (firstCallTo) {
            const due = responseDue ?? new Date(Date.now() + 30 * 60_000);
            await setLeadFollowUp(
              tx,
              { organizationId, membershipId: null },
              leadId,
              due,
              `Call ${a.name} (new ${source.name} lead)`,
              firstCallTo,
            );
          }
          const status = entry.kind === 'created' ? 'CREATED' : 'REPEAT';
          const intake = await this.writeIntake(tx, {
            id: intakeId,
            organizationId,
            sourceId,
            status,
            reason: null,
            leadId,
            externalRef: a.externalRef,
            payload: a.payload,
            meta: a.meta,
          });
          await tx.intakeSource.update({ where: { id: sourceId }, data: { lastUsedAt: new Date() } });
          return { intakeId: intake.id, leadId, status };
        });
      } catch (e) {
        if (attempt < 2 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
        throw e;
      }
    }
  }

  /** Logs a submission that did not become a lead (rejected, spam, or an ad platform's test). A repeat of an already-logged externalRef is not logged twice. */
  async logRejected(
    source: AdmitSource,
    status: 'REJECTED' | 'SPAM' | 'TEST',
    reason: string,
    externalRef: string | null,
    payload: Prisma.InputJsonObject,
    meta: CaptureMeta,
  ): Promise<{ intakeId: string; seen: boolean }> {
    const ctx = { organizationId: source.organizationId, userId: '' };
    return this.db.tenant(ctx, async (tx) => {
      if (externalRef) {
        const seen = await tx.leadIntake.findFirst({
          where: { organizationId: source.organizationId, sourceId: source.id, externalRef },
          select: { id: true },
        });
        if (seen) return { intakeId: seen.id, seen: true };
      }
      const r = await this.writeIntake(tx, {
        organizationId: source.organizationId,
        sourceId: source.id,
        status,
        reason,
        leadId: null,
        externalRef,
        payload,
        meta,
      });
      return { intakeId: r.id, seen: false };
    });
  }

  private writeIntake(
    tx: Tx,
    i: {
      id?: string;
      organizationId: string;
      sourceId: string;
      status: IntakeStatus;
      reason: string | null;
      leadId: string | null;
      externalRef: string | null;
      payload: Prisma.InputJsonObject;
      meta: CaptureMeta;
    },
  ) {
    return tx.leadIntake.create({
      data: {
        ...(i.id ? { id: i.id } : {}),
        organizationId: i.organizationId,
        sourceId: i.sourceId,
        status: i.status,
        reason: i.reason?.slice(0, 1000),
        leadId: i.leadId,
        externalRef: i.externalRef,
        payload: i.payload,
        ip: i.meta.ip,
        origin: i.meta.origin?.slice(0, 200),
      },
      select: { id: true },
    });
  }

  /** A fixed window per source and minute, shared by every API instance through Redis. */
  async rateLimit(sourceId: string) {
    const limit = this.config.get<number>('INTAKE_RATE_PER_MINUTE', 60);
    const k = `intake:rate:${sourceId}:${Math.floor(Date.now() / 60_000)}`;
    const n = await this.redis.incr(k);
    if (n === 1) await this.redis.expire(k, 120);
    if (n > limit) {
      throw new HttpException(
        { code: 'RATE_LIMITED', message: 'This lead source is receiving too many submissions; try again in a minute' },
        429,
      );
    }
  }
}

/** What is kept from a submission: the known fields only, without the key or the CAPTCHA token. */
function sanitise(dto: CaptureDto): Prisma.InputJsonObject {
  const keep = ['name', 'phone', 'email', 'city', 'message', 'consent', 'external_id', ...UTM, 'page_url', 'website'] as const;
  const out: Record<string, string | boolean> = {};
  for (const k of keep) {
    const v = (dto as unknown as Record<string, unknown>)[k];
    if (typeof v === 'string') out[k] = v.slice(0, 2000);
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}
