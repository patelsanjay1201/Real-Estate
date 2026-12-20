import { Injectable } from '@nestjs/common';
import { IntakeKind, IntakeStatus, MetaEventStatus, Prisma } from '@reos/db';
import { createHash, randomBytes } from 'node:crypto';
import { businessRule, conflict, notFound, staleVersion } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import { uuidv7 } from '../../common/uuid';
import { AuditService } from '../audit/audit.service';
import * as D from './intake.dto';
import { pickableCampaign } from '../campaigns/campaign-match';

export const SOURCE_INCLUDE = {
  project: { select: { id: true, name: true } },
  owner: { select: { id: true, status: true, user: { select: { fullName: true } } } },
  campaignRef: { select: { id: true, code: true, name: true, status: true } },
} satisfies Prisma.IntakeSourceInclude;
export type SourceRow = Prisma.IntakeSourceGetPayload<{ include: typeof SOURCE_INCLUDE }>;

/**
 * Keys look like rk_ followed by 32 random URL-safe characters (192 bits). An email source's key
 * goes into an email address, where letter case is not reliably kept, so it is 40 lowercase hex
 * characters instead (160 bits).
 */
export function newKey(kind: IntakeKind = 'API') {
  const key = kind === 'EMAIL' ? `rk_${randomBytes(20).toString('hex')}` : `rk_${randomBytes(24).toString('base64url')}`;
  return { key, hash: hashKey(key), prefix: key.slice(0, 11) };
}
/** What a source's stored credential is bound to: it cannot be decrypted as another source's. */
export const sourceSecretContext = (organizationId: string, sourceId: string) => `intake_source:${organizationId}:${sourceId}`;
export const hashKey = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex');

