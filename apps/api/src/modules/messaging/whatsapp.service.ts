import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@reos/db';
import type Redis from 'ioredis';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { businessRule, notFound } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { MetaGraph, MetaGraphError } from '../../infrastructure/meta/meta-graph';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { REDIS } from '../../infrastructure/redis/redis.module';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import { AuditService } from '../audit/audit.service';
import { CaptureService } from '../intake/capture.service';
import { sourceSecretContext } from '../intake/intake-sources.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { toE164 } from '../leads/phone';
import { markResponded } from '../sla/sla-clock';
import { readWhatsAppWebhook, statusMovesForward, type WaInbound, type WaStatus } from './whatsapp-webhook';

/** WhatsApp lets a business reply with free-form text for 24 hours after the customer's last message. */
export const SERVICE_WINDOW_MS = 24 * 60 * 60_000;
const LAST_WEBHOOK = 'whatsapp:last-webhook';
/** A delivery update can arrive before the send call has stored the message id; it waits here briefly. */
const PENDING_STATUS_TTL_S = 600;
const pendingKey = (sourceId: string, wamid: string) => `whatsapp:pending-status:${sourceId}:${wamid}`;

export const MESSAGE_INCLUDE = {
  sentBy: { select: { id: true, user: { select: { fullName: true } } } },
  source: { select: { id: true, name: true, whatsappDisplayPhone: true } },
} satisfies Prisma.MessageInclude;
export type MessageRow = Prisma.MessageGetPayload<{ include: typeof MESSAGE_INCLUDE }>;

export interface Conversation {
  /** The customer messaged within the last 24 hours, so a reply can be sent now. */
  windowOpen: boolean;
  windowClosesAt: Date | null;
  /** The number the customer last wrote to; replies go out from it. */
  number: { sourceId: string; name: string; displayPhone: string | null } | null;
  /** Why a reply cannot be sent now, or null when it can. */
  blockedReason: string | null;
}

/**
 * WhatsApp conversations through the Cloud API (ADR 0014). Customer messages arrive by webhook: a
 * message from someone without an open lead becomes a lead (like any captured inquiry); every
 * message is kept on the person's timeline. Members reply from the lead page, within the 24-hour
 * customer service window only: starting a conversation needs approved templates, which come later.
 */
