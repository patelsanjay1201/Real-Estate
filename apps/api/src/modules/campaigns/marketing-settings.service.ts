import { Injectable } from '@nestjs/common';
import { businessRule, forbidden, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { DEFAULT_MATCH_SETTINGS, matchSettings } from './campaign-match';
import { mayConfigureMarketing } from './campaign-scope';
import * as D from './campaigns.dto';

export type ListKind = 'channels' | 'objectives';

/** The organization's attribution settings and its campaign channel and objective lists (ADR 0034). */
@Injectable()
export class MarketingSettingsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  settings(ctx: TenantContext) {
    return this.db.tenant(ctx, async (tx) => {
      const row = await tx.marketingSettings.findUnique({ where: { organizationId: ctx.organizationId } });
      const s = await matchSettings(tx, ctx.organizationId);
      return { attributionOrder: s.order, nameMatching: s.nameMatching, version: row?.version ?? 0, updatedAt: row?.updatedAt ?? null };
    });
  }

  saveSettings(ctx: TenantContext, dto: D.MarketingSettingsDto, expectedVersion?: number) {
    this.mayConfigure(ctx);
    return this.db.tenant(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM marketing_settings WHERE organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const row = await tx.marketingSettings.findUnique({ where: { organizationId: ctx.organizationId } });
      if (expectedVersion !== undefined && (row?.version ?? 0) !== expectedVersion) throw staleVersion();
      const before = row
        ? { attributionOrder: row.attributionOrder, nameMatching: row.nameMatching }
        : { attributionOrder: DEFAULT_MATCH_SETTINGS.order, nameMatching: DEFAULT_MATCH_SETTINGS.nameMatching };
      const saved = row
        ? await tx.marketingSettings.update({
            where: { id: row.id },
            data: {
              attributionOrder: dto.attributionOrder,
              nameMatching: dto.nameMatching,
              updatedById: ctx.membershipId,
              version: { increment: 1 },
            },
          })
        : await tx.marketingSettings.create({
            data: {
              organizationId: ctx.organizationId,
              attributionOrder: dto.attributionOrder,
              nameMatching: dto.nameMatching,
              updatedById: ctx.membershipId,
              version: 1,
            },
          });
      await this.audit.record(tx, ctx, {
        action: 'marketing_settings.updated',
        entityType: 'organization',
        entityId: ctx.organizationId,
        before,
        after: { attributionOrder: saved.attributionOrder, nameMatching: saved.nameMatching },
      });
      return {
        attributionOrder: saved.attributionOrder,
        nameMatching: saved.nameMatching,
        version: saved.version,
        updatedAt: saved.updatedAt,
      };
    });
  }

  list(ctx: TenantContext, kind: ListKind) {
    return this.db.tenant(ctx, (tx) => this.rows(tx, ctx.organizationId, kind));
  }

  /**
   * Saves the whole list in order. Entries are matched by key: new keys are added, labels and order are
   * updated, and keys left out are switched off. Nothing is deleted, because campaigns refer to the keys.
   */
  saveList(ctx: TenantContext, kind: ListKind, dto: D.ListDto) {
    this.mayConfigure(ctx);
    const keys = dto.items.map((i) => i.key);
    if (new Set(keys).size !== keys.length) throw businessRule('DUPLICATE_KEY', 'Each key may appear once');
    if (!dto.items.some((i) => i.active !== false)) throw businessRule('LIST_EMPTY', 'Keep at least one entry switched on');
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.rows(tx, ctx.organizationId, kind);
      const model = this.model(tx, kind);
      for (const [position, item] of dto.items.entries()) {
        const active = item.active ?? true;
        const existing = before.find((b) => b.key === item.key);
        if (!existing) {
          await model.create({ data: { organizationId: ctx.organizationId, key: item.key, label: item.label, active, position } });
        } else if (existing.label !== item.label || existing.active !== active || existing.position !== position) {
          await model.update({ where: { id: existing.id }, data: { label: item.label, active, position } });
        }
      }
      for (const left of before.filter((b) => !keys.includes(b.key) && b.active)) {
        await model.update({ where: { id: left.id }, data: { active: false, position: dto.items.length + left.position } });
      }
      const after = await this.rows(tx, ctx.organizationId, kind);
      await this.audit.record(tx, ctx, {
        action: `campaign_${kind}.updated`,
        entityType: 'organization',
        entityId: ctx.organizationId,
        before: before.map(({ key, label, active }) => ({ key, label, active })),
        after: after.map(({ key, label, active }) => ({ key, label, active })),
      });
      return after;
    });
  }

  private rows(tx: Tx, organizationId: string, kind: ListKind) {
    const args = {
      where: { organizationId },
      orderBy: [{ active: 'desc' as const }, { position: 'asc' as const }, { key: 'asc' as const }],
    };
    return kind === 'channels' ? tx.campaignChannel.findMany(args) : tx.campaignObjective.findMany(args);
  }

  /** Both lists have the same shape; this picks the table. */
  private model(tx: Tx, kind: ListKind) {
    return (kind === 'channels' ? tx.campaignChannel : tx.campaignObjective) as unknown as typeof tx.campaignChannel;
  }

  private mayConfigure(ctx: TenantContext) {
    if (!mayConfigureMarketing(ctx)) {
      throw forbidden('Changing organization-wide marketing settings needs company-wide or organization-wide campaign access');
    }
  }
}