@Injectable()
export class IntakeSourcesService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly secrets: SecretBox,
  ) {}

  list(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.intakeSource.findMany({
        where: { organizationId: ctx.organizationId },
        include: SOURCE_INCLUDE,
        orderBy: [{ active: 'desc' }, { name: 'asc' }],
      });
      const counts = await tx.leadIntake.groupBy({
        by: ['sourceId', 'status'],
        where: { organizationId: ctx.organizationId, createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } },
        _count: { _all: true },
      });
      return rows.map((r) => ({ row: r, last30Days: tally(counts.filter((c) => c.sourceId === r.id)) }));
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.find(tx, ctx, id));
  }

  /** Creates the source and returns its key. The key is shown once; only its hash is kept. */
  create(ctx: TenantContext, dto: D.CreateIntakeSourceDto) {
    return this.db.tenant(ctx, async (tx) => {
      await this.checkProject(tx, ctx, dto.projectId);
      if (dto.ownerId) await this.checkOwner(tx, ctx, dto.ownerId);
      if (dto.campaignId) await pickableCampaign(tx, ctx.organizationId, dto.campaignId);
      if (dto.kind === 'META_LEAD_ADS' && !dto.metaPageId) throw businessRule('META_PAGE_REQUIRED', 'Enter the Facebook Page id');
      if (dto.kind === 'WHATSAPP' && !dto.whatsappPhoneNumberId)
        throw businessRule('WHATSAPP_NUMBER_REQUIRED', 'Enter the WhatsApp phone number id');
      if (dto.kind === 'VOICE_AGENT' && !dto.voiceAgentId) throw businessRule('VOICE_AGENT_REQUIRED', 'Enter the ElevenLabs agent id');
      const { key, hash, prefix } = newKey(dto.kind);
      const id = uuidv7();
      const meta = dto.kind === 'META_LEAD_ADS';
      const wa = dto.kind === 'WHATSAPP';
      const voice = dto.kind === 'VOICE_AGENT';
      const nameTaken = await this.nameTaken(tx, ctx, dto.name);
      const source = await tx.intakeSource
        .create({
          data: {
            id,
            organizationId: ctx.organizationId,
            name: dto.name,
            kind: dto.kind,
            channel: dto.channel,
            projectId: dto.projectId,
            campaign: dto.campaign || null,
            campaignId: dto.campaignId ?? null,
            ownerId: dto.ownerId,
            allowedOrigins: normaliseOrigins(dto.allowedOrigins),
            allowedSenders: normaliseSenders(dto.allowedSenders),
            metaPageId: meta ? dto.metaPageId : null,
            metaFormIds: meta ? [...new Set(dto.metaFormIds ?? [])] : [],
            ...(meta && dto.metaPageToken ? this.sealToken(ctx.organizationId, id, dto.metaPageToken) : {}),
            whatsappPhoneNumberId: wa ? dto.whatsappPhoneNumberId : null,
            whatsappDisplayPhone: wa ? dto.whatsappDisplayPhone || null : null,
            ...(wa && dto.whatsappToken ? this.sealToken(ctx.organizationId, id, dto.whatsappToken) : {}),
            voiceAgentId: voice ? dto.voiceAgentId : null,
            ...(voice && dto.voiceWebhookSecret ? this.sealToken(ctx.organizationId, id, dto.voiceWebhookSecret) : {}),
            redirectUrl: dto.redirectUrl,
            keyHash: hash,
            keyPrefix: prefix,
            createdById: ctx.membershipId,
          },
          include: SOURCE_INCLUDE,
        })
        .catch(uniqueViolation(nameTaken, wa ? 'NUMBER' : voice ? 'AGENT' : null));
      await this.audit.record(tx, ctx, {
        action: 'intake_source.created',
        entityType: 'intake_source',
        entityId: source.id,
        after: { ...withoutSecret(dto), keyPrefix: prefix },
      });
      return { source, key };
    });
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateIntakeSourceDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      if (dto.projectId) await this.checkProject(tx, ctx, dto.projectId);
      if (dto.ownerId) await this.checkOwner(tx, ctx, dto.ownerId);
      if (dto.campaignId) await pickableCampaign(tx, ctx.organizationId, dto.campaignId);
      const meta = before.kind === 'META_LEAD_ADS';
      if (!meta && (dto.metaPageId !== undefined || dto.metaFormIds !== undefined || dto.metaPageToken !== undefined)) {
        throw businessRule('NOT_A_META_SOURCE', 'Page id, form ids and Page token apply only to Meta lead ads sources');
      }
      const wa = before.kind === 'WHATSAPP';
      if (!wa && (dto.whatsappPhoneNumberId !== undefined || dto.whatsappDisplayPhone !== undefined || dto.whatsappToken !== undefined)) {
        throw businessRule('NOT_A_WHATSAPP_SOURCE', 'Phone number id, display number and token apply only to WhatsApp sources');
      }
      if (before.kind !== 'VOICE_AGENT' && (dto.voiceAgentId !== undefined || dto.voiceWebhookSecret !== undefined)) {
        throw businessRule('NOT_A_VOICE_SOURCE', 'Agent id and webhook secret apply only to voice agent sources');
      }
      const nameTaken = dto.name !== undefined && dto.name !== before.name && (await this.nameTaken(tx, ctx, dto.name));
      const after = await tx.intakeSource
        .update({
          where: { id },
          data: {
            name: dto.name,
            channel: dto.channel,
            projectId: dto.projectId,
            campaign: dto.campaign === undefined ? undefined : dto.campaign || null,
            campaignId: dto.campaignId,
            ownerId: dto.ownerId,
            allowedOrigins: dto.allowedOrigins === undefined ? undefined : normaliseOrigins(dto.allowedOrigins),
            allowedSenders: dto.allowedSenders === undefined ? undefined : normaliseSenders(dto.allowedSenders),
            metaPageId: dto.metaPageId,
            metaFormIds: dto.metaFormIds === undefined ? undefined : [...new Set(dto.metaFormIds)],
            ...(dto.metaPageToken ? this.sealToken(ctx.organizationId, id, dto.metaPageToken) : {}),
            whatsappPhoneNumberId: dto.whatsappPhoneNumberId,
            whatsappDisplayPhone: dto.whatsappDisplayPhone === undefined ? undefined : dto.whatsappDisplayPhone || null,
            ...(dto.whatsappToken ? this.sealToken(ctx.organizationId, id, dto.whatsappToken) : {}),
            voiceAgentId: dto.voiceAgentId,
            ...(dto.voiceWebhookSecret ? this.sealToken(ctx.organizationId, id, dto.voiceWebhookSecret) : {}),
            redirectUrl: dto.redirectUrl,
            active: dto.active,
            version: { increment: 1 },
          },
          include: SOURCE_INCLUDE,
        })
        .catch(
          uniqueViolation(nameTaken, dto.whatsappPhoneNumberId !== undefined ? 'NUMBER' : dto.voiceAgentId !== undefined ? 'AGENT' : null),
        );
      const changed = Object.keys(withoutSecret(dto)).filter((k) => (dto as Record<string, unknown>)[k] !== undefined);
      await this.audit.record(tx, ctx, {
        action: dto.active === false ? 'intake_source.disabled' : dto.active === true ? 'intake_source.enabled' : 'intake_source.updated',
        entityType: 'intake_source',
        entityId: id,
        before: Object.fromEntries(changed.map((k) => [k, (before as Record<string, unknown>)[k]])),
        after: withoutSecret(dto),
      });
      return after;
    });
  }

  /** Replaces the key. The old key stops working at once. */
  rotateKey(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id);
      const { key, hash, prefix } = newKey(before.kind);
      const source = await tx.intakeSource.update({
        where: { id },
        data: { keyHash: hash, keyPrefix: prefix, version: { increment: 1 } },
        include: SOURCE_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'intake_source.key_rotated',
        entityType: 'intake_source',
        entityId: id,
        before: { keyPrefix: before.keyPrefix },
        after: { keyPrefix: prefix },
      });
      return { source, key };
    });
  }

  intakes(ctx: TenantContext, sourceId: string, q: D.IntakeQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, sourceId);
      const rows = await tx.leadIntake.findMany({
        where: { organizationId: ctx.organizationId, sourceId, status: q.status as IntakeStatus | undefined },
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  /** Members who can be given a source's leads: active, and able to work leads. */
  owners(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) =>
      tx.membership.findMany({
        where: {
          organizationId: ctx.organizationId,
          status: 'ACTIVE',
          roles: { some: { role: { permissions: { some: { permissionKey: 'lead:update' } } } } },
        },
        select: { id: true, user: { select: { fullName: true } } },
        orderBy: { user: { fullName: 'asc' } },
      }),
    );
  }

  /** Meta lead events of a source, newest first: what is waiting, failed, or done. */
  metaEvents(ctx: TenantContext, sourceId: string, q: D.MetaEventQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, sourceId);
      const rows = await tx.metaLeadEvent.findMany({
        where: { organizationId: ctx.organizationId, sourceId, status: q.status as MetaEventStatus | undefined },
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  /** Puts a failed or ignored Meta lead back in the queue, for example after a new Page token was saved. */
  retryMetaEvent(ctx: TenantContext, sourceId: string, eventId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, sourceId);
      const ev = await tx.metaLeadEvent.findFirst({ where: { id: eventId, sourceId, organizationId: ctx.organizationId } });
      if (!ev) throw notFound('Meta lead');
      if (ev.status === 'DONE' || ev.status === 'PENDING')
        throw businessRule('NOT_RETRYABLE', 'Only failed or skipped Meta leads can be tried again');
      const after = await tx.metaLeadEvent.update({
        where: { id: ev.id },
        data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null },
      });
      await this.audit.record(tx, ctx, {
        action: 'meta_lead.retried',
        entityType: 'intake_source',
        entityId: sourceId,
        after: { eventId, leadgenId: ev.leadgenId, previousStatus: ev.status },
      });
      return after;
    });
  }

  /** The source's decrypted Page token and Page id, for a call to Meta made on a person's request. */
  metaCredentials(ctx: TenantContext, sourceId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const s = await this.find(tx, ctx, sourceId);
      if (s.kind !== 'META_LEAD_ADS' || !s.metaPageId) throw businessRule('NOT_A_META_SOURCE', 'This is not a Meta lead ads source');
      if (!s.secretCiphertext) throw businessRule('META_TOKEN_MISSING', 'Save a Page access token first');
      return { pageId: s.metaPageId, token: this.secrets.open(s.secretCiphertext, sourceSecretContext(ctx.organizationId, s.id)) };
    });
  }

  recordMetaSubscribed(ctx: TenantContext, sourceId: string) {
    return this.db.tenant(ctx, (tx) =>
      this.audit.record(tx, ctx, {
        action: 'intake_source.meta_subscribed',
        entityType: 'intake_source',
        entityId: sourceId,
        after: { subscribedFields: ['leadgen'] },
      }),
    );
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private sealToken(organizationId: string, sourceId: string, token: string) {
    return { secretCiphertext: this.secrets.seal(token, sourceSecretContext(organizationId, sourceId)), secretSetAt: new Date() };
  }

  private async nameTaken(tx: Tx, ctx: TenantContext, name: string) {
    return !!(await tx.intakeSource.findFirst({ where: { organizationId: ctx.organizationId, name }, select: { id: true } }));
  }

  private async find(tx: Tx, ctx: TenantContext, id: string): Promise<SourceRow> {
    const s = await tx.intakeSource.findFirst({ where: { id, organizationId: ctx.organizationId }, include: SOURCE_INCLUDE });
    if (!s) throw notFound('Lead source');
    return s;
  }

  private async lock(tx: Tx, ctx: TenantContext, id: string): Promise<SourceRow> {
    await tx.$queryRaw`SELECT id FROM intake_sources WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    return this.find(tx, ctx, id);
  }

  private async checkProject(tx: Tx, ctx: TenantContext, projectId?: string | null) {
    if (!projectId) return;
    const p = await tx.project.findFirst({ where: { id: projectId, organizationId: ctx.organizationId }, select: { id: true } });
    if (!p) throw businessRule('UNKNOWN_PROJECT', 'The project does not exist');
  }

  private async checkOwner(tx: Tx, ctx: TenantContext, ownerId: string) {
    const m = await tx.membership.findFirst({
      where: {
        id: ownerId,
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        roles: { some: { role: { permissions: { some: { permissionKey: 'lead:update' } } } } },
      },
      select: { id: true },
    });
    if (!m) throw businessRule('INVALID_OWNER', 'Leads can only go to an active member who can work leads');
  }
}

function tally(rows: { status: IntakeStatus; _count: { _all: number } }[]) {
  const t = { CREATED: 0, REPEAT: 0, REJECTED: 0, SPAM: 0, TEST: 0 };
  for (const r of rows) t[r.status] = r._count._all;
  return t;
}

/** Lowercase, without a trailing slash, no duplicates. Browsers send origins in this form. */
function normaliseOrigins(list?: string[]) {
  return [...new Set((list ?? []).map((o) => o.trim().toLowerCase().replace(/\/+$/, '')))];
}

/** The DTO without tokens, for audit records. */
function withoutSecret<T extends { metaPageToken?: string; whatsappToken?: string; voiceWebhookSecret?: string }>(
  dto: T,
): Record<string, unknown> {
  const { metaPageToken, whatsappToken, voiceWebhookSecret, ...rest } = dto;
  return {
    ...rest,
    ...(voiceWebhookSecret === undefined ? {} : { voiceWebhookSecret: '(replaced)' }),
    ...(metaPageToken === undefined ? {} : { metaPageToken: '(replaced)' }),
    ...(whatsappToken === undefined ? {} : { whatsappToken: '(replaced)' }),
  };
}

/** Lowercase full addresses or @domain entries, no duplicates. */
function normaliseSenders(list?: string[]) {
  return [...new Set((list ?? []).map((o) => o.trim().toLowerCase()))];
}

/**
 * A unique key was taken. The database does not say which one when the other row belongs to another
 * organization, so the name is checked first (within the organization) and anything else is the number.
 */
function uniqueViolation(nameTaken: boolean, other: 'NUMBER' | 'AGENT' | null) {
  return (e: unknown): never => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      if (!nameTaken && other === 'NUMBER')
        throw conflict('NUMBER_TAKEN', 'This WhatsApp number is already connected, in this or another organization');
      if (!nameTaken && other === 'AGENT')
        throw conflict('AGENT_TAKEN', 'This voice agent is already connected, in this or another organization');
      throw conflict('NAME_TAKEN', 'Another lead source already has this name');
    }
    throw e;
  };
}
