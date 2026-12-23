import { Injectable } from '@nestjs/common';
import { Prisma, type CampaignStatus } from '@reos/db';
import { businessRule, conflict, forbidden, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { activationProblem } from '../budgets/budget-gate';
import {
  ARCHIVABLE,
  codeFromName,
  isValidCode,
  normalizeCode,
  statusProblem,
  todayIn,
  typeForChannel,
  withSuffix,
  ymd,
} from './campaign-rules';
import { campaignScopeWhere, memberCompanyId, ownDraftsOnly } from './campaign-scope';
import * as D from './campaigns.dto';

export const CAMPAIGN_INCLUDE = {
  company: { select: { id: true, name: true } },
  project: { select: { id: true, name: true } },
  owner: { select: { id: true, status: true, user: { select: { fullName: true } } } },
  channelRef: { select: { key: true, label: true } },
  objectiveRef: { select: { key: true, label: true } },
  _count: { select: { externalRefs: true } },
} satisfies Prisma.CampaignInclude;
export type CampaignRow = Prisma.CampaignGetPayload<{ include: typeof CAMPAIGN_INCLUDE }>;

/** Fields recorded in the audit log, before and after a change. */
const AUDITED = [
  'companyId',
  'projectId',
  'code',
  'name',
  'description',
  'objective',
  'type',
  'channel',
  'ownerId',
  'status',
  'startDate',
  'endDate',
  'targetLocation',
  'targetAudience',
  'landingPage',
  'utmSource',
  'utmMedium',
] as const;

const toDate = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : new Date(`${v}T00:00:00Z`));

/**
 * Campaigns (ADR 0034): one company's marketing campaign, with a code that is also its utm_campaign tag.
 * Leads are linked to campaigns only through lead touches; nothing here changes a lead.
 */