@Injectable()
export class WhatsAppService {
  private readonly logger = new Logger('WhatsApp');
  private readonly region: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly capture: CaptureService,
    private readonly graph: MetaGraph,
    private readonly secrets: SecretBox,
    private readonly config: ConfigService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.region = config.get<string>('DEFAULT_PHONE_REGION') ?? 'IN';
  }

  get configured() {
    return this.graph.whatsappConfigured;
  }

  /** Meta's subscription check: echo the challenge only when the verify token matches. */
  verifyChallenge(mode?: string, token?: string, challenge?: string): string {
    const expected = this.config.get<string>('META_VERIFY_TOKEN');
    if (!this.configured || !expected || mode !== 'subscribe' || !token || !challenge || !safeEqual(token, expected)) {
      throw new HttpException({ code: 'VERIFY_FAILED', message: 'Verification failed' }, HttpStatus.FORBIDDEN);
    }
    return challenge;
  }

  /**
   * Accepts a signed webhook call and handles every message and status in it. Each step is
   * idempotent (message ids are unique per number), so when this fails part-way Meta's retry is safe.
   */
  async receiveWebhook(raw: Buffer | undefined, signature: string | undefined) {
    if (!this.configured)
      throw new HttpException({ code: 'NOT_CONNECTED', message: 'WhatsApp is not set up on this server' }, HttpStatus.NOT_FOUND);
    if (!raw || !signature || !this.signatureValid(raw, signature)) {
      throw new HttpException(
        { code: 'BAD_SIGNATURE', message: 'The X-Hub-Signature-256 header is missing or wrong' },
        HttpStatus.UNAUTHORIZED,
      );
    }
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new HttpException({ code: 'BAD_BODY', message: 'The body is not JSON' }, HttpStatus.BAD_REQUEST);
    }
    await this.redis.set(LAST_WEBHOOK, new Date().toISOString());
    const { messages, statuses } = readWhatsAppWebhook(body);
    const totals = { messages: 0, statuses: 0 };
    for (const m of messages) if ((await this.receiveMessage(m)) === 'stored') totals.messages++;
    for (const s of statuses) if (await this.receiveStatus(s)) totals.statuses++;
    return totals;
  }

  lastWebhookAt(): Promise<string | null> {
    return this.redis.get(LAST_WEBHOOK);
  }

  // ─── Incoming ──────────────────────────────────────────────────────────────

  private async sourceFor(phoneNumberId: string) {
    const found = await this.db.global(
      (tx) =>
        tx.$queryRaw<
          { organization_id: string; source_id: string; active: boolean }[]
        >`SELECT * FROM intake_source_for_whatsapp_number(${phoneNumberId})`,
    );
    return found[0] ?? null;
  }

  async receiveMessage(m: WaInbound): Promise<'stored' | 'seen' | 'ignored'> {
    const found = await this.sourceFor(m.phoneNumberId);
    if (!found?.active) return 'ignored';
    const organizationId = found.organization_id;
    const ctx = { organizationId, userId: '' };
    const phone = toE164(`+${m.waId}`, this.region);
    if (!phone) {
      this.logger.warn(`WhatsApp message ${m.wamid} has a sender that is not a valid phone number`);
      return 'ignored';
    }

    const before = await this.db.tenant(ctx, async (tx) => {
      const source = await tx.intakeSource.findFirstOrThrow({
        where: { id: found.source_id, organizationId },
        include: { owner: { select: { id: true, status: true } } },
      });
      const seen = await tx.message.findFirst({
        where: { organizationId, sourceId: source.id, providerMessageId: m.wamid },
        select: { id: true },
      });
      return { source, seen: !!seen, open: seen ? null : await openLeadFor(tx, organizationId, phone) };
    });
    if (before.seen) return 'seen';
    const { source } = before;

    let target = before.open;
    if (!target) {
      // Someone without an open lead: a new inquiry, entered like any captured lead.
      const name = m.profileName ?? `WhatsApp ${phone}`;
      const r = await this.capture.admit(source, {
        name: name.slice(0, 120),
        phone,
        message: m.body,
        // Writing to the business lets it reply (and call back); it is not consent to marketing messages.
        whatsappEmailSmsConsent: false,
        consentSource: `Messaged on WhatsApp ("${source.name}")`,
        campaign: source.campaign,
        attribution: { intakeSource: source.name, whatsapp_number: source.whatsappDisplayPhone ?? source.whatsappPhoneNumberId },
        externalRef: `wa:${m.wamid}`,
        payload: {
          name,
          phone,
          message: m.body.slice(0, 2000),
          whatsapp_message_id: m.wamid,
          ...(m.profileName ? {} : { whatsapp_no_profile_name: true }),
        },
        meta: { origin: 'whatsapp' },
      });
      target = await this.db.tenant(ctx, (tx) => openLeadFor(tx, organizationId, phone));
      if (!target && r.leadId) {
        const lead = await this.db.tenant(ctx, (tx) =>
          tx.lead.findFirst({ where: { id: r.leadId!, organizationId }, select: { id: true, contactId: true } }),
        );
        if (lead) target = { contactId: lead.contactId, leadId: lead.id };
      }
      if (!target) return 'ignored';
    }

    const t = target;
    try {
      await this.db.tenant(ctx, async (tx) => {
        const msg = await tx.message.create({
          data: {
            organizationId,
            sourceId: source.id,
            contactId: t.contactId,
            leadId: t.leadId,
            channel: 'WHATSAPP',
            direction: 'IN',
            providerMessageId: m.wamid,
            type: m.type,
            body: m.body,
            status: 'RECEIVED',
            at: m.at,
          },
          select: { id: true },
        });
        if (t.leadId) {
          await tx.leadActivity.create({
            data: {
              organizationId,
              leadId: t.leadId,
              type: 'MESSAGE_RECEIVED',
              origin: 'SYSTEM',
              body: m.body.slice(0, 2000),
              data: { channel: 'WHATSAPP', messageId: msg.id, number: source.whatsappDisplayPhone ?? source.name },
            },
          });
          await tx.lead.updateMany({
            where: { id: t.leadId, organizationId, OR: [{ lastInteractionAt: null }, { lastInteractionAt: { lt: m.at } }] },
            data: { lastInteractionAt: m.at },
          });
        }
      });
    } catch (e) {
      // The same message delivered twice at the same moment: the other copy stored it.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return 'seen';
      throw e;
    }
    return 'stored';
  }

  /** Applies a delivery update to a message sent from this app. Returns whether it changed anything. */
  async receiveStatus(s: WaStatus): Promise<boolean> {
    const found = await this.sourceFor(s.phoneNumberId);
    if (!found) return false;
    const ctx = { organizationId: found.organization_id, userId: '' };
    const applied = await this.db.tenant(ctx, (tx) => applyStatus(tx, found.organization_id, found.source_id, s));
    if (applied === 'unknown') {
      // Possibly a message whose send call has not finished saving its id; kept for a few minutes.
      await this.redis
        .multi()
        .hset(pendingKey(found.source_id, s.wamid), s.status, JSON.stringify(s))
        .expire(pendingKey(found.source_id, s.wamid), PENDING_STATUS_TTL_S)
        .exec();
      return false;
    }
    return applied === 'changed';
  }

  // ─── Outgoing ──────────────────────────────────────────────────────────────

  /** The conversation with a lead's contact, newest first, and whether a reply can be sent now. */
  list(ctx: TenantContext, leadId: string, q: { limit: number; cursor?: string }) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.visibleLead(tx, ctx, leadId);
      const contactIds = await this.contactIds(tx, ctx, lead.contactId);
      const rows = await tx.message.findMany({
        where: { organizationId: ctx.organizationId, contactId: { in: contactIds } },
        include: MESSAGE_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return { page: toPage(rows, q.limit, (r) => r), conversation: await this.conversation(tx, ctx, lead, contactIds) };
    });
  }

  /**
   * Sends a text reply to the lead's contact from the number they last wrote to. The message is
   * saved as SENDING first, so a crash between the provider call and the update is visible, never
   * silently lost; then it is marked SENT (accepted by WhatsApp) or FAILED with the reason.
   */
  async send(ctx: TenantContext, leadId: string, text: string): Promise<MessageRow> {
    if (!this.configured) throw businessRule('WHATSAPP_NOT_CONNECTED', 'WhatsApp is not connected on this server');
    const body = text.trim();
    if (!body) throw businessRule('EMPTY_MESSAGE', 'Write a message first');

    const prepared = await this.db.tenant(ctx, async (tx) => {
      const lead = await this.visibleLead(tx, ctx, leadId);
      if (lead.mergedIntoId) throw businessRule('LEAD_MERGED', 'This lead was merged into another; reply from that lead');
      const contactIds = await this.contactIds(tx, ctx, lead.contactId);
      const conv = await this.conversation(tx, ctx, lead, contactIds);
      if (conv.blockedReason) throw businessRule(conv.blockedReason, blockedMessage(conv.blockedReason));
      const source = await tx.intakeSource.findFirstOrThrow({ where: { id: conv.number!.sourceId, organizationId: ctx.organizationId } });
      const token = this.secrets.open(source.secretCiphertext!, sourceSecretContext(ctx.organizationId, source.id));
      const msg = await tx.message.create({
        data: {
          organizationId: ctx.organizationId,
          sourceId: source.id,
          contactId: lead.contactId,
          leadId: lead.id,
          channel: 'WHATSAPP',
          direction: 'OUT',
          type: 'text',
          body,
          status: 'SENDING',
          sentById: ctx.membershipId,
        },
        select: { id: true },
      });
      await this.audit.record(tx, ctx, {
        action: 'message.send_requested',
        entityType: 'lead',
        entityId: lead.id,
        after: { messageId: msg.id, channel: 'WHATSAPP', sourceId: source.id, length: body.length },
      });
      return { messageId: msg.id, token, phoneNumberId: source.whatsappPhoneNumberId!, to: lead.contact.phone, sourceId: source.id };
    });

    let wamid: string | null = null;
    let error: string | null = null;
    try {
      wamid = await this.graph.sendWhatsAppText(prepared.phoneNumberId, prepared.token, prepared.to, body);
    } catch (e) {
      error = e instanceof MetaGraphError ? e.message : 'Could not send the message';
      this.logger.warn(`WhatsApp send for lead ${leadId} failed: ${error}`);
    }

    await this.db.tenant(ctx, async (tx) => {
      const now = new Date();
      await tx.message.update({
        where: { id: prepared.messageId },
        data: wamid ? { status: 'SENT', providerMessageId: wamid, statusAt: now } : { status: 'FAILED', error, statusAt: now },
      });
      if (wamid) {
        await tx.leadActivity.create({
          data: {
            organizationId: ctx.organizationId,
            leadId,
            type: 'MESSAGE_SENT',
            origin: 'HUMAN',
            actorId: ctx.membershipId,
            body: body.slice(0, 2000),
            data: { channel: 'WHATSAPP', messageId: prepared.messageId },
          },
        });
        await tx.lead.update({ where: { id: leadId }, data: { lastInteractionAt: now } });
        // A reply to the customer is a response: it stops the response SLA.
        await markResponded(tx, ctx.organizationId, leadId, now);
      }
      await this.audit.record(tx, ctx, {
        action: wamid ? 'message.sent' : 'message.failed',
        entityType: 'lead',
        entityId: leadId,
        after: { messageId: prepared.messageId, ...(error ? { error } : {}) },
      });
    });

    if (wamid) await this.applyPending(ctx.organizationId, prepared.sourceId, wamid);
    return this.db.tenant(ctx, (tx) =>
      tx.message.findFirstOrThrow({ where: { id: prepared.messageId, organizationId: ctx.organizationId }, include: MESSAGE_INCLUDE }),
    );
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async applyPending(organizationId: string, sourceId: string, wamid: string) {
    const key = pendingKey(sourceId, wamid);
    const pending = await this.redis.hgetall(key);
    const list = Object.values(pending)
      .map((v) => JSON.parse(v) as WaStatus)
      .sort((a, b) => order(a.status) - order(b.status));
    if (!list.length) return;
    await this.redis.del(key);
    await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      for (const s of list) await applyStatus(tx, organizationId, sourceId, { ...s, at: new Date(s.at) });
    });
  }

  private async visibleLead(tx: Tx, ctx: TenantContext, leadId: string) {
    const scope = await leadScopeWhere(tx, ctx);
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, scope] },
      select: { id: true, contactId: true, mergedIntoId: true, contact: { select: { phone: true, dnd: true } } },
    });
    if (!lead) throw notFound('Lead');
    return lead;
  }

  /** The contact and any contacts merged into it: their messages are one conversation. */
  private async contactIds(tx: Tx, ctx: TenantContext, contactId: string) {
    const merged = await tx.contact.findMany({
      where: { organizationId: ctx.organizationId, mergedIntoId: contactId },
      select: { id: true },
    });
    return [contactId, ...merged.map((c) => c.id)];
  }

  private async conversation(tx: Tx, ctx: TenantContext, lead: { contact: { dnd: boolean } }, contactIds: string[]): Promise<Conversation> {
    const last = await tx.message.findFirst({
      where: { organizationId: ctx.organizationId, contactId: { in: contactIds }, direction: 'IN' },
      orderBy: { at: 'desc' },
      include: { source: { select: { id: true, name: true, whatsappDisplayPhone: true, active: true, secretCiphertext: true } } },
    });
    const closesAt = last ? new Date(last.at.getTime() + SERVICE_WINDOW_MS) : null;
    const windowOpen = !!closesAt && closesAt.getTime() > Date.now();
    const blockedReason = !this.configured
      ? 'WHATSAPP_NOT_CONNECTED'
      : lead.contact.dnd
        ? 'DO_NOT_DISTURB'
        : !last
          ? 'NO_CONVERSATION'
          : !windowOpen
            ? 'WINDOW_CLOSED'
            : !last.source.active
              ? 'NUMBER_SWITCHED_OFF'
              : !last.source.secretCiphertext
                ? 'WHATSAPP_TOKEN_MISSING'
                : null;
    return {
      windowOpen,
      windowClosesAt: closesAt,
      number: last ? { sourceId: last.source.id, name: last.source.name, displayPhone: last.source.whatsappDisplayPhone } : null,
      blockedReason,
    };
  }

  private signatureValid(raw: Buffer, header: string): boolean {
    const secret = this.config.get<string>('META_APP_SECRET');
    if (!secret || !header.startsWith('sha256=')) return false;
    const expected = createHmac('sha256', secret).update(raw).digest('hex');
    return safeEqual(header.slice(7).toLowerCase(), expected);
  }
}

