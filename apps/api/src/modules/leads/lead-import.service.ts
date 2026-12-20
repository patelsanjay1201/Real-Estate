import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LeadSource, Prisma } from '@reos/db';
import { isEmail } from 'class-validator';
import { businessRule, notFound } from '../../common/errors';
import { PageQuery, toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { uuidv7 } from '../../common/uuid';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { parseBedrooms, parseBudget } from './budget-parse';
import { enterLead } from './lead-entry';
import type { ImportLeadRow, ImportLeadsDto } from './lead-import.dto';
import { toE164 } from './phone';

export type RowStatus = 'CREATED' | 'REPEAT' | 'REJECTED';
export interface RowResult {
  /** 1-based data row number, as the person sees it in their spreadsheet (header excluded). */
  row: number;
  status: RowStatus;
  leadId?: string;
  reason?: string;
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Source names people type, mapped to channels. Enum names work too. */
const SOURCE_ALIASES: Record<string, LeadSource> = {
  ...Object.fromEntries(Object.values(LeadSource).map((s) => [squash(s), s])),
  website: 'WEBSITE',
  landingpage: 'LANDING_PAGE',
  google: 'GOOGLE_ADS',
  googleads: 'GOOGLE_ADS',
  meta: 'META_ADS',
  metaads: 'META_ADS',
  facebook: 'FACEBOOK',
  fb: 'FACEBOOK',
  instagram: 'INSTAGRAM',
  ig: 'INSTAGRAM',
  '99acres': 'PORTAL_99ACRES',
  magicbricks: 'PORTAL_MAGICBRICKS',
  housing: 'PORTAL_HOUSING',
  housingcom: 'PORTAL_HOUSING',
  nobroker: 'PORTAL_NOBROKER',
  whatsapp: 'WHATSAPP',
  call: 'INCOMING_CALL',
  phone: 'INCOMING_CALL',
  incomingcall: 'INCOMING_CALL',
  email: 'EMAIL',
  walkin: 'WALK_IN',
  referral: 'REFERRAL',
  channelpartner: 'CHANNEL_PARTNER',
  broker: 'CHANNEL_PARTNER',
  csv: 'CSV_IMPORT',
};

const YES = new Set(['yes', 'y', 'true', '1', 'agreed']);
const NO = new Set(['no', 'n', 'false', '0']);

/**
 * Imports leads from a spreadsheet. Each row is checked and entered on its own, through the same
 * entry rules as manual entry, so one bad row never blocks the rest and a known person becomes a
 * repeat inquiry rather than a duplicate. A dry run reports what would happen without saving.
 */
@Injectable()
export class LeadImportService {
  private readonly region: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.region = config.get<string>('DEFAULT_PHONE_REGION') ?? 'IN';
  }

  async import(ctx: TenantContext, dto: ImportLeadsDto) {
    const lookups = await this.db.tenant(ctx, (tx) => this.lookups(tx, ctx, dto));
    const importId = uuidv7();
    const results: RowResult[] = [];
    /** phone|project pairs already seen in this file, for the dry run. */
    const seen = new Map<string, string>();

    for (const [i, raw] of dto.rows.entries()) {
      const row = i + 1;
      const parsed = this.parse(raw, dto, lookups);
      if ('reason' in parsed) {
        results.push({ row, status: 'REJECTED', reason: parsed.reason });
        continue;
      }
      const pairKey = `${parsed.phone}|${parsed.projectId ?? ''}`;
      if (dto.dryRun) {
        if (seen.has(pairKey)) {
          results.push({ row, status: 'REPEAT', reason: `same person as row ${seen.get(pairKey)}` });
          continue;
        }
        seen.set(pairKey, String(row));
        const open = await this.db.tenant(ctx, (tx) =>
          tx.lead.findFirst({
            where: {
              organizationId: ctx.organizationId,
              contact: { phone: parsed.phone },
              projectId: parsed.projectId,
              stage: { category: 'OPEN' },
            },
            select: { id: true },
          }),
        );
        results.push(open ? { row, status: 'REPEAT', leadId: open.id } : { row, status: 'CREATED' });
        continue;
      }
      try {
        const entry = await this.db.tenant(ctx, (tx) =>
          enterLead(tx, this.audit, ctx, {
            contact: {
              fullName: parsed.name,
              phone: parsed.phone,
              email: parsed.email,
              city: parsed.city,
              callOptIn: true,
              whatsappOptIn: parsed.consent,
              smsOptIn: parsed.consent,
              emailOptIn: parsed.consent,
              consentSource: parsed.consent ? `Consent column in import "${dto.fileName}"` : undefined,
            },
            source: parsed.source,
            sourceDetail: `Import: ${dto.fileName}`.slice(0, 200),
            campaign: parsed.campaign,
            projectId: parsed.projectId,
            requirements: parsed.message,
            budgetMinMinor: parsed.budgetMinMinor,
            budgetMaxMinor: parsed.budgetMaxMinor,
            preferredUnitTypeId: parsed.preferredUnitTypeId,
            bedrooms: parsed.bedrooms,
            ownerId: parsed.ownerId,
            origin: 'HUMAN',
            attribution: { importId, importRow: String(row) },
            touch: { type: 'csv_import', id: `${importId}:${row}` },
          }),
        );
        results.push(
          entry.kind === 'created' ? { row, status: 'CREATED', leadId: entry.lead.id } : { row, status: 'REPEAT', leadId: entry.leadId },
        );
      } catch (e) {
        // A clash with a row being entered at the same moment elsewhere: report it, keep going.
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          results.push({ row, status: 'REJECTED', reason: 'entered elsewhere at the same moment; import this row again' });
          continue;
        }
        throw e;
      }
    }

    const counts = {
      total: results.length,
      created: results.filter((r) => r.status === 'CREATED').length,
      repeated: results.filter((r) => r.status === 'REPEAT').length,
      rejected: results.filter((r) => r.status === 'REJECTED').length,
    };
    if (dto.dryRun) return { id: null, dryRun: true, fileName: dto.fileName, ...counts, results };

    const defaults = { ...dto.defaults };
    await this.db.tenant(ctx, async (tx) => {
      await tx.leadImport.create({
        data: {
          id: importId,
          organizationId: ctx.organizationId,
          fileName: dto.fileName,
          ...counts,
          defaults,
          results: results as unknown as Prisma.InputJsonArray,
          createdById: ctx.membershipId,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'lead.imported',
        entityType: 'lead_import',
        entityId: importId,
        after: { fileName: dto.fileName, ...counts, defaults },
      });
    });
    return { id: importId, dryRun: false, fileName: dto.fileName, ...counts, results };
  }

  list(ctx: TenantContext, q: PageQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.leadImport.findMany({
        where: { organizationId: ctx.organizationId },
        select: {
          id: true,
          fileName: true,
          total: true,
          created: true,
          repeated: true,
          rejected: true,
          createdById: true,
          createdAt: true,
        },
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
      return toPage(rows, q.limit, (r) => r);
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const r = await tx.leadImport.findFirst({ where: { id, organizationId: ctx.organizationId } });
      if (!r) throw notFound('Import');
      return r;
    });
  }

  owners(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) =>
      (
        await tx.membership.findMany({
          where: {
            organizationId: ctx.organizationId,
            status: 'ACTIVE',
            roles: { some: { role: { permissions: { some: { permissionKey: 'lead:update' } } } } },
          },
          select: { id: true, user: { select: { fullName: true, email: true } } },
          orderBy: { user: { fullName: 'asc' } },
        })
      ).map((m) => ({ id: m.id, fullName: m.user.fullName, email: m.user.email })),
    );
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** Projects by name and members by email, loaded once per file; checks the defaults. */
  private async lookups(tx: Tx, ctx: TenantContext, dto: ImportLeadsDto) {
    const projects = await tx.project.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, name: true } });
    const unitTypes = await tx.unitType.findMany({
      where: { organizationId: ctx.organizationId },
      select: { id: true, name: true, projectId: true },
    });
    const owners = await tx.membership.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        roles: { some: { role: { permissions: { some: { permissionKey: 'lead:update' } } } } },
      },
      select: { id: true, user: { select: { email: true } } },
    });
    if (dto.defaults.projectId && !projects.some((p) => p.id === dto.defaults.projectId)) {
      throw businessRule('UNKNOWN_PROJECT', 'The default project does not exist');
    }
    if (dto.defaults.ownerId && !owners.some((o) => o.id === dto.defaults.ownerId)) {
      throw businessRule('INVALID_OWNER', 'Leads can only go to an active member who can work leads');
    }
    return {
      projectByName: new Map(projects.map((p) => [squash(p.name), p.id])),
      ownerByEmail: new Map(owners.map((o) => [o.user.email.toLowerCase(), o.id])),
      unitTypeByProjectAndName: new Map(unitTypes.map((u) => [`${u.projectId}:${squash(u.name)}`, u.id])),
    };
  }

  private parse(r: ImportLeadRow, dto: ImportLeadsDto, l: Awaited<ReturnType<LeadImportService['lookups']>>) {
    const problems: string[] = [];
    if (!r.name) problems.push('name is empty');
    const phone = r.phone ? toE164(r.phone, this.region) : null;
    if (!r.phone) problems.push('phone is empty');
    else if (!phone) problems.push(`phone "${r.phone}" is not a valid number`);
    if (r.email && !isEmail(r.email)) problems.push(`email "${r.email}" is not valid`);
    let source = dto.defaults.source;
    if (r.source) {
      const s = SOURCE_ALIASES[squash(r.source)];
      if (s) source = s;
      else problems.push(`source "${r.source}" is not recognised`);
    }
    let projectId = dto.defaults.projectId ?? null;
    if (r.project) {
      const p = l.projectByName.get(squash(r.project));
      if (p) projectId = p;
      else problems.push(`project "${r.project}" does not exist`);
    }
    let ownerId = dto.defaults.ownerId ?? null;
    if (r.ownerEmail) {
      const o = l.ownerByEmail.get(r.ownerEmail.toLowerCase());
      if (o) ownerId = o;
      else problems.push(`owner "${r.ownerEmail}" is not an active member who can work leads`);
    }
    let consent = false;
    if (r.consent) {
      const c = r.consent.toLowerCase();
      if (YES.has(c)) consent = true;
      else if (!NO.has(c)) problems.push(`consent "${r.consent}" should be yes or no`);
    }
    if (problems.length) return { reason: problems.join('; ') };
    // F-07: budget and unit type from portal exports. What cannot be read stays in the requirement text.
    const notes: string[] = [];
    const budget = parseBudget(r.budget);
    if (r.budget && !budget) notes.push(`Budget: ${r.budget}`);
    let preferredUnitTypeId: string | null = null;
    let bedrooms: number | null = null;
    if (r.unitType) {
      preferredUnitTypeId = projectId ? (l.unitTypeByProjectAndName.get(`${projectId}:${squash(r.unitType)}`) ?? null) : null;
      if (!preferredUnitTypeId) bedrooms = parseBedrooms(r.unitType);
      if (!preferredUnitTypeId && bedrooms === null) notes.push(`Unit type: ${r.unitType}`);
    }
    const message = [r.message, ...notes].filter(Boolean).join('\n') || null;
    return {
      name: r.name!,
      phone: phone!,
      email: r.email,
      city: r.city,
      source,
      campaign: r.campaign ?? dto.defaults.campaign ?? null,
      projectId,
      message,
      budgetMinMinor: budget?.minMinor ?? null,
      budgetMaxMinor: budget?.maxMinor ?? null,
      preferredUnitTypeId,
      bedrooms,
      ownerId,
      consent,
    };
  }
}