@Injectable()
export class CampaignsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext, q: D.CampaignQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const scope = await campaignScopeWhere(tx, ctx);
      const filters: Prisma.CampaignWhereInput[] = [{ organizationId: ctx.organizationId }, scope];
      if (q.status) filters.push({ status: q.status });
      else if (!q.includeArchived) filters.push({ status: { not: 'ARCHIVED' } });
      if (q.channel) filters.push({ channel: q.channel });
      if (q.projectId) filters.push({ projectId: q.projectId });
      if (q.companyId) filters.push({ companyId: q.companyId });
      if (q.ownerId) filters.push({ ownerId: q.ownerId });
      // Running in the period: started by its end (or no start) and ending after its start (or open-ended).
      if (q.to) filters.push({ OR: [{ startDate: null }, { startDate: { lte: toDate(q.to)! } }] });
      if (q.from) filters.push({ OR: [{ endDate: null }, { endDate: { gte: toDate(q.from)! } }] });
      if (q.q) {
        filters.push({
          OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: normalizeCode(q.q), mode: 'insensitive' } }],
        });
      }
      // Newest first. UUIDv7 ids sort by creation time.
      return tx.campaign.findMany({
        where: { AND: filters },
        include: CAMPAIGN_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  /** Campaigns anyone entering leads or setting up lead sources may pick: every campaign not archived. */
  options(ctx: TenantContext, q: D.CampaignOptionsQuery) {
    if (!['campaign:read', 'lead:create', 'intake:manage'].some((p) => ctx.permissions.has(p as never))) throw forbidden();
    return this.db.tenant(ctx, (tx) =>
      tx.campaign.findMany({
        where: {
          organizationId: ctx.organizationId,
          status: { not: 'ARCHIVED' },
          ...(q.q
            ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: normalizeCode(q.q), mode: 'insensitive' } }] }
            : {}),
        },
        select: { id: true, code: true, name: true, status: true, company: { select: { id: true, name: true } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: 200,
      }),
    );
  }

  create(ctx: TenantContext, dto: D.CreateCampaignDto) {
    return this.db.tenant(ctx, async (tx) => {
      await this.checkCompany(tx, ctx, dto.companyId);
      if (dto.projectId) await this.checkProject(tx, ctx, dto.projectId, dto.companyId);
      await this.checkChannel(tx, ctx, dto.channel);
      if (dto.objective) await this.checkObjective(tx, ctx, dto.objective);
      let ownerId = dto.ownerId === undefined || dto.ownerId === null ? ctx.membershipId : dto.ownerId;
      if (ownDraftsOnly(ctx) && ownerId !== ctx.membershipId) {
        throw forbidden('You may only make campaigns that you own');
      }
      if (ownerId !== ctx.membershipId) ownerId = await this.checkOwner(tx, ctx, ownerId);
      this.checkDates(dto.startDate ?? null, dto.endDate ?? null);
      const code = dto.code !== undefined ? this.validCode(dto.code) : await this.freeCode(tx, ctx.organizationId, dto.name);
      await this.checkFree(tx, ctx, { code, companyId: dto.companyId, name: dto.name });
      const campaign = await tx.campaign
        .create({
          data: {
            organizationId: ctx.organizationId,
            companyId: dto.companyId,
            projectId: dto.projectId ?? null,
            code,
            name: dto.name,
            description: dto.description ?? null,
            objective: dto.objective ?? null,
            type: dto.type ?? typeForChannel(dto.channel),
            channel: dto.channel,
            ownerId,
            startDate: toDate(dto.startDate) ?? null,
            endDate: toDate(dto.endDate) ?? null,
            targetLocation: dto.targetLocation ?? null,
            targetAudience: dto.targetAudience ?? null,
            landingPage: dto.landingPage ?? null,
            utmSource: dto.utmSource ?? null,
            utmMedium: dto.utmMedium ?? null,
            createdById: ctx.membershipId,
          },
          include: CAMPAIGN_INCLUDE,
        })
        .catch(uniqueViolation);
      await this.audit.record(tx, ctx, {
        action: 'campaign.created',
        entityType: 'campaign',
        entityId: campaign.id,
        after: pick(campaign),
      });
      return campaign;
    });
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateCampaignDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lockVisible(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      if (before.status === 'ARCHIVED') throw businessRule('CAMPAIGN_ARCHIVED', 'An archived campaign cannot be changed');
      this.checkOwnDraft(ctx, before);
      const draft = before.status === 'DRAFT';
      if (dto.code !== undefined && normalizeCode(dto.code) !== before.code && !draft) {
        throw businessRule('CODE_LOCKED', 'The code can only be changed while the campaign is a draft, because links already use it');
      }
      if (dto.companyId !== undefined && dto.companyId !== before.companyId && !draft) {
        throw businessRule('COMPANY_LOCKED', 'The company can only be changed while the campaign is a draft');
      }
      const companyId = dto.companyId ?? before.companyId;
      if (dto.companyId !== undefined && dto.companyId !== before.companyId) await this.checkCompany(tx, ctx, dto.companyId);
      const projectId = dto.projectId === undefined ? before.projectId : dto.projectId;
      if (projectId && (dto.projectId !== undefined || dto.companyId !== undefined)) await this.checkProject(tx, ctx, projectId, companyId);
      if (dto.channel !== undefined && dto.channel !== before.channel) await this.checkChannel(tx, ctx, dto.channel);
      if (dto.objective && dto.objective !== before.objective) await this.checkObjective(tx, ctx, dto.objective);
      if (dto.ownerId !== undefined && dto.ownerId !== before.ownerId) {
        if (ownDraftsOnly(ctx)) throw forbidden('You may only own your campaigns yourself');
        if (dto.ownerId !== null) await this.checkOwner(tx, ctx, dto.ownerId);
      }
      const startDate = dto.startDate === undefined ? ymd(before.startDate) : dto.startDate;
      const endDate = dto.endDate === undefined ? ymd(before.endDate) : dto.endDate;
      this.checkDates(startDate, endDate);
      const status = dto.status ?? before.status;
      if (status !== before.status) {
        if (ownDraftsOnly(ctx)) throw forbidden('Someone with company-wide campaign access starts, pauses and completes campaigns');
        const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { timezone: true } });
        const problem = statusProblem({ from: before.status, to: status, today: todayIn(org.timezone), startDate, endDate });
        if (problem) throw businessRule(problem.code, problem.message);
        if (status === 'ACTIVE') {
          const blocked = await activationProblem(tx, {
            organizationId: ctx.organizationId,
            campaignId: id,
            type: dto.type ?? before.type,
          });
          if (blocked) throw businessRule(blocked.code, blocked.message);
        }
      } else if (before.status === 'ACTIVE' && endDate && dto.endDate !== undefined) {
        const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { timezone: true } });
        if (endDate < todayIn(org.timezone)) {
          throw businessRule('CAMPAIGN_ENDED', 'A running campaign cannot end in the past; complete it instead');
        }
      }
      await this.checkFree(tx, ctx, {
        id,
        code: dto.code === undefined ? undefined : this.validCode(dto.code),
        companyId,
        name: dto.name ?? before.name,
      });
      const after = await tx.campaign
        .update({
          where: { id: before.id },
          data: {
            companyId: dto.companyId,
            projectId: dto.projectId,
            code: dto.code === undefined ? undefined : this.validCode(dto.code),
            name: dto.name,
            description: dto.description,
            objective: dto.objective,
            type: dto.type,
            channel: dto.channel,
            ownerId: dto.ownerId,
            status: dto.status,
            statusChangedAt: status !== before.status ? new Date() : undefined,
            startDate: toDate(dto.startDate),
            endDate: toDate(dto.endDate),
            targetLocation: dto.targetLocation,
            targetAudience: dto.targetAudience,
            landingPage: dto.landingPage,
            utmSource: dto.utmSource,
            utmMedium: dto.utmMedium,
            version: { increment: 1 },
          },
          include: CAMPAIGN_INCLUDE,
        })
        .catch(uniqueViolation);
      const b = pick(before);
      const a = pick(after);
      const changed = AUDITED.filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]));
      if (changed.length) {
        await this.audit.record(tx, ctx, {
          action: status !== before.status ? 'campaign.status_changed' : 'campaign.updated',
          entityType: 'campaign',
          entityId: id,
          before: Object.fromEntries(changed.map((k) => [k, b[k]])),
          after: Object.fromEntries(changed.map((k) => [k, a[k]])),
        });
      }
      return after;
    });
  }

  archive(ctx: TenantContext, id: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lockVisible(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      if (before.status === 'ARCHIVED') return tx.campaign.findUniqueOrThrow({ where: { id }, include: CAMPAIGN_INCLUDE });
      this.checkOwnDraft(ctx, before);
      if (!ARCHIVABLE.includes(before.status)) {
        throw businessRule('CAMPAIGN_RUNNING', 'Pause or complete the campaign before archiving it');
      }
      const after = await tx.campaign.update({
        where: { id },
        data: { status: 'ARCHIVED', statusChangedAt: new Date(), version: { increment: 1 } },
        include: CAMPAIGN_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'campaign.archived',
        entityType: 'campaign',
        entityId: id,
        before: { status: before.status },
        after: { status: 'ARCHIVED' },
      });
      return after;
    });
  }

  // ─── Ad ids ────────────────────────────────────────────────────────────────

  externalRefs(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.visible(tx, ctx, id);
      return tx.campaignExternalRef.findMany({
        where: { organizationId: ctx.organizationId, campaignId: id },
        orderBy: [{ platform: 'asc' }, { level: 'asc' }, { id: 'asc' }],
      });
    });
  }

  /**
   * Saves an ad platform's id on the campaign, so leads that carry it are linked to the campaign from now on.
   * One id belongs to one campaign in the organization. Leads that arrived earlier keep their attribution.
   */
  addExternalRef(ctx: TenantContext, id: string, dto: D.CreateExternalRefDto) {
    return this.db.tenant(ctx, async (tx) => {
      const c = await this.lockVisible(tx, ctx, id);
      if (c.status === 'ARCHIVED') throw businessRule('CAMPAIGN_ARCHIVED', 'An archived campaign cannot be changed');
      this.checkOwnDraft(ctx, c);
      const taken = await tx.campaignExternalRef.findUnique({
        where: {
          organizationId_platform_level_externalId: {
            organizationId: ctx.organizationId,
            platform: dto.platform,
            level: dto.level,
            externalId: dto.externalId,
          },
        },
        select: { campaignId: true, campaign: { select: { code: true } } },
      });
      if (taken) {
        // Name the other campaign only when the member may see it.
        const other = taken.campaignId === id ? null : await this.visible(tx, ctx, taken.campaignId).catch(() => null);
        throw takenRef(taken.campaignId === id ? 'this' : (other?.code ?? 'another'));
      }
      const ref = await tx.campaignExternalRef
        .create({
          data: {
            organizationId: ctx.organizationId,
            campaignId: id,
            platform: dto.platform,
            level: dto.level,
            externalId: dto.externalId,
            label: dto.label ?? null,
            createdById: ctx.membershipId,
          },
        })
        .catch((e: unknown) => {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw takenRef('another');
          throw e;
        });
      await this.audit.record(tx, ctx, {
        action: 'campaign.external_ref_added',
        entityType: 'campaign',
        entityId: id,
        after: { refId: ref.id, platform: ref.platform, level: ref.level, externalId: ref.externalId, label: ref.label },
      });
      return ref;
    });
  }

  removeExternalRef(ctx: TenantContext, id: string, refId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const c = await this.lockVisible(tx, ctx, id);
      if (c.status === 'ARCHIVED') throw businessRule('CAMPAIGN_ARCHIVED', 'An archived campaign cannot be changed');
      this.checkOwnDraft(ctx, c);
      const ref = await tx.campaignExternalRef.findFirst({ where: { organizationId: ctx.organizationId, campaignId: id, id: refId } });
      if (!ref) throw notFound('Ad id');
      await tx.campaignExternalRef.delete({ where: { id: ref.id } });
      await this.audit.record(tx, ctx, {
        action: 'campaign.external_ref_removed',
        entityType: 'campaign',
        entityId: id,
        before: { refId: ref.id, platform: ref.platform, level: ref.level, externalId: ref.externalId, label: ref.label },
      });
    });
  }

  // ─── Checks ────────────────────────────────────────────────────────────────

  /** The campaign if the member may see it; another tenant's or an out-of-scope campaign is not found. */
  async visible(tx: Tx, ctx: TenantContext, id: string): Promise<CampaignRow> {
    const scope = await campaignScopeWhere(tx, ctx);
    const c = await tx.campaign.findFirst({
      where: { AND: [{ organizationId: ctx.organizationId, id }, scope] },
      include: CAMPAIGN_INCLUDE,
    });
    if (!c) throw notFound('Campaign');
    return c;
  }

  /** Locks the campaign row for the change, so two edits cannot both pass the version check. */
  private async lockVisible(tx: Tx, ctx: TenantContext, id: string) {
    await tx.$queryRaw`SELECT id FROM campaigns WHERE organization_id = ${ctx.organizationId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    return this.visible(tx, ctx, id);
  }

  private checkOwnDraft(ctx: TenantContext, c: { ownerId: string | null; createdById: string | null; status: CampaignStatus }) {
    if (!ownDraftsOnly(ctx)) return;
    const mine = c.ownerId === ctx.membershipId || c.createdById === ctx.membershipId;
    if (!mine || c.status !== 'DRAFT') throw forbidden('You may change only your own draft campaigns');
  }

  private async checkCompany(tx: Tx, ctx: TenantContext, companyId: string) {
    const co = await tx.company.findFirst({ where: { organizationId: ctx.organizationId, id: companyId }, select: { id: true } });
    if (!co) throw businessRule('INVALID_COMPANY', 'The company does not exist');
    // Company and branch scope work within the member's own company.
    if (ctx.scope === 'COMPANY' || ctx.scope === 'BRANCH') {
      const mine = await memberCompanyId(tx, ctx);
      if (mine && mine !== companyId) throw businessRule('INVALID_COMPANY', 'You can only make campaigns for your own company');
    }
  }

  private async checkProject(tx: Tx, ctx: TenantContext, projectId: string, companyId: string) {
    const p = await tx.project.findFirst({ where: { organizationId: ctx.organizationId, id: projectId }, select: { companyId: true } });
    if (!p) throw businessRule('INVALID_PROJECT', 'The project does not exist');
    if (p.companyId !== companyId) throw businessRule('INVALID_PROJECT', 'The project belongs to another company');
  }

  private async checkChannel(tx: Tx, ctx: TenantContext, key: string) {
    const c = await tx.campaignChannel.findFirst({ where: { organizationId: ctx.organizationId, key, active: true } });
    if (!c) throw businessRule('INVALID_CHANNEL', `There is no active channel ${key}`);
  }

  private async checkObjective(tx: Tx, ctx: TenantContext, key: string) {
    const o = await tx.campaignObjective.findFirst({ where: { organizationId: ctx.organizationId, key, active: true } });
    if (!o) throw businessRule('INVALID_OBJECTIVE', `There is no active objective ${key}`);
  }

  private async checkOwner(tx: Tx, ctx: TenantContext, ownerId: string) {
    const m = await tx.membership.findFirst({ where: { organizationId: ctx.organizationId, id: ownerId, status: 'ACTIVE' } });
    if (!m) throw businessRule('INVALID_OWNER', 'The owner must be an active member');
    return m.id;
  }

  /** Codes are unique in the organization and names in the company; the unique indexes back this up. */
  private async checkFree(tx: Tx, ctx: TenantContext, c: { id?: string; code?: string; companyId: string; name: string }) {
    const not = c.id ? { id: { not: c.id } } : {};
    if (c.code && (await tx.campaign.count({ where: { organizationId: ctx.organizationId, code: c.code, ...not } }))) {
      throw conflict('CODE_TAKEN', 'Another campaign already uses this code');
    }
    if (await tx.campaign.count({ where: { organizationId: ctx.organizationId, companyId: c.companyId, name: c.name, ...not } })) {
      throw conflict('NAME_TAKEN', 'The company already has a campaign with this name');
    }
  }

  private checkDates(start: string | null, end: string | null) {
    if (start && end && end < start) throw businessRule('INVALID_DATES', 'The end date must be on or after the start date');
  }

  private validCode(raw: string) {
    const code = normalizeCode(raw);
    if (!isValidCode(code)) {
      throw businessRule('INVALID_CODE', 'The code must be 2 to 40 letters and digits, in groups joined by dashes, like DIWALI-SKYVILLA');
    }
    return code;
  }

  /** A free code made from the name: DIWALI-SKYVILLA, then DIWALI-SKYVILLA-2 and so on. Used by the backfill too. */
  async freeCode(tx: Tx, organizationId: string, name: string) {
    const base = codeFromName(name);
    const stem = base.length >= 2 ? base : `CAMPAIGN${base ? `-${base}` : ''}`;
    const taken = new Set(
      (await tx.campaign.findMany({ where: { organizationId, code: { startsWith: stem.slice(0, 30) } }, select: { code: true } })).map(
        (c) => c.code,
      ),
    );
    for (let n = 1; ; n++) {
      const code = withSuffix(stem, n);
      if (!taken.has(code)) return code;
    }
  }
}

/** `on`: 'this' campaign, another campaign's code, or 'another' when the member may not see it. */
function takenRef(on: string) {
  if (on === 'this') return conflict('EXTERNAL_ID_TAKEN', 'This id is already saved on this campaign');
  const which = on === 'another' ? 'another campaign' : `campaign ${on}`;
  return conflict('EXTERNAL_ID_TAKEN', `This id is already saved on ${which}; one ad id belongs to one campaign`);
}

function uniqueViolation(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    const target = JSON.stringify(e.meta?.target ?? '');
    if (target.includes('code')) throw conflict('CODE_TAKEN', 'Another campaign already uses this code');
    throw conflict('NAME_TAKEN', 'The company already has a campaign with this name');
  }
  throw e;
}

/** The audited fields, with dates as YYYY-MM-DD. */
function pick(c: Prisma.CampaignGetPayload<object>) {
  const out: Record<(typeof AUDITED)[number], unknown> = {} as never;
  for (const k of AUDITED) {
    const v = c[k];
    out[k] = k === 'startDate' || k === 'endDate' ? ymd(v as Date | null) : v;
  }
  return out;
}
