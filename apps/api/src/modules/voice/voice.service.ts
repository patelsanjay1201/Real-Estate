import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@reos/db';
import type Redis from 'ioredis';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { REDIS } from '../../infrastructure/redis/redis.module';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import { CaptureService } from '../intake/capture.service';
import { sourceSecretContext } from '../intake/intake-sources.service';
import { contactByPhone, openLeadFor, personContactIds, visibleLead } from '../leads/lead-lookup';
import { toE164 } from '../leads/phone';
import { onAgentCallAnswered } from '../tasks/auto-follow-ups';
import { refreshNextFollowUp } from '../tasks/follow-ups';
import { type AgentCall, agentIdOf, elevenLabsSignatureValid, readAgentEvent, structuredFields } from './elevenlabs-webhook';

const LAST_WEBHOOK = 'voice:last-webhook';

export const CALL_INCLUDE = { source: { select: { id: true, name: true } } } satisfies Prisma.CallInclude;
export type CallRow = Prisma.CallGetPayload<{ include: typeof CALL_INCLUDE }>;

/**
 * AI voice agent calls (ADR 0015). ElevenLabs Agents answers or places the call (over Exotel, Twilio
 * or a SIP trunk, set up in ElevenLabs) and sends a signed webhook when it ends. Each call becomes a
 * structured call record on the person's lead; a caller without an open lead becomes a new lead.
 * What the agent wrote (summary, requirements, intent, next step) is stored as AI_SUGGESTED.
 */
@Injectable()
export class VoiceService {
  private readonly logger = new Logger('VoiceAgent');
  private readonly region: string;
  readonly configured: boolean;

  constructor(
    private readonly db: PrismaService,
    private readonly capture: CaptureService,
    private readonly secrets: SecretBox,
    config: ConfigService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.region = config.get<string>('DEFAULT_PHONE_REGION') ?? 'IN';
    this.configured = config.get<string>('VOICE_PROVIDER') === 'elevenlabs';
  }

  lastWebhookAt(): Promise<string | null> {
    return this.redis.get(LAST_WEBHOOK);
  }

  /**
   * Checks and records one ElevenLabs webhook. The agent id in the body finds the source and its
   * secret; nothing is written until the signature over the raw body checks out with that secret.
   */
  async receiveWebhook(raw: Buffer | undefined, signature: string | undefined): Promise<{ recorded: boolean; reason?: string }> {
    if (!this.configured)
      throw new HttpException({ code: 'NOT_CONNECTED', message: 'The voice agent is not set up on this server' }, HttpStatus.NOT_FOUND);
    const unauthorized = () =>
      new HttpException({ code: 'BAD_SIGNATURE', message: 'The ElevenLabs-Signature header is missing or wrong' }, HttpStatus.UNAUTHORIZED);
    if (!raw || !signature) throw unauthorized();
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new HttpException({ code: 'BAD_BODY', message: 'The body is not JSON' }, HttpStatus.BAD_REQUEST);
    }
    const agentId = agentIdOf(body);
    const found = agentId
      ? (
          await this.db.global(
            (tx) =>
              tx.$queryRaw<
                { organization_id: string; source_id: string; active: boolean }[]
              >`SELECT * FROM intake_source_for_voice_agent(${agentId})`,
          )
        )[0]
      : undefined;
    // An unknown agent gets the same answer as a wrong signature: nothing about other organizations leaks.
    if (!found) throw unauthorized();
    const ctx = { organizationId: found.organization_id, userId: '' };
    const source = await this.db.tenant(ctx, (tx) =>
      tx.intakeSource.findFirstOrThrow({
        where: { id: found.source_id, organizationId: found.organization_id },
        include: { owner: { select: { id: true, status: true } } },
      }),
    );
    if (!source.secretCiphertext) throw unauthorized();
    let secret: string;
    try {
      secret = this.secrets.open(source.secretCiphertext, sourceSecretContext(source.organizationId, source.id));
    } catch {
      throw unauthorized();
    }
    if (!elevenLabsSignatureValid(raw, signature, secret)) throw unauthorized();
    await this.redis.set(LAST_WEBHOOK, new Date().toISOString());
    if (!source.active) return { recorded: false, reason: 'source switched off' };

    const event = readAgentEvent(body);
    if (event.kind === 'other') return { recorded: false, reason: event.reason };
    const phone = toE164(event.customerNumber, this.region);
    if (!phone) return { recorded: false, reason: 'not a valid phone number' };