const BLOCKED: Record<string, string> = {
  WHATSAPP_NOT_CONNECTED: 'WhatsApp is not connected on this server',
  DO_NOT_DISTURB: 'This contact is marked Do not disturb',
  NO_CONVERSATION:
    'This person has not messaged you on WhatsApp yet. Starting a conversation needs an approved template, which is not available yet',
  WINDOW_CLOSED:
    'More than 24 hours have passed since their last message, so WhatsApp only allows approved templates, which are not available yet',
  NUMBER_SWITCHED_OFF: 'The WhatsApp number they wrote to is switched off',
  WHATSAPP_TOKEN_MISSING: 'No access token is saved for the WhatsApp number they wrote to',
};
export const blockedMessage = (code: string) => BLOCKED[code] ?? 'A reply cannot be sent now';

const order = (s: WaStatus['status']) => ({ SENT: 1, DELIVERED: 2, READ: 3, FAILED: 4 })[s];

/** The person's open lead (most recently active), found by phone, following contact merges. */
async function openLeadFor(tx: Tx, organizationId: string, phone: string) {
  const byPhone = await tx.contact.findUnique({
    where: { organizationId_phone: { organizationId, phone } },
    select: { id: true, mergedIntoId: true },
  });
  if (!byPhone) return null;
  const contactId = byPhone.mergedIntoId ?? byPhone.id;
  const lead = await tx.lead.findFirst({
    where: { organizationId, contactId, mergedIntoId: null, stage: { category: 'OPEN' } },
    orderBy: [{ lastInteractionAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    select: { id: true },
  });
  return lead ? { contactId, leadId: lead.id as string | null } : null;
}

async function applyStatus(tx: Tx, organizationId: string, sourceId: string, s: WaStatus): Promise<'changed' | 'unchanged' | 'unknown'> {
  const msg = await tx.message.findFirst({
    where: { organizationId, sourceId, providerMessageId: s.wamid, direction: 'OUT' },
    select: { id: true, status: true },
  });
  if (!msg) return 'unknown';
  if (!statusMovesForward(msg.status, s.status)) return 'unchanged';
  // Conditional on the status read, so two updates racing cannot move it backwards.
  const r = await tx.message.updateMany({
    where: { id: msg.id, organizationId, status: msg.status },
    data: {
      status: s.status,
      statusAt: s.at,
      ...(s.status === 'FAILED' ? { error: s.error ?? 'WhatsApp could not deliver the message' } : {}),
    },
  });
  return r.count ? 'changed' : 'unchanged';
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