    // Where it goes: the person's open lead; a new inquiry for an inbound caller; otherwise the contact only.
    let target = await this.db.tenant(ctx, async (tx) => {
      const open = await openLeadFor(tx, source.organizationId, phone);
      if (open) return open;
      const contact = await contactByPhone(tx, source.organizationId, phone);
      return contact ? { contactId: contact.id, leadId: null as string | null } : null;
    });
    const fields = event.kind === 'call' ? structuredFields(event.collected) : null;
    // A caller who becomes a new lead already gets a first-call task from capture.
    const existingLead = !!target?.leadId;
    if (!target?.leadId && event.kind === 'call' && event.direction === 'INBOUND') {
      const name = fields?.customerName ?? `Caller ${phone}`;
      await this.capture.admit(source, {
        name,
        phone,
        message: fields?.requirements ?? undefined,
        messageFromAi: true,
        // Calling the business asks for a call back; it is not consent to marketing messages.
        whatsappEmailSmsConsent: false,
        consentSource: `Called the voice agent ("${source.name}")`,
        campaign: source.campaign,
        attribution: { intakeSource: source.name, voice_agent_id: source.voiceAgentId },
        externalRef: `call:${event.conversationId}`,
        payload: {
          name,
          phone,
          voice_conversation_id: event.conversationId,
          ...(fields?.customerName ? { name_from: 'voice agent (AI)' } : { voice_no_name: true }),
        },
        meta: { origin: 'voice-agent' },
      });
      target = await this.db.tenant(ctx, (tx) => openLeadFor(tx, source.organizationId, phone));
    }
    if (!target) return { recorded: false, reason: 'outbound call to a number not in the CRM' };

    const t = target;
    try {
      await this.db.tenant(ctx, async (tx) => {
        const row = await tx.call.create({
          data: {
            organizationId: source.organizationId,
            sourceId: source.id,
            contactId: t.contactId,
            leadId: t.leadId,
            provider: 'elevenlabs',
            providerCallId: event.conversationId,
            direction: event.kind === 'call' ? event.direction : 'OUTBOUND',
            outcome: event.outcome,
            customerNumber: phone,
            agentNumber: event.agentNumber,
            startedAt: event.startedAt,
            durationSeconds: event.kind === 'call' ? event.durationSeconds : 0,
            ...(event.kind === 'call' ? callFields(event, fields!) : {}),
          },
          select: { id: true },
        });
        if (!t.leadId) return;
        await tx.leadActivity.create({
          data: {
            organizationId: source.organizationId,
            leadId: t.leadId,
            type: 'AI_CALL',
            origin: 'AI_SUGGESTED',
            body: event.kind === 'call' ? (event.summary ?? null) : null,
            data: {
              callId: row.id,
              direction: event.kind === 'call' ? event.direction : 'OUTBOUND',
              outcome: event.outcome,
              durationSeconds: event.kind === 'call' ? event.durationSeconds : 0,
              escalationRequested: fields?.escalationRequested ?? false,
              agent: source.name,
            },
          },
        });
        if (event.kind === 'call') {
          await tx.lead.updateMany({
            where: {
              id: t.leadId,
              organizationId: source.organizationId,
              OR: [{ lastInteractionAt: null }, { lastInteractionAt: { lt: event.startedAt } }],
            },
            data: { lastInteractionAt: event.startedAt },
          });
        }
        if (fields?.escalationRequested) await this.escalate(tx, source.organizationId, t.leadId, phone);
        if (event.kind === 'call' && event.outcome === 'ANSWERED' && existingLead) {
          await onAgentCallAnswered(
            tx,
            { organizationId: source.organizationId, leadId: t.leadId },
            {
              endedAt: new Date(event.startedAt.getTime() + event.durationSeconds * 1000),
              recommendation: fields?.followUpRecommendation ?? null,
              nextAction: fields?.nextAction ?? null,
            },
          );
        }
      });
    } catch (e) {
      // Resent webhook: the call is already recorded.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { recorded: false, reason: 'already recorded' };
      throw e;
    }
    return { recorded: true };
  }

  /** The person asked for a human: an urgent call-back task for the lead's owner. Unowned leads show the flag only. */
  private async escalate(tx: Prisma.TransactionClient, organizationId: string, leadId: string, phone: string) {
    const lead = await tx.lead.findFirst({
      where: { id: leadId, organizationId },
      select: { ownerId: true, owner: { select: { status: true } }, contact: { select: { fullName: true } } },
    });
    if (!lead?.ownerId || lead.owner?.status !== 'ACTIVE') return;
    await tx.task.create({
      data: {
        organizationId,
        title: `Call back ${lead.contact.fullName} (${phone}): asked the voice agent for a person`,
        type: 'CALL',
        priority: 'URGENT',
        origin: 'SYSTEM',
        dueAt: new Date(),
        assigneeId: lead.ownerId,
        leadId,
      },
    });
    await refreshNextFollowUp(tx, { organizationId }, leadId);
  }

  /** Calls with the lead's person, newest first. */
  list(ctx: TenantContext, leadId: string, q: { limit: number; cursor?: string }) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await visibleLead(tx, ctx, leadId);
      const contactIds = await personContactIds(tx, ctx.organizationId, lead.contactId);
      const rows = await tx.call.findMany({
        where: { organizationId: ctx.organizationId, contactId: { in: contactIds } },
        include: CALL_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }
}

function callFields(event: AgentCall, f: ReturnType<typeof structuredFields>) {
  return {
    summary: event.summary,
    requirements: f.requirements,
    intent: f.intent,
    followUpRecommendation: f.followUpRecommendation,
    nextAction: f.nextAction,
    escalationRequested: f.escalationRequested,
    collected: event.collected as Prisma.InputJsonObject,
    transcript: event.transcript as Prisma.InputJsonArray,
  };
}
